/* Where results come from.

   LichessFeed  reads the public Lichess broadcast API straight from the browser (or from Node, in the pull script).
   RelayFeed    reads copies of the same data from the page's Claude database. A page hosted as a Claude artifact
                may not call other hosts, so something else has to write those copies.

   Both hand the page the same "raw" record per section:
   { at, rounds: [...], ko: [{ label, state, at, url, games }], table: [...], games: { "16": [...] } }          */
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
      const res = await fetchImpl(`https://lichess.org${path}`, { headers: { Accept: 'application/json' } });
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
    constructor(fetchImpl) {
      this.kind = 'live';
      this.get = lichessClient(fetchImpl || ((...a) => fetch(...a)));
      this.tours = { at: 0, list: [] };  // every broadcast of the event: { id, section, stage, firstBoard }
      this.meta = new Map();             // tour id -> { at, rounds }
      this.done = new Map();             // round id -> games, once the round is over
      this.raw = {};
    }

    // The knockout broadcasts are created late, so the list is read again now and then
    async list() {
      if (Date.now() - this.tours.at < 3 * MINUTE) return this.tours.list;
      const found = new Map();
      for (const id of E.lichess.seeds) {
        const j = await this.get(`/api/broadcast/-/-/${id}`);
        for (const t of [...((j.group && j.group.tours) || []), j.tour]) {
          const kind = C.classify(`${j.group ? j.group.name : ''} | ${t.name}`);
          if (kind && !found.has(t.id)) found.set(t.id, { id: t.id, name: t.name, ...kind });
        }
        if (['open', 'women'].every(s => [...found.values()].some(t => t.section === s))) break;
      }
      this.tours = { at: Date.now(), list: [...found.values()].sort((a, b) => a.firstBoard - b.firstBoard) };
      return this.tours.list;
    }

    async rounds(id, maxAge) {
      const have = this.meta.get(id);
      if (have && Date.now() - have.at < maxAge) return have.rounds;
      const j = await this.get(`/api/broadcast/${id}`);
      this.meta.set(id, { at: Date.now(), rounds: j.rounds || [] });
      return j.rounds || [];
    }

    async gamesOf(roundId, firstBoard) {
      if (this.done.has(roundId)) return this.done.get(roundId);
      const j = await this.get(`/api/broadcast/-/-/${roundId}`);
      const games = C.readGames(j, firstBoard);
      if (games.length && games.every(g => g.res !== '*')) this.done.set(roundId, games);
      return games;
    }

    // One pass: which round is on, its top boards, the knockout, and the table when a result may have changed it
    async refresh(sec) {
      const all = await this.list();
      const mine = all.filter(t => t.section === sec);
      const swiss = mine.filter(t => t.stage === 'swiss');
      const ko = mine.filter(t => t.stage === 'ko');
      const old = this.raw[sec] || { games: {}, table: [], ko: [], tableAt: 0 };

      const tours = [];
      for (const [i, t] of swiss.entries()) tours.push({ ...t, rounds: await this.rounds(t.id, i ? 60 * MINUTE : 40e3) });
      const rounds = C.mergeRounds(tours, E.sections[sec]);

      const games = { ...old.games };
      const show = [C.currentRound(rounds)];
      const next = rounds.find(r => r.state === 'next');
      if (next && show[0] && show[0].state !== 'live') show.push(next);
      for (const r of show) if (r) games[r.key] = await this.gamesOf(r.parts[0].id, r.parts[0].firstBoard);

      const koRounds = [];
      for (const t of ko)
        for (const r of await this.rounds(t.id, 40e3)) {
          const state = C.roundState(r);
          const label = C.stageOf(r.name) ? r.name : `${t.name || ''} ${r.name}`;
          koRounds.push({ label, state, at: r.startsAt || null, url: r.url, games: state === 'next' && koRounds.some(k => k.state === 'next') ? [] : await this.gamesOf(r.id, 1) });
        }

      const settled = JSON.stringify([...Object.values(games), ...koRounds.map(k => k.games)].flat().map(g => g.res));
      let { table, tableAt } = old;
      if (swiss.length && (settled !== old.settled || Date.now() - tableAt > 2 * MINUTE)) {
        table = C.readTable(await this.get(`/broadcast/${swiss[0].id}/players`));
        tableAt = Date.now();
      }
      return (this.raw[sec] = { at: Date.now(), rounds, ko: koRounds, table, games, tableAt, settled });
    }

    // Every board of one Swiss round, across all board groups
    async round(sec, r) {
      const out = [];
      for (const p of r.parts) out.push(...await this.gamesOf(p.id, p.firstBoard));
      return out;
    }

    // One player's games so far: [{ round, color, opp, res }]
    async player(sec, row, rounds) {
      const top = this.tours.list.find(t => t.section === sec && t.stage === 'swiss');
      const j = await this.get(`/broadcast/${top.id}/players/${encodeURIComponent(row.id || row.name)}`);
      const no = new Map();
      for (const r of rounds) for (const p of r.parts) no.set(p.id, r.key);
      return (j.games || []).map(g => ({
        round: no.get(g.round) || '', color: g.color === 'white' ? 'w' : 'b', opp: g.opponent.name,
        res: g.points === '1' ? 1 : g.points === '0' ? 0 : g.points ? 0.5 : null,
      })).sort((a, b) => a.round - b.round);
    }
  }

  // Documents: live/<section>, rounds/<section>-<n>, paths/<section>. Written by scripts/pull.js.
  class RelayFeed {
    constructor(db) { this.kind = 'relay'; this.db = db; this.stop = null; this.paths = {}; }

    watch(sec, onRaw, onError) {
      if (this.stop) this.stop();
      this.stop = this.db.doc(`live/${sec}`).onSnapshot(s => { if (s.exists) onRaw(s.data()); }, onError);
    }

    async round(sec, r) {
      const s = await this.db.doc(`rounds/${sec}-${r.key}`).get();
      return s.exists ? s.data().games : [];
    }

    async player(sec, row) {
      if (!this.paths[sec]) {
        const s = await this.db.doc(`paths/${sec}`).get();
        this.paths[sec] = s.exists ? s.data() : {};
      }
      return (this.paths[sec][row.id || row.name] || []).map(([round, color, opp, res]) => ({ round, color, opp, res }));
    }
  }

  return { LichessFeed, RelayFeed };
})();

if (typeof module !== 'undefined') module.exports = Feeds;
