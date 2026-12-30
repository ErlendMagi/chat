#!/usr/bin/env node
/* Follows the boards being played, move by move, through the Lichess broadcast streams.

   node scripts/follow.js DIR     keeps DIR/now-open.json and DIR/now-women.json up to date (the "fast record" in core.js)

   Only needed for a copy of the page that cannot read Lichess itself. Behind a proxy, run it with NODE_USE_ENV_PROXY=1. */
const fs = require('fs'), path = require('path');
const C = require('../core.js'), E = require('../event.js'), V = require('../moves.js');
const { LichessFeed } = require('../feed.js');

const DIR = process.argv[2];
if (!DIR) { console.error('Say where to write: node scripts/follow.js DIR'); process.exit(1); }
fs.mkdirSync(DIR, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// One broadcast round, kept current by its stream: first every game, then each game again after every move
class Part {
  // In the knockout (ko) one round can hold a whole stage, and its games are added one by one. So "all games are over",
  // even when Lichess calls the round finished, does not mean that nothing more will come.
  constructor(id, ko) { this.id = id; this.ko = ko; this.games = new Map(); this.since = Date.now(); this.touched = 0; this.on = true; this.abort = null; this.run(); this.check(); }

  // The stream follows moves. It does not say when a result is entered by hand, such as a loss on time, or when a game
  // that was set up by mistake is deleted. And between two games a stream that has just opened can stay silent.
  // So the whole round is read once at the start, and again now and then while games lack a result.
  async check() {
    for (let first = true; this.on; first = false) {
      await sleep(first ? 500 : 12e3);
      if (!this.on || (this.over() && !this.ko)) continue;
      try {
        const res = await fetch(`https://lichess.org/api/broadcast/round/${this.id}.pgn?clocks=true&comments=false`);
        if (!res.ok) continue;
        const listed = new Set();
        for (const pgn of (await res.text()).split(/\n\n\n+/)) { const id = this.take(pgn, true); if (id) listed.add(id); }
        // The copy may be a little old, so a game that has only just appeared is left alone
        if (listed.size) for (const [id, g] of this.games) if (!listed.has(id) && Date.now() - g.met > 45e3) { this.games.delete(id); this.touched = Date.now(); }
        // Lichess keeps the games of a match in the order they are played, which can change after they are first listed
        const ids = [...this.games.keys()], order = [...[...listed].filter(id => this.games.has(id)), ...ids.filter(id => !listed.has(id))];
        if (order.join() !== ids.join()) { this.games = new Map(order.map(id => [id, this.games.get(id)])); this.touched = Date.now(); }
      } catch { /* next time */ }
    }
  }

  async run() {
    while (this.on) {
      try {
        this.abort = new AbortController();
        const res = await fetch(`https://lichess.org/api/stream/broadcast/round/${this.id}.pgn?clocks=true&comments=false`, { signal: this.abort.signal });
        if (!res.ok) throw new Error(`stream answered ${res.status}`);
        const text = new TextDecoder();
        let rest = '';
        for await (const chunk of res.body) {
          rest += text.decode(chunk, { stream: true });
          for (let i; (i = rest.indexOf('\n\n\n')) >= 0; rest = rest.slice(i + 3)) this.take(rest.slice(0, i + 1));
        }
      } catch (e) { if (this.on) say(this.id, e.message); }
      if (this.on) await sleep(this.over() && !this.ko ? 30e3 : 4e3);
    }
  }

  take(pgn, checking) {
    const [g] = V.read(pgn.replace(/^\s+/, ''));
    if (!g || !g.id) return;
    const old = this.games.get(g.id), plies = g.m ? g.m.split(' ').length : 0;
    if (old && old.m === g.m && old.res === g.res) return g.id;
    // The copy read for checking can be older than what the stream has already brought
    if (checking && old && (plies < old.plies || (g.res === '*' && old.res !== '*'))) return g.id;
    // When a move arrives we know when it was made. For a game first seen halfway we do not.
    this.games.set(g.id, { ...g, plies, met: old ? old.met : Date.now(), movedAt: old ? (plies !== old.plies ? Date.now() : old.movedAt) : 0 });
    this.touched = Date.now();
    return g.id;
  }

  over() { return this.games.size > 0 && [...this.games.values()].every(g => g.res !== '*'); }
  state(listed) {
    const games = [...this.games.values()], begun = games.some(g => g.plies);
    if (this.ko) return games.some(g => g.plies && g.res === '*') || (listed === 'next' && begun) ? 'live' : listed;
    return this.over() ? 'done' : listed !== 'done' && begun ? 'live' : listed;
  }
  stop() { this.on = false; if (this.abort) this.abort.abort(); }
}

async function follow(sec) {
  const feed = new LichessFeed(fetch), parts = new Map();
  let want = null, wrote = '', wroteAt = 0;

  // Which rounds matter now: the live one, the next once it is paired, else the last. After the Swiss, the knockout.
  (async () => {
    for (;;) {
      try {
        const mine = (await feed.list()).filter(t => t.section === sec), swiss = [], ko = [];
        for (const t of mine.filter(t => t.stage === 'swiss')) swiss.push({ ...t, rounds: await feed.rounds(t.id, 12e3) });
        const rounds = C.mergeRounds(swiss, E.sections[sec]);
        if (rounds.length && rounds.every(r => r.state === 'done')) {
          for (const t of mine.filter(t => t.stage === 'ko')) ko.push(...await feed.rounds(t.id, 8e3));
          const ahead = ko.findIndex(r => C.roundState(r) === 'next');
          const list = ko.filter((r, i) => C.roundState(r) !== 'next' || i === ahead);
          want = { key: 'ko', parts: list.map(r => ({ id: r.id, label: r.name, listed: C.roundState(r), at: r.startsAt || null, url: r.url })) };
        } else {
          const live = rounds.find(r => r.state === 'live'), next = rounds.find(r => r.state === 'next');
          const last = rounds.filter(r => r.state === 'done').pop();
          let r = live;
          if (!r && next && (await feed.boards(next, 8e3, 8e3)).games.length) r = next;
          r = r || last;
          if (r) want = { key: r.key, parts: r.parts.map(p => ({ id: p.id, label: r.label, listed: p.state, at: r.at, url: p.url })) };
        }
        for (const p of want ? want.parts : []) if (!parts.has(p.id)) { say(sec, 'follows', p.label, p.id); parts.set(p.id, new Part(p.id, want.key === 'ko')); }
        for (const [id, p] of parts) if (!want.parts.some(w => w.id === id)) { p.stop(); parts.delete(id); }
        // A finished round has nothing more to say. Its games stay, its connection goes.
        for (const w of want && want.key !== 'ko' ? want.parts : []) { const p = parts.get(w.id); if (p && p.on && w.listed === 'done' && p.over() && Date.now() - p.touched > 20e3) { p.stop(); say(sec, 'has all of', w.label, w.id); } }
      } catch (e) { say(sec, e.message); }
      await sleep(8e3);
    }
  })();

  for (;; await sleep(200)) {
    if (!want) continue;
    const list = want.parts.map(w => ({ ...w, live: parts.get(w.id) })).filter(w => w.live && w.live.games.size);
    // A stream that has just opened is still sending the games one by one
    if (!list.length || list.some(w => Date.now() - w.live.since < 6e3)) continue;
    // Better a little late than without a round that is being played
    if (want.parts.some(w => { const p = parts.get(w.id); return w.listed !== 'next' && (!p || (!p.games.size && Date.now() - p.since < 40e3)); })) continue;
    const at = Date.now();
    const record = {
      sec, at, key: want.key,
      parts: list.map(w => ({ label: w.label, state: w.live.state(w.listed), at: w.at, url: w.url })),
      games: list.flatMap((w, i) => [...w.live.games.values()].map(g => [i, g.id, g.white, g.black, g.res, g.movedAt && g.res === '*' ? Math.round((at - g.movedAt) / 1000) : -1, g.c, g.m])),
    };
    const same = JSON.stringify([record.parts, record.games.map(g => [g[1], g[4], g[7]])]);
    const busy = record.games.some(g => g[4] === '*' && g[7]);
    if (same === wrote && !(busy && at - wroteAt > 5e3)) continue;
    const file = path.join(DIR, `now-${sec}.json`);
    fs.writeFileSync(`${file}.part`, JSON.stringify(record));
    fs.renameSync(`${file}.part`, file);
    wrote = same; wroteAt = at;
  }
}

for (const sec of Object.keys(E.sections)) follow(sec);
