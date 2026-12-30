/* Turns Lichess broadcast JSON into the small model the page draws.
   No DOM and no network here, so the same file runs in the browser, in the pull script and in the tests. */
const Core = (() => {
  'use strict';

  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const SCORE = { '1-0': [1, 0], '0-1': [0, 1], '½-½': [0.5, 0.5] };
  const HALF_HOUR = 30 * 60e3;

  /* ---------- names and numbers ---------- */

  // 10.5 -> "10½"
  const points = n => {
    if (n == null || Number.isNaN(+n)) return '';
    const whole = Math.floor(+n);
    return +n - whole >= 0.5 ? (whole ? `${whole}½` : '½') : String(whole);
  };

  // "Carlsen, Magnus" -> "Magnus Carlsen". Names without a comma are already in display order.
  const fullName = name => {
    const m = /^([^,]+),\s*(.+)$/.exec(name || '');
    return m ? `${m[2]} ${m[1]}` : name || '';
  };

  // What a commentator would say: "Carlsen", "Praggnanandhaa". Drops trailing initials.
  const shortName = name => {
    const n = (name || '').trim();
    if (n.includes(',')) return n.split(',')[0].trim();
    return n.replace(/(\s+[A-Z]\.?)+$/, '') || n;
  };

  const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const inWords = n => WORDS[n] || String(n);
  const capital = s => s.charAt(0).toUpperCase() + s.slice(1);

  const listNames = names =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

  /* ---------- timetable ---------- */

  // Every slot of a section in order: rounds "1".."19", then "sf" and "f"
  function timetable(sec) {
    const out = [];
    for (const [first, count, start] of sec.days)
      for (let i = 0; i < count; i++)
        out.push({ key: String(first + i), label: `Round ${first + i}`, at: Date.parse(start) + i * HALF_HOUR });
    out.push({ key: 'sf', label: 'Semifinals', at: Date.parse(sec.semis) });
    out.push({ key: 'f', label: 'Final', at: Date.parse(sec.final) });
    return out;
  }

  /* ---------- reading Lichess ---------- */

  // Lichess splits one section into several broadcasts, such as
  // "... | Blitz | Stage 1 | Open | Boards 31-60". Says which part a broadcast is, or null if it is not ours.
  function classify(name) {
    const s = (name || '').toLowerCase().replace(/rapid\s*(&|and)\s*blitz/g, ' ');
    if (!/blitz/.test(s) || /\bteams?\b/.test(s)) return null;
    const boards = /boards?\s*(\d+)/.exec(s);
    return {
      section: /wom[ae]n/.test(s) ? 'women' : 'open',
      stage: /stage\s*(2|ii)\b|knock|final/.test(s) ? 'ko' : 'swiss',
      firstBoard: boards ? +boards[1] : 1,
    };
  }

  const roundState = r => (r.finishedAt || r.finished ? 'done' : r.ongoing ? 'live' : 'next');
  const firstNumber = s => { const m = /(\d+)/.exec(s || ''); return m ? +m[1] : null; };

  // Joins the round lists of all board groups, so that round 16 knows every broadcast round that holds its games
  function mergeRounds(tours, sec) {
    const slots = timetable(sec);
    const map = new Map();
    for (const t of tours.slice().sort((a, b) => a.firstBoard - b.firstBoard))
      for (const r of t.rounds || []) {
        const n = firstNumber(r.name);
        if (!n) continue;
        const have = map.get(n) || { key: String(n), label: `Round ${n}`, at: slots[n - 1] && slots[n - 1].at, state: 'next', parts: [] };
        // The first group holds the top boards, and those decide the state of the round
        if (!have.parts.length) { have.state = roundState(r); have.url = r.url; have.at = r.startsAt || have.at; }
        have.parts.push({ id: r.id, firstBoard: t.firstBoard });
        map.set(n, have);
      }
    return [...map.values()].sort((a, b) => a.key - b.key);
  }

  function readPlayer(p) {
    p = p || {};
    return { name: p.name || '', title: p.title || '', rating: p.rating || 0, fed: p.fed || '', id: p.fideId || 0, clock: p.clock == null ? null : p.clock };
  }

  function readGames(json, firstBoard) {
    const base = (json.round && json.round.url) || '';
    return (json.games || []).map((g, i) => {
      const [w, b] = g.players || [];
      return {
        id: g.id, board: (firstBoard || 1) + i, w: readPlayer(w), b: readPlayer(b),
        res: SCORE[g.status] ? g.status : '*', fen: g.fen || START, last: g.lastMove || '',
        think: g.thinkTime == null ? null : g.thinkTime, url: base ? `${base}/${g.id}` : '',
      };
    });
  }

  function readTable(json) {
    const rows = (json || []).map(p => ({
      rank: p.rank || 0, name: p.name || '', title: p.title || '', fed: p.fed || '', id: p.fideId || 0,
      rating: (p.ratingsMap && p.ratingsMap.blitz) || p.rating || 0,
      pts: p.score == null ? 0 : p.score, played: p.played || 0,
      tb: (p.tiebreaks || []).map(t => [t.extendedCode, t.points]),
      perf: (p.performances && p.performances.blitz && p.performances.blitz.rating) || 0,
      diff: p.ratingDiffs && p.ratingDiffs.blitz != null ? p.ratingDiffs.blitz : null,
    }));
    const tb = r => r.tb.map(t => t[1]);
    rows.sort((a, b) => (a.rank && b.rank ? a.rank - b.rank : 0) || b.pts - a.pts ||
      tb(b).reduce((d, x, i) => d || x - (tb(a)[i] || 0), 0) || b.rating - a.rating);
    rows.forEach((r, i) => { r.rank = r.rank || i + 1; });
    return rows;
  }

  /* ---------- knockout ---------- */

  const samePlayer = (p, q) => !!p && !!q && (p.id && q.id ? p.id === q.id : p.name === q.name);

  // One match: a list of its games in order, seen from side a. Four games, then one sudden-death game
  // in which a draw wins the match for Black.
  function playMatch(a, b, games) {
    const m = { a, b, cells: [], pa: 0, pb: 0, winner: null, live: false, started: games.length > 0, games };
    games.forEach((g, i) => {
      const aWhite = samePlayer(g.w, a);
      const s = SCORE[g.res];
      const cell = { a: null, b: null, sudden: i >= 4, live: !s && g.state !== 'next' };
      if (s) {
        cell.a = s[aWhite ? 0 : 1]; cell.b = s[aWhite ? 1 : 0];
        if (i < 4) { m.pa += cell.a; m.pb += cell.b; }
        else if (!m.winner) m.winner = cell.a === cell.b ? (aWhite ? 'b' : 'a') : cell.a > cell.b ? 'a' : 'b';
      }
      if (cell.live) m.live = true;
      m.cells.push(cell);
    });
    if (m.pa > 2) m.winner = 'a';
    if (m.pb > 2) m.winner = 'b';
    return m;
  }

  const stageOf = name => (/semi/i.test(name) ? 'sf' : /final/i.test(name) ? 'f' : null);

  // koRounds: [{ label, state, games }] in playing order. table: final Swiss order.
  function bracket(table, koRounds, swissDone) {
    const seeds = table.slice(0, 4);
    const seedOf = p => { const i = seeds.findIndex(s => samePlayer(s, p)); return i < 0 ? 9 : i; };
    const matches = stage => {
      const found = [];
      for (const r of koRounds) {
        if (stageOf(r.label) !== stage) continue;
        for (const g of r.games || []) {
          if (!g.w.name || !g.b.name) continue;
          let m = found.find(x => (samePlayer(x.a, g.w) && samePlayer(x.b, g.b)) || (samePlayer(x.a, g.b) && samePlayer(x.b, g.w)));
          if (!m) {
            const [a, b] = seedOf(g.w) <= seedOf(g.b) ? [g.w, g.b] : [g.b, g.w];
            found.push(m = { a, b, list: [] });
          }
          m.list.push({ ...g, state: r.state });
        }
      }
      return found.map(m => ({ ...playMatch(m.a, m.b, m.list), seedA: seedOf(m.a) + 1, seedB: seedOf(m.b) + 1 }))
        .sort((x, y) => x.seedA - y.seedA);
    };

    let sf = matches('sf');
    const known = sf.length > 0;
    if (!known && seeds.length === 4)
      sf = [[0, 3], [1, 2]].map(([x, y]) => ({ ...playMatch(seeds[x], seeds[y], []), seedA: x + 1, seedB: y + 1 }));
    let final = matches('f')[0] || null;
    if (!final) {
      const w = sf.map(m => (m.winner ? m[m.winner] : null));
      final = { ...playMatch(w[0] || null, w[1] || null, []), seedA: null, seedB: null };
      if (w[0]) final.seedA = seedOf(w[0]) + 1;
      if (w[1]) final.seedB = seedOf(w[1]) + 1;
    }
    return { sf, final, projected: !known && !swissDone, champion: final.winner ? final[final.winner] : null };
  }

  /* ---------- where the event stands ---------- */

  // before | swiss | cut | sf | f | done
  function phase(model) {
    const { rounds, bracket: b, total } = model;
    if (b.champion) return 'done';
    if (b.final.started) return 'f';
    if (b.sf.some(m => m.started)) return 'sf';
    const done = rounds.filter(r => r.state === 'done').length;
    if (done >= total) return 'cut';
    return done || rounds.some(r => r.state === 'live') ? 'swiss' : 'before';
  }

  // The round to show when nobody has picked one: live, else the next one once it is paired, else the last finished
  function currentRound(rounds, isPaired) {
    const live = rounds.filter(r => r.state === 'live');
    if (live.length) return live[live.length - 1];
    const done = rounds.filter(r => r.state === 'done');
    const next = rounds.find(r => r.state === 'next');
    if (next && isPaired && isPaired(next)) return next;
    return done[done.length - 1] || next || null;
  }

  const gapText = g => (g === 0.5 ? 'half a point' : g === 1 ? 'one point' : `${points(g)} points`);

  function headline(model, eventName) {
    const ph = phase(model);
    const { table, rounds, bracket: b, total } = model;
    const n = p => shortName(p.name);
    if (ph === 'done') return `${fullName(b.champion.name)} wins the ${eventName}`;
    if (ph === 'f') return `${n(b.final.a)} against ${n(b.final.b)} for the title`;
    if (ph === 'sf') {
      const through = b.sf.filter(m => m.winner).map(m => n(m[m.winner]));
      if (through.length === 2) return `${listNames(through)} will play for the title`;
      if (through.length === 1) return `${through[0]} is in the final`;
      return `Semifinals: ${b.sf.map(m => `${n(m.a)} v ${n(m.b)}`).join(', ')}`;
    }
    if (ph === 'cut') return `${listNames(table.slice(0, 4).map(n))} reach the knockout`;
    if (ph === 'before' || !table.length) return `${eventName}`;
    const left = total - rounds.filter(r => r.state === 'done').length;
    const togo = `${inWords(left)} round${left === 1 ? '' : 's'} to go`;
    const top = table.filter(p => p.pts === table[0].pts);
    if (top.length === 1) return `${n(top[0])} leads by ${gapText(table[0].pts - (table[1] ? table[1].pts : 0))}, ${togo}`;
    if (top.length <= 3) return `${listNames(top.map(n))} share the lead, ${togo}`;
    return `${capital(inWords(top.length))} players share the lead, ${togo}`;
  }

  return {
    START, SCORE, points, fullName, shortName, listNames, timetable, classify, roundState, mergeRounds, readGames, readTable,
    samePlayer, playMatch, stageOf, bracket, phase, currentRound, headline,
  };
})();

if (typeof module !== 'undefined') module.exports = Core;
