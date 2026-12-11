/* Idiot rules engine (American version of Durak). Pure state + actions; JSON-serializable state.
   Cards are integers 0..51: rank = floor(c/4)+2 (2..14, Ace high), suit = c%4.
   House rules: 52-card deck; face-up trump card sits somewhere in the draw pile and,
   when drawn, the drawer flips the next top card as the new trump and places it anywhere;
   passing (perevodnoy) chains; real-time throw-ins; defender may take at any moment. */
(function (root) {
  const SUITS = ['♠', '♥', '♦', '♣'];
  const RANKS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const rank = c => Math.floor(c / 4) + 2;
  const suit = c => c % 4;
  const label = c => (RANKS[rank(c)] || String(rank(c))) + SUITS[suit(c)];
  const BITO_GRACE = 2500;     // ms the beaten cards sit on the table before they're discarded, so everyone sees them
  const TAKE_GRACE = 1500;     // ms the cards sit before a defender who's picking up gathers them in
  const BITO_TIMEOUT = 30000;  // ms after the last card before bito (or a pick-up) if some attacker never says Done
  const PLACE_TIMEOUT = 20000; // ms for a human to place a new trump card

  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }

  function newGame(players, opts = {}, seed = Date.now(), now = Date.now(), loserId = null) {
    const r = rng(seed);
    const deck = [...Array(52).keys()];
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    const s = {
      v: 1, seed, seq: 0,
      opts: { passing: opts.passing !== false, trumpChange: opts.trumpChange !== false, turnSecs: Math.max(0, Math.min(120, opts.turnSecs | 0)) },
      players: players.map(p => ({ id: p.id, name: p.name, bot: !!p.bot, hand: [], out: false, place: 0 })),
      deck: [], discard: 0, table: [], trump: 0, faceUp: null,
      phase: 'play', lead: 0, attacker: 0, defender: 1, done: [], lastChange: now,
      pending: null, drawQueue: [], durak: null, places: 0, log: [], round: 1, taking: false
    };
    s.stats = s.players.map(newStats);
    for (let k = 0; k < 6; k++) for (const p of s.players) p.hand.push(deck.shift());
    const fu = deck.shift();
    s.trump = suit(fu); s.faceUp = fu;
    // classic rule puts it at the bottom; the house rule puts it face up somewhere in the pile
    const pos = s.opts.trumpChange ? Math.floor(r() * (deck.length + 1)) : deck.length;
    deck.splice(pos, 0, fu);
    s.deck = deck;
    // lowest trump leads
    let best = null;
    s.players.forEach((p, i) => p.hand.forEach(c => {
      if (suit(c) === s.trump && (best === null || rank(c) < best.r)) best = { r: rank(c), i };
    }));
    // the Idiot of the last game leads; otherwise the lowest trump does
    const li = loserId === null ? -1 : s.players.findIndex(p => p.id === loserId);
    const first = li >= 0 ? li : best ? best.i : Math.floor(r() * s.players.length);
    startRound(s, first, now);
    log(s, `Trump is ${SUITS[s.trump]} (${label(fu)}, ${pos === deck.length - 1 ? 'at the bottom' : (pos + 1) + ' from the top'}). ${s.players[first].name} ${li >= 0 ? 'was the Idiot last game and leads' : 'leads'}.`);
    return s;
  }

  // per-game tallies for the session summary
  const newStats = () => ({ att: 0, beat: 0, held: 0, took: 0, cards: 0, max: 0, pass: 0, trump: 0 });
  const st = (s, p) => { if (!s.stats) s.stats = s.players.map(newStats); return s.stats[p]; };
  function log(s, msg) { s.log.push(msg); if (s.log.length > 40) s.log.shift(); }
  const active = s => s.players.map((p, i) => i).filter(i => !s.players[i].out);
  function nextActive(s, i, skip = -1) {
    const n = s.players.length;
    for (let k = 1; k <= n; k++) { const j = (i + k) % n; if (!s.players[j].out && j !== skip) return j; }
    return -1;
  }
  function startRound(s, att, now) {
    if (s.players[att].out) att = nextActive(s, att);
    s.lead = att; s.attacker = att; s.defender = nextActive(s, att);
    s.table = []; s.done = s.players.map(() => false); s.phase = 'play'; s.taking = false; s.lastChange = now; s.seq++;
  }
  function touch(s, now) { s.lastChange = now; s.done = s.players.map(() => false); s.seq++; }

  const tableRanks = s => { const set = new Set(); s.table.forEach(t => { set.add(rank(t.a)); if (t.d !== null) set.add(rank(t.d)); }); return set; };
  const undefended = s => s.table.filter(t => t.d === null).length;
  const beats = (s, d, a) => (suit(d) === suit(a) && rank(d) > rank(a)) || (suit(d) === s.trump && suit(a) !== s.trump);

  function canAddAttack(s) {
    const def = s.players[s.defender];
    return s.table.length < 6 && undefended(s) + 1 <= def.hand.length;
  }
  function canAttackWith(s, p, c) {
    if (s.phase !== 'play' || p === s.defender || s.players[p].out) return false;
    if (!s.players[p].hand.includes(c) || !canAddAttack(s)) return false;
    if (s.table.length === 0) return p === s.attacker;
    return tableRanks(s).has(rank(c));
  }
  function canDefendWith(s, p, i, c) {
    if (s.phase !== 'play' || p !== s.defender || s.taking) return false;
    const t = s.table[i];
    return !!t && t.d === null && s.players[p].hand.includes(c) && beats(s, c, t.a);
  }
  function passTarget(s) { return nextActive(s, s.defender); }
  function canPassWith(s, p, c) {
    if (!s.opts.passing || s.phase !== 'play' || p !== s.defender || s.taking || !s.table.length) return false;
    if (s.table.some(t => t.d !== null) || !s.players[p].hand.includes(c)) return false;
    if (rank(c) !== rank(s.table[0].a) || s.table.length + 1 > 6) return false;
    const nt = passTarget(s);
    return nt !== -1 && s.players[nt].hand.length >= s.table.length + 1;
  }
  function canThrowAny(s, p) {
    if (s.phase !== 'play' || p === s.defender || s.players[p].out || !s.table.length || !canAddAttack(s)) return false;
    const rs = tableRanks(s);
    return s.players[p].hand.some(c => rs.has(rank(c)));
  }
  function take(arr, c) { arr.splice(arr.indexOf(c), 1); }

  function act(s, p, a, now = Date.now()) {
    const P = s.players[p];
    if (!P || s.phase === 'over') return { ok: false, why: 'Game over' };
    if (s.paused) return { ok: false, why: 'The game is paused' };
    switch (a.type) {
      case 'attack': {
        if (!canAttackWith(s, p, a.card)) return { ok: false, why: "Can't play that" };
        take(P.hand, a.card); s.table.push({ a: a.card, d: null, by: p }); touch(s, now);
        st(s, p).att++; if (suit(a.card) === s.trump) st(s, p).trump++;
        log(s, `${P.name} ${s.table.length === 1 ? 'attacks' : 'adds'} ${label(a.card)}`);
        checkOut(s, p);
        return { ok: true };
      }
      case 'defend': {
        if (!canDefendWith(s, p, a.i, a.card)) return { ok: false, why: "That doesn't beat it" };
        take(P.hand, a.card); s.table[a.i].d = a.card; s.table[a.i].dby = p; touch(s, now);
        st(s, p).beat++; if (suit(a.card) === s.trump) st(s, p).trump++;
        log(s, `${P.name} beats ${label(s.table[a.i].a)} with ${label(a.card)}`);
        checkOut(s, p);
        return { ok: true };
      }
      case 'pass': {
        if (!canPassWith(s, p, a.card)) return { ok: false, why: "Can't pass" };
        const nt = passTarget(s);
        take(P.hand, a.card); s.table.push({ a: a.card, d: null, by: p });
        s.attacker = p; s.defender = nt; touch(s, now);
        st(s, p).pass++; if (suit(a.card) === s.trump) st(s, p).trump++;
        log(s, `${P.name} passes with ${label(a.card)} to ${s.players[nt].name}`);
        checkOut(s, p);
        return { ok: true };
      }
      case 'take': {
        if (s.phase !== 'play' || p !== s.defender || undefended(s) === 0) return { ok: false, why: 'Nothing to take' };
        if (s.taking) return { ok: false, why: 'Already picking up' };
        // a defender who hasn't beaten anything yet (including right after a pass) picks up at once
        if (!s.table.some(t => t.d !== null)) { gather(s, now); return { ok: true }; }
        // once they've started defending, the others still get to throw in:
        // the cards are gathered when every attacker is Done (or the 30-second limit runs out)
        s.taking = true; touch(s, now);
        log(s, `${P.name} will pick up`);
        return { ok: true };
      }
      case 'done': {
        if (s.phase !== 'play' || p === s.defender) return { ok: false, why: 'Not now' };
        s.done[p] = true; s.seq++;
        return { ok: true };
      }
      case 'place': {
        if (s.phase !== 'trumpPlace' || s.pending.p !== p) return { ok: false, why: 'Not your choice' };
        placeTrump(s, a.pos, now);
        return { ok: true };
      }
    }
    return { ok: false, why: 'Unknown action' };
  }

  // no draws: once the pile is empty, you are out the moment you play your last card.
  // When only one player still holds cards, they are the Idiot, even mid-round.
  function checkOut(s, p) {
    const P = s.players[p];
    if (s.deck.length || P.out || P.hand.length) return;
    P.out = true; P.place = ++s.places; log(s, `${P.name} is out`);
    const left = active(s);
    if (left.length <= 1) {
      s.phase = 'over'; s.durak = left.length ? left[0] : null; s.seq++;
      log(s, s.durak === null ? 'Nobody is the Idiot' : `${s.players[s.durak].name} is the Idiot!`);
    }
  }

  function placeTrump(s, pos, now) {
    const c = s.pending.card;
    pos = Math.max(0, Math.min(s.deck.length, pos | 0));
    s.deck.splice(pos, 0, c); s.faceUp = c; s.pending = null;
    log(s, `${s.players[s.drawPlayer].name} puts ${label(c)} ${pos === s.deck.length - 1 ? 'at the bottom' : (pos + 1) + ' from the top'}`);
    s.phase = 'drawing'; continueDraw(s, now);
  }

  function gather(s, now) {
    const P = s.players[s.defender], cards = s.table.flatMap(t => t.d === null ? [t.a] : [t.a, t.d]);
    P.hand.push(...cards);
    const S = st(s, s.defender); S.took++; S.cards += cards.length; S.max = Math.max(S.max, cards.length);
    log(s, `${P.name} picks up ${cards.length} card${cards.length > 1 ? 's' : ''}`);
    endRound(s, false, now);
  }

  function endRound(s, beaten, now) {
    if (beaten) {
      s.discard += s.table.length * 2; st(s, s.defender).held++;
      log(s, `${s.players[s.defender].name} beat everything. Cards discarded`);
    }
    s.table = []; s.phase = 'drawing'; s.taking = false;
    s.nextLead = beaten ? s.defender : nextActive(s, s.defender);
    // drawing order: start with the player to the defender's right and go all the way round,
    // so the defender (who beat or picked up) draws last. Seats run left-wise with index, so right is index - 1.
    const order = []; const n = s.players.length;
    for (let k = 1; k < n; k++) { const j = (s.defender - k + n) % n; if (!s.players[j].out) order.push(j); }
    order.push(s.defender);
    s.drawQueue = order;
    continueDraw(s, now);
  }

  function continueDraw(s, now) {
    while (s.drawQueue.length) {
      const p = s.drawQueue.shift(); const P = s.players[p];
      let gotFace = false;
      while (P.hand.length < 6 && s.deck.length) {
        const c = s.deck.shift(); P.hand.push(c);
        if (c === s.faceUp) { gotFace = true; s.faceUp = null; }
      }
      if (gotFace && s.opts.trumpChange && s.deck.length) {
        const nc = s.deck.shift();
        s.trump = suit(nc); s.drawPlayer = p;
        s.pending = { p, card: nc, until: now + (s.opts.turnSecs ? s.opts.turnSecs * 1000 : PLACE_TIMEOUT) };
        s.phase = 'trumpPlace'; s.seq++;
        log(s, `${P.name} drew the trump card and flips ${label(nc)}: trump is now ${SUITS[suit(nc)]}`);
        return;
      }
    }
    finishRound(s, now);
  }

  function finishRound(s, now) {
    if (!s.deck.length) {
      s.players.forEach(P => { if (!P.out && P.hand.length === 0) { P.out = true; P.place = ++s.places; log(s, `${P.name} is out`); } });
    }
    const left = active(s);
    if (left.length <= 1) {
      s.phase = 'over'; s.durak = left.length ? left[0] : null; s.seq++;
      log(s, s.durak === null ? 'Draw: nobody is the Idiot' : `${s.players[s.durak].name} is the Idiot!`);
      return;
    }
    s.round++;
    startRound(s, s.nextLead, now);
  }

  // time-driven transitions: automatic bito and trump placement timeouts
  function tick(s, now = Date.now()) {
    if (s.paused) return false;
    if (s.phase === 'trumpPlace') {
      if (now >= s.pending.until) { placeTrump(s, s.deck.length, now); return true; }
      return false;
    }
    if (s.phase !== 'play') return false;
    // bito needs every attacker who still holds cards to say Done (we never peek at hands to skip them),
    // unless the table is full, which everyone can see. The same goes for a defender who's picking up.
    const idle = now - s.lastChange;
    const eligible = active(s).filter(i => i !== s.defender && s.players[i].hand.length > 0);
    const settled = !canAddAttack(s) || eligible.every(i => s.done[i]);
    if (s.taking) {
      if ((settled && idle >= TAKE_GRACE) || idle >= BITO_TIMEOUT) { gather(s, now); return true; }
      return false;
    }
    // turn timer: a leader who doesn't lead plays their lowest card, a defender who doesn't answer picks up
    const T = s.opts.turnSecs * 1000;
    if (T && now - s.lastChange >= T) {
      if (!s.table.length) {
        const P = s.players[s.attacker], sorted = [...P.hand].sort((a, b) => value(s, a) - value(s, b));
        const c = sorted.find(x => suit(x) !== s.trump) ?? sorted[0];
        if (c !== undefined) { log(s, `${P.name} ran out of time`); act(s, s.attacker, { type: 'attack', card: c }, now); return true; }
      } else if (undefended(s) > 0) {
        log(s, `${s.players[s.defender].name} ran out of time`); act(s, s.defender, { type: 'take' }, now); return true;
      }
    }
    if (!s.table.length || undefended(s) > 0) return false;
    if ((settled && idle >= BITO_GRACE) || idle >= BITO_TIMEOUT) { endRound(s, true, now); return true; }
    return false;
  }

  // ---------- bot ----------
  function value(s, c) { return rank(c) + (suit(c) === s.trump ? 20 : 0); }
  function botMove(s, p) {
    const P = s.players[p]; if (P.out) return null;
    const deckLeft = s.deck.length;
    if (s.phase === 'trumpPlace') {
      if (s.pending.p !== p) return null;
      const ns = suit(s.pending.card);
      const mine = P.hand.filter(c => suit(c) === ns);
      const strong = mine.length >= 2 || mine.some(c => rank(c) >= 12);
      return { type: 'place', pos: strong ? s.deck.length : Math.floor(Math.random() * Math.max(1, Math.ceil(s.deck.length / 2))) };
    }
    if (s.phase !== 'play') return null;
    const sorted = [...P.hand].sort((a, b) => value(s, a) - value(s, b));
    if (p === s.defender) {
      if (!s.table.length || s.taking) return null;
      const passes = sorted.filter(c => canPassWith(s, p, c));
      if (passes.length && (suit(passes[0]) !== s.trump || deckLeft < 4)) return { type: 'pass', card: passes[0] };
      const open = s.table.map((t, i) => ({ t, i })).filter(x => x.t.d === null)
        .sort((x, y) => value(s, y.t.a) - value(s, x.t.a));
      if (!open.length) return null;
      // plan full cover greedily
      const used = new Set(); let plan = null, trumpsUsed = 0, highTrump = false;
      for (const { t, i } of open) {
        const c = sorted.find(c => !used.has(c) && beats(s, c, t.a));
        if (c === undefined) return { type: 'take' };
        used.add(c); if (!plan) plan = { type: 'defend', i, card: c };
        if (suit(c) === s.trump) { trumpsUsed++; if (rank(c) >= 12) highTrump = true; }
      }
      if (deckLeft > 8 && (trumpsUsed >= 2 || (highTrump && s.table.length <= 2))) return { type: 'take' };
      return plan;
    }
    // attacker / thrower
    if (!s.table.length) {
      if (p !== s.attacker) return null;
      const nonTrump = sorted.filter(c => suit(c) !== s.trump);
      const pool = nonTrump[0] !== undefined ? nonTrump : sorted;
      // with the pile empty, sometimes lead something else, so bots can't pass the same card round forever
      const c = deckLeft === 0 && sorted.length > 1 && Math.random() < .35 ? sorted[Math.floor(Math.random() * sorted.length)] : pool[0];
      return c === undefined ? null : { type: 'attack', card: c };
    }
    if (s.done[p]) return null;
    const rs = tableRanks(s);
    const late = deckLeft === 0;
    const throwable = sorted.filter(c => canAttackWith(s, p, c) && (late || (suit(c) !== s.trump && rank(c) <= 11)));
    if (throwable.length) return { type: 'attack', card: throwable[0] };
    if (s.taking || undefended(s) === 0) return { type: 'done' };
    return null;
  }

  // what a given seat is allowed to see
  function viewFor(s, p) {
    return {
      ...s, deckCount: s.deck.length, deck: undefined,
      faceUpDepth: s.faceUp === null ? null : s.deck.indexOf(s.faceUp),
      players: s.players.map((P, i) => ({ ...P, count: P.hand.length, hand: i === p ? [...P.hand] : null })),
      pending: s.pending && { ...s.pending, card: s.pending.card }
    };
  }

  const turnDeadline = s => (!s.paused && s.phase === 'play' && s.opts.turnSecs && !s.taking && (!s.table.length || undefended(s) > 0)) ? s.lastChange + s.opts.turnSecs * 1000 : null;
  const bitoDeadline = s => (!s.paused && s.phase === 'play' && s.table.length && (s.taking || undefended(s) === 0)) ? s.lastChange + BITO_TIMEOUT : null;
  // pausing freezes every clock: on resume the timers pick up where they stopped
  function setPaused(s, on, now = Date.now(), who) {
    if (s.phase === 'over' || !!s.paused === !!on) return false;
    if (who) log(s, `${who} ${on ? 'paused' : 'resumed'} the game`);
    if (on) s.paused = now;
    else { const d = now - s.paused; s.lastChange += d; if (s.pending && s.pending.until) s.pending.until += d; s.paused = null; }
    s.seq++; return true;
  }
  const api = { setPaused, bitoDeadline, BITO_TIMEOUT, turnDeadline, SUITS, rank, suit, label, beats, newGame, act, tick, botMove, viewFor, canAttackWith, canDefendWith, canPassWith, canThrowAny, passTarget, undefended, tableRanks, nextActive };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Durak = api;
})(typeof window !== 'undefined' ? window : globalThis);
