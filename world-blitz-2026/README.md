# World Blitz live board

A static page that follows the 2026 FIDE World Blitz Chess Championship in Istanbul (29 to 30 December), Open and Women:

- **Matchups**: every round's boards with positions, clocks and results. Tap any board, live or finished, to follow it move by move, or press play to replay it in the time it really took
- **Bracket**: semifinals and final, or who would meet if the Swiss ended now
- **Standings**: points, tie-breaks, and every result of a player
- **Format**: how the title is decided, timetable in your local time, prizes

## Open it

No build step and no dependencies. Open `index.html`, or serve the folder with any static host, GitHub Pages included.

The page reads the public [Lichess broadcast API](https://lichess.org/api#tag/broadcasts) from the visitor's browser: every 2 to 4 seconds during play, every 15 seconds otherwise, once a minute after the title is decided, never two requests at once, and not at all while the tab is hidden.

## Files

| File | What it does |
| --- | --- |
| `event.js` | Timetable, rules, prizes and the Lichess ids. The only file to edit for another event |
| `core.js` | Pure logic: reads Lichess JSON, works out rounds, standings, bracket and headline |
| `moves.js` | Reads recorded games (PGN) and replays them move by move |
| `feed.js` | Gets the data: live from Lichess, or from saved copies when hosted as a Claude artifact |
| `board.js` | Draws boards and pieces as SVG |
| `game.js` | The game window: big board, clocks, move list, real-time replay |
| `app.js`, `styles.css` | The page |
| `scripts/pull.js` | Saves the current state to `data/snapshot.js`, shown until live data arrives |
| `scripts/follow.js` | Follows Lichess's move streams for a copy of the page that cannot read Lichess itself |

## Test

```
node --test 'test/*.test.js'
```

The tests run against a fake Lichess whose players are long-dead masters, so test data cannot be taken for results.
