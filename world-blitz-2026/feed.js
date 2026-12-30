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
  const E = inNode ? require('./event.js') : EVENT;

  const MINUTE = 60e3;

  // Lichess asks clients to send one request at a time and to stay away for a minute after a 429
  function lichessClient(fetchImpl) {
    let queue = Promise.resolve();
    let quietUntil = 0;
    const send = async path => {
      if (Date.now() < quietUntil) throw new Error('Lichess asked for a pause');
      const res = await fetchImpl(`https://lichess.org${path}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (res.status === 429) quietUntil = Date.now() + MINUTE + 1e3;
      if (!res.ok) throw new Error(`Lichess answered ${res.status} for ${path}`);
      return res.json();
    };
    return path => {
      const job = queue.then(() => send(path));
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
            const p = await this.part(r.id, state === 'live' ? 0 : 10e3);
            list = p.games;
            if (p.state !== 'next') state = p.state;
          }
          if (state === 'next') ahead = true;
          played.push({ label: r.name, state, at: r.startsAt || null, url: r.url, games: list });
        }
      ko = st.ko = played;
      return raw();
    }

    async round(sec, r) { return (await this.boards(r, 5e3, 20e3)).games; }
  }

  // Documents: live/<section> holds a raw record, rounds/<section>-<n> all boards of a finished round.
  // Written from the files that scripts/pull.js makes.
  class RelayFeed {
    constructor(db) { this.kind = 'relay'; this.db = db; this.stop = null; }

    watch(sec, onRaw, onError) {
      if (this.stop) this.stop();
      this.stop = this.db.doc(`live/${sec}`).onSnapshot(s => { if (s.exists) onRaw(s.data()); }, onError);
    }

    async round(sec, r) {
      const s = await this.db.doc(`rounds/${sec}-${r.key}`).get();
      return s.exists ? s.data().games : [];
    }
  }

  return { LichessFeed, RelayFeed };
})();

if (typeof module !== 'undefined') module.exports = Feeds;
