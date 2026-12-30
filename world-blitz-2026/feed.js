/* Where results come from.

   LichessFeed  reads the public Lichess broadcast API straight from the browser (or from Node, in the pull script).
   RelayFeed    reads copies of the same data from the page's Claude database. A page hosted as a Claude artifact
                may not call other hosts, so something else has to write those copies.

   Both hand the page the same "raw" record per section:
   { at, rounds, ko: [{ label, state, at, url, games }], book, whole, games: { "16": [...] } }
   where book holds every result (see core.js) and whole lists the rounds whose results are all in it. */
const Feeds = (() => {
  'use strict';
  const inNode = typeof module !== 'undefined';
  const C = inNode ? require('./core.js') : Core;
  const V = inNode ? require('./moves.js') : Moves;
  const E = inNode ? require('./event.js') : EVENT;

  const MINUTE = 60e3;

  // Lichess asks clients to send one request at a time and to stay away for a minute after a 429
  function lichessClient(fetchImpl) {
    let queue = Promise.resolve();
    let quietUntil = 0;
    const send = async (path, text) => {
      if (Date.now() < quietUntil) throw new Error('Lichess asked for a pause');
      const res = await fetchImpl(`https://lichess.org${path}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (res.status === 429) quietUntil = Date.now() + MINUTE + 1e3;
      if (!res.ok) throw new Error(`Lichess answered ${res.status} for ${path}`);
      return text ? res.text() : res.json();
    };
    return (path, text) => {
      const job = queue.then(() => send(path, text));
      queue = job.catch(() => {});
      return job;
    };
  }

  class LichessFeed {
    // saved: the page's snapshot, so that only rounds finished since then have to be fetched. Its last two
    // rounds are read again, because results are sometimes corrected shortly after a round.
    constructor(fetchImpl, saved) {
      this.kind = 'live';
      this.get = lichessClient(fetchImpl || ((...a) => fetch(...a)));
      this.tours = { at: 0, list: [] };  // every broadcast of the event: { id, section, stage, firstBoard }
      this.lists = new Map();            // tour id -> { at, rounds }
      this.parts = new Map();            // broadcast round id -> { at, games, state, over }
      this.state = {};
      for (const [sec, raw] of Object.entries(saved || {}))
        this.state[sec] = { book: { players: { ...raw.book.players }, results: { ...raw.book.results } }, whole: new Set(raw.whole.slice().sort((a, b) => a - b).slice(0, -2)) };
      this.restAge = 25e3;               // how old the lower boards of a live round may be
    }

    // The group of a known round names every other broadcast of the event
    async list() {
      if (Date.now() - this.tours.at < 10 * MINUTE) return this.tours.list;
      const found = new Map();
      for (const id of E.lichess.seeds) {
        const j = await this.get(`/api/broadcast/-/-/${id}`);
        for (const t of [...((j.group && j.group.tours) || []), j.tour]) {
          const kind = C.classify(`${j.group ? j.group.name : ''} | ${t.name}`);
          if (kind && !found.has(t.id)) found.set(t.id, { id: t.id, ...kind });
        }
        if (Object.keys(E.sections).every(s => [...found.values()].some(t => t.section === s))) break;
      }
      this.tours = { at: Date.now(), list: [...found.values()].sort((a, b) => a.firstBoard - b.firstBoard) };
      return this.tours.list;
    }

    async rounds(id, maxAge) {
      const have = this.lists.get(id);
      if (have && Date.now() - have.at < maxAge) return have.rounds;
      const j = await this.get(`/api/broadcast/${id}`);
      this.lists.set(id, { at: Date.now(), rounds: j.rounds || [] });
      return j.rounds || [];
    }

    // The games of one broadcast round, read again when older than maxAge, or than overAge if all have ended
    async part(id, maxAge, overAge = Infinity) {
      const have = this.parts.get(id);
      if (have && Date.now() - have.at < (have.over ? overAge : maxAge)) return have;
      const j = await this.get(`/api/broadcast/-/-/${id}`);
      const games = C.readGames(j);
      const fresh = { at: Date.now(), games, state: C.roundState(j.round), over: games.length > 0 && games.every(g => g.res !== '*') };
      this.parts.set(id, fresh);
      return fresh;
    }

    // All boards of one Swiss round. The top boards are read every time, the rest less often.
    async boards(r, topAge, restAge, overAge) {
      const got = [];
      for (const [i, p] of r.parts.entries()) got.push(await this.part(p.id, i ? restAge : topAge, overAge));
      // The round itself knows sooner than the round list that it has started or ended
      if (got[0] && got[0].state !== 'next') r.state = got[0].state;
      return { games: got.flatMap(g => g.games), over: got.length > 0 && got.every(g => g.over) };
    }

    // The games of a knockout round. Lichess marks the round finished between two games and then serves its data from a
    // cache for half an hour, so here the move file is read instead, which stays current.
    async stage(r, players) {
      const have = this.parts.get(r.id), known = (have && have.known) || {};
      const read = V.read(await this.get(`/api/broadcast/round/${r.id}.pgn?clocks=true&comments=false`, true)), now = {};
      const games = read.map(g => {
        const { list } = V.line(g.m), n = list.length - 1, old = known[g.id];
        // The time of a move is known only if it was seen to arrive
        now[g.id] = { n, at: old ? (old.n === n ? old.at : Date.now()) : 0 };
        const left = k => { const t = V.clockAt(g.c, k); return t == null ? null : t * 100; };
        const who = (p, clock) => ({ ...p, ...players[C.keyOf(p)], clock });
        return {
          id: g.id, w: who(g.w, left(n % 2 ? n : n - 1)), b: who(g.b, left(n % 2 ? n - 1 : n)), res: g.res, fen: V.fen(list[n], n), last: V.uci(list[n]),
          think: now[g.id].at ? (Date.now() - now[g.id].at) / 1000 : -1, url: g.url || `${r.url}/${g.id}`,
        };
      });
      this.parts.set(r.id, { known: now });
      return games;
    }

    // One pass over a section. Calls emit(raw) as soon as there is something worth showing, and again at the end.
    async refresh(sec, emit) {
      const mine = (await this.list()).filter(t => t.section === sec);
      const st = this.state[sec] = this.state[sec] || { book: { players: {}, results: {} }, whole: new Set() };
      const games = {};                  // only the rounds being shown now; older ones come from round()
      const swiss = [];
      for (const [i, t] of mine.filter(t => t.stage === 'swiss').entries())
        swiss.push({ ...t, rounds: await this.rounds(t.id, i ? 60 * MINUTE : 30e3) });
      const rounds = C.mergeRounds(swiss, E.sections[sec]);
      const done = rounds.filter(r => r.state === 'done');
      let ko = st.ko || [];
      const raw = () => ({ at: Date.now(), rounds, ko, book: st.book, whole: [...st.whole], games });
      const read = async (r, topAge, restAge, keep, overAge) => {
        const { games: all, over } = await this.boards(r, topAge, restAge, overAge);
        if (keep) games[r.key] = all;
        if (all.length) C.record(st.book, r.key, all);
        if (over && r.state === 'done') st.whole.add(r.key);
      };

      // What is being played comes first, then the next pairings, then results that are still missing
      const live = rounds.filter(r => r.state === 'live');
      const next = rounds.find(r => r.state === 'next'), last = done[done.length - 1];
      for (const r of live) await read(r, 0, this.restAge, true);
      if (next && !live.length) await read(next, 10e3, 25e3, true);
      if (last && !live.length) await read(last, 20e3, 20e3, true, 3 * MINUTE);
      // Standings with a round missing would be wrong, so nothing is shown before the results are complete
      if (emit && done.every(r => st.whole.has(r.key))) emit(raw());
      for (const r of done) if (!st.whole.has(r.key)) await read(r, 20e3, 20e3, false);

      const swissOver = rounds.length > 0 && rounds.every(r => r.state === 'done');
      const played = [];
      let ahead = false;
      for (const t of mine.filter(t => t.stage === 'ko'))
        for (const r of await this.rounds(t.id, swissOver ? 20e3 : 10 * MINUTE)) {
          let state = C.roundState(r), list = [];
          if (state !== 'next' || (swissOver && !ahead)) {
            list = await this.stage(r, st.book.players);
            if (list.some(g => g.last)) state = state === 'done' && list.every(g => g.res !== '*') ? 'done' : 'live';
          }
          if (state === 'next') ahead = true;
          played.push({ label: r.name, state, at: r.startsAt || null, url: r.url, games: list });
        }
      ko = st.ko = played;
      return raw();
    }

    async round(sec, r) { return (await this.boards(r, 5e3, 20e3)).games; }

    // Reads one game's moves until it is over: got({ m, c, res }). Returns a function that stops it.
    watchGame(game, got) {
      let on = true;
      const [round, id] = game.url.split('/').slice(-2);
      (async () => {
        while (on) {
          try {
            const [g] = V.read(await this.get(`/api/study/${round}/${id}.pgn?clocks=true&comments=false&variations=false`, true));
            if (on && g) got(g);
            if (g && g.res !== '*') return;
          } catch { /* the next pass tries again */ }
          await new Promise(r => setTimeout(r, 2500));
        }
      })();
      return () => { on = false; };
    }
  }

  // Finished games saved beside the page in data/archive-<section>.json, for visitors without access to the database:
  // { "7": { urls, games: [[part, id, white, black, result, clocks, moves], ...] }, ..., "sf": ..., "f": ... }
  class SavedFeed {
    constructor(getJson) {
      this.kind = 'saved';
      this.files = {};
      this.getJson = getJson || (async path => { const r = await fetch(path); if (!r.ok) throw new Error(`${r.status} for ${path}`); return r.json(); });
    }

    async stage(sec, key) {
      this.files[sec] = this.files[sec] || this.getJson(`data/archive-${sec}.json`).catch(() => { this.files[sec] = null; return {}; });
      return (await this.files[sec])[key] || { urls: [], games: [] };
    }

    watch() {}

    async round(sec, r, players) {
      const { urls, games } = await this.stage(sec, r.key), who = k => ({ id: 0, name: k, title: '', fed: '', rating: 0, ...players[k], clock: null });
      return games.map(([part, id, w, b, res, c, m]) => {
        const { list } = V.line(m), n = list.length - 1;
        return { id, w: who(w), b: who(b), res, fen: V.fen(list[n], n), last: V.uci(list[n]), think: null, url: `${urls[part]}/${id}` };
      });
    }

    async moves(sec, key) {
      const out = {};
      for (const [, id, , , , c, m] of (await this.stage(sec, key)).games) out[id] = { m, c };
      return out;
    }
  }

  // Documents: live/<section> holds a raw record. now/<any id> hold the last few fast records of the boards being played
  // (see core.js), both sections in one document { sec: "all", at, open, women }. The newest counts, so one failed write
  // does no harm. rounds/<section>-<n> has all boards of a finished round and moves/<section>-<n> its moves.
  // Written from the files that scripts/pull.js and scripts/follow.js make.
  class RelayFeed {
    constructor(db, saved) { this.kind = 'relay'; this.db = db; this.saved = saved || new SavedFeed(); this.stops = []; }

    watch(sec, onRaw, onNow) {
      this.stops.forEach(f => f());
      let heard = 0, newest = null;
      const take = found => {
        const both = found.docs[0] && found.docs[0].data(), now = both && both[sec];
        heard = Date.now();
        if (now && (!newest || now.at > newest.at)) { newest = now; onNow(now); }
      };
      const records = this.db.collection('now').where('sec', '==', 'all').orderBy('at', 'desc').limit(1);
      this.stops = [
        this.db.doc(`live/${sec}`).onSnapshot(s => { if (s.exists) onRaw(s.data()); }, () => {}),
        records.onSnapshot(take, () => {}),
      ];
      // Without a realtime connection the database reports changes only every half minute. So during play the page asks
      // for itself whenever it has heard nothing for 3 seconds.
      const timer = setInterval(() => {
        // A game nobody has to play any more stays in the record, so after 20 minutes without news the asking stops
        const live = newest && newest.games.some(g => g[4] === '*') && Date.now() - newest.at < 20 * 60e3;
        if (!live || document.hidden || Date.now() - heard < 3e3) return;
        heard = Date.now();
        records.get().then(take).catch(() => {});
      }, 1e3);
      this.stops.push(() => clearInterval(timer));
    }

    // The moves of every game of a finished round: { id: { m, c } }
    async moves(sec, key) {
      const s = await this.db.doc(`moves/${sec}-${key}`).get(), out = {};
      if (!s.exists) return this.saved.moves(sec, key);
      for (const [id, c, m] of s.data().games) out[id] = { m, c };
      return out;
    }

    async round(sec, r, players) {
      const s = await this.db.doc(`rounds/${sec}-${r.key}`).get();
      return s.exists ? s.data().games : this.saved.round(sec, r, players);
    }
  }

  return { LichessFeed, RelayFeed, SavedFeed };
})();

if (typeof module !== 'undefined') module.exports = Feeds;
