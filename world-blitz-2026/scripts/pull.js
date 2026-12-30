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
    const { settled, tableAt, ...raw } = await feed.refresh(sec);
    snapshot[sec] = raw;
    const live = raw.rounds.find(r => r.state === 'live');
    const done = raw.rounds.filter(r => r.state === 'done').length;
    console.log(`${sec}: ${done} rounds done${live ? `, round ${live.key} live` : ''}, ${raw.table.length} players, ${raw.ko.length} knockout rounds`);
    if (raw.table[0]) console.log(`  1. ${C.fullName(raw.table[0].name)} ${C.points(raw.table[0].pts)}`);
    if (!docs) continue;

    write(path.join(docs, `live-${sec}.json`), raw);
    // Finished rounds never change, so each is fetched once per output folder
    const paths = {};
    const add = (me, color, opp, key, res) => { const id = me.id || me.name; (paths[id] = paths[id] || []).push([key, color, opp.name, res]); };
    for (const r of raw.rounds) {
      const file = path.join(docs, `rounds-${sec}-${r.key}.json`);
      let doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      if (!doc || !doc.over) {
        if (r.state === 'next' && !(raw.games[r.key] || []).length) continue;
        const games = await feed.round(sec, r);
        doc = { at: Date.now(), over: r.state === 'done' && games.every(g => g.res !== '*'), games };
        write(file, doc);
      }
      for (const g of doc.games) {
        const s = C.SCORE[g.res] || [null, null];
        if (g.w.name && g.b.name) { add(g.w, 'w', g.b, r.key, s[0]); add(g.b, 'b', g.w, r.key, s[1]); }
      }
    }
    write(path.join(docs, `paths-${sec}.json`), paths);
  }
  fs.writeFileSync(out, `/* Written by scripts/pull.js. Shown until live data arrives. */\nwindow.WB_SNAPSHOT = ${JSON.stringify(snapshot)};\n`);
})().catch(e => { console.error(e.message, e.cause ? e.cause.message : ''); process.exit(1); });
