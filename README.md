# Idiot

An online multiplayer card game for 2 to 6 players. Idiot is the American name for the Russian game [Durak](https://en.wikipedia.org/wiki/Durak).

It runs as a Claude artifact: friends open the same link, sign in with Claude, then host or join one of 5 tables. There's also a practice mode against bots.

## House rules
- 52-card deck, 2 low, Ace high, 6 cards each.
- **Moving trump:** the face-up trump card is hidden somewhere in the draw pile. Whoever draws it flips the next card as the new trump and chooses where it goes in the pile.
- **Passing:** a defender can pass the attack on with a card of the same rank, and the next player can pass again.
- **Real-time throw-ins:** anyone except the defender may add cards matching any rank on the table, including the defender's cards.
- At most 6 attacks per round, or fewer if the defender holds fewer cards.
- Once everything is beaten, each attacker taps **Done**. After 30 seconds the cards are discarded anyway.
- **Drawing:** start with the player to the defender's right and go around, so the defender draws last.
- The last player holding cards is the Idiot.

## Features
- Online tables with seats, bots, a host-adjustable turn timer (off to 2 minutes), pause, and a chat for each table.
- Hands are encrypted so only their owner can read them; the host's browser runs the game.
- Card animations, sound effects, five music styles, and hand sorting for each player.

## Files
- `index.html`: the interface, networking, sound and music.
- `engine.js`: the rules engine. It has no dependencies and also runs in Node for simulations:
  `node -e "const D=require('./engine.js'); console.log(Object.keys(D))"`

Online play needs the Claude artifact runtime (`window.claude`) for its shared database, live rooms and user ids. Opened as a plain file, practice mode against bots works and online play doesn't.
