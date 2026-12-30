#!/usr/bin/env node
/* Saves the current state of the event from Lichess.

   node scripts/pull.js               writes data/snapshot.js, which the page shows until Lichess answers
   node scripts/pull.js --docs DIR    also writes one JSON file per database document (see RelayFeed in feed.js),
                                      for a copy of the page that is hosted as a Claude artifact

   Behind a proxy, run it with NODE_USE_ENV_PROXY=1. */
const fs = require('fs');
const path = require('path');
const C = require('../core.js');
const E = require('../event.js');
const { LichessFeed } = require('../feed.js');

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const docs = arg('--docs');
const out = path.join(__dirname, '..', 'data', 'snapshot.js');

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

(async () => {
  const feed = new LichessFeed(fetch);
  const snapshot = {};
  for (const sec of Object.keys(E.sections)) {
    const raw = snapshot[sec] = await feed.refresh(sec);
    const live = raw.rounds.find(r => r.state === 'live');
    const done = raw.rounds.filter(r => r.state === 'done').length;
    const table = C.standings(raw.book);
    console.log(`${sec}: ${done} rounds done${live ? `, round ${live.key} live` : ''}, ${table.length} players, leader ${table[0] ? `${C.fullName(table[0])} ${C.points(table[0].pts)}` : 'none'}`);
    if (!docs) continue;
    write(path.join(docs, `live-${sec}.json`), raw);
    for (const r of raw.rounds) {
      const file = path.join(docs, `rounds-${sec}-${r.key}.json`);
      // A finished round never changes, so it is written once
      if (fs.existsSync(file) || !raw.whole.includes(r.key)) continue;
      write(file, { at: Date.now(), games: await feed.round(sec, r) });
    }
  }
  // The page needs the top boards only until live data arrives
  for (const raw of Object.values(snapshot)) for (const k of Object.keys(raw.games)) raw.games[k] = raw.games[k].slice(0, 30);
  fs.writeFileSync(out, `/* Written by scripts/pull.js. Shown until live data arrives. */\nwindow.WB_SNAPSHOT = ${JSON.stringify(snapshot)};\n`);
})().catch(e => { console.error(e.message, e.cause ? e.cause.message : ''); process.exit(1); });
