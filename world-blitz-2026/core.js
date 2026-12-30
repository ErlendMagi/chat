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

  // Where the family name is said first: Yu Yangyi, not Yangyi Yu
  const FAMILY_FIRST = new Set(['CHN', 'HKG', 'KOR', 'MAC', 'MGL', 'SGP', 'TPE', 'VIE']);

  // { name: "Carlsen, Magnus" } -> "Magnus Carlsen". Names without a comma are already in display order.
  const fullName = p => {
    const m = /^([^,]+),\s*(.+)$/.exec(p.name || '');
    return !m ? p.name || '' : FAMILY_FIRST.has(p.fed) ? `${m[1]} ${m[2]}` : `${m[2]} ${m[1]}`;
  };

  // What a commentator would say: "Carlsen", "Praggnanandhaa". Drops trailing initials.
  const shortName = p => {
    const n = (p.name || '').trim();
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
        if (!have.parts.length) {
          have.state = roundState(r);
          // Lichess starts its broadcast 2 minutes late. Only a real change of plan moves the official time.
          if (r.startsAt && !(Math.abs(r.startsAt - have.at) < 6 * 60e3)) have.at = r.startsAt;
        }
        have.parts.push({ id: r.id, url: r.url, state: roundState(r) });
        map.set(n, have);
      }
    return [...map.values()].sort((a, b) => a.key - b.key);
  }

  function readPlayer(p) {
    p = p || {};
    return { name: p.name || '', title: p.title || '', rating: p.rating || 0, fed: p.fed || '', id: p.fideId || 0, clock: p.clock == null ? null : p.clock };
  }

  function readGames(json) {
    const base = (json.round && json.round.url) || '';
    return (json.games || []).map(g => {
      const [w, b] = g.players || [];
      return {
        id: g.id, w: readPlayer(w), b: readPlayer(b),
        res: SCORE[g.status] ? g.status : '*', fen: g.fen || START, last: g.lastMove || '',
        think: g.thinkTime == null ? null : g.thinkTime, url: base ? `${base}/${g.id}` : '',
      };
    });
  }

  /* ---------- standings ----------
     Lichess lets any site read its games but not its standings, so they are worked out here.
     A book holds everything needed: { players: { key: {...} }, results: { "16": [[white, black, "1-0"], ...] } }
     A fourth item, 1, marks a game that was decided because the opponent never appeared. */

  const keyOf = p => String(p.id || p.name);

  // Decided while still on move 1, so Black never made a move
  const noShow = g => g.res !== '*' && / 1$/.test(g.fen);

  // Files the results of one round in the book
  function record(book, round, games) {
    for (const g of games)
      for (const p of [g.w, g.b])
        if (p.name) book.players[keyOf(p)] = { id: p.id, name: p.name, title: p.title, fed: p.fed, rating: p.rating };
    book.results[round] = games.filter(g => g.w.name && g.b.name)
      .map(g => (noShow(g) ? [keyOf(g.w), keyOf(g.b), g.res, 1] : [keyOf(g.w), keyOf(g.b), g.res]));
  }

  // Rating points above the average opponent for a score of 50, 51 ... 100 percent (FIDE table 8.1.1)
  const ABOVE = [0, 7, 14, 21, 29, 36, 43, 50, 57, 65, 72, 80, 87, 95, 102, 110, 117, 125, 133, 141, 149, 158, 166, 175, 184, 193,
    202, 211, 220, 230, 240, 251, 262, 273, 284, 296, 309, 322, 336, 351, 366, 383, 401, 422, 444, 470, 501, 538, 589, 677, 800];
  const performance = (average, share) => {
    const p = Math.round(share * 100);
    return Math.floor(average) + (p >= 50 ? ABOVE[p - 50] : -ABOVE[50 - p]);
  };

  const sum = list => list.reduce((s, x) => s + x, 0);
  const cutLowest = list => (list.length ? sum(list) - Math.min(...list) : 0);

  // Order: points, Buchholz Cut 1, Buchholz, average opponent rating Cut 1, direct encounter
  function standings(book) {
    const rows = {};
    for (const [key, p] of Object.entries(book.players)) rows[key] = { ...p, key, pts: 0, won: 0, drawn: 0, lost: 0, met: [] };
    for (const round of Object.values(book.results))
      for (const [w, b, res, absent] of round) {
        const s = SCORE[res];
        if (!s) continue;
        for (const [me, opp, x] of [[rows[w], rows[b], s[0]], [rows[b], rows[w], s[1]]]) {
          me.pts += x;
          me[x === 1 ? 'won' : x ? 'drawn' : 'lost']++;
          me.met.push([opp, x, absent]);
        }
      }
    const list = Object.values(rows);
    for (const r of list) {
      const theirPoints = r.met.map(([o]) => o.pts), theirRatings = r.met.map(([o]) => o.rating);
      r.played = r.met.length;
      r.bh = sum(theirPoints);
      r.bh1 = cutLowest(theirPoints);
      r.aro = r.played > 1 ? Math.round(cutLowest(theirRatings) / (r.played - 1)) : 0;
      // Points against someone who never appeared say nothing about strength
      const real = r.met.filter(([, , absent]) => !absent);
      r.perf = real.length ? performance(sum(real.map(([o]) => o.rating)) / real.length, sum(real.map(([, x]) => x)) / real.length) : 0;
    }
    const direct = (a, b) => { const g = a.met.find(([o]) => o === b); return g ? 1 - 2 * g[1] : 0; };
    list.sort((a, b) => b.pts - a.pts || b.bh1 - a.bh1 || b.bh - a.bh || b.aro - a.aro || direct(a, b) || b.rating - a.rating);
    list.forEach((r, i) => { r.rank = i + 1; delete r.met; });
    return list;
  }

  // Points of every player going into a round
  function pointsBefore(book, round) {
    const out = {};
    for (const [n, games] of Object.entries(book.results))
      if (+n < +round)
        for (const [w, b, res] of games) {
          const s = SCORE[res] || [0, 0];
          out[w] = (out[w] || 0) + s[0]; out[b] = (out[b] || 0) + s[1];
        }
    return out;
  }

  // The pairings with most points at stake first. Lichess lists games in seating order, which differs.
  function byStake(games, before) {
    const stake = g => (before[keyOf(g.w)] || 0) + (before[keyOf(g.b)] || 0);
    return games.slice().sort((a, b) => stake(b) - stake(a));
  }

  // One player's games in order: [{ round, color, opp, res, absent }]
  function playerGames(book, key) {
    const out = [];
    for (const [round, games] of Object.entries(book.results).sort((a, b) => a[0] - b[0]))
      for (const [w, b, res, absent] of games) {
        if (w !== key && b !== key) continue;
        const white = w === key, s = SCORE[res];
        out.push({ round, color: white ? 'w' : 'b', opp: book.players[white ? b : w], res: s ? s[white ? 0 : 1] : null, absent: !!absent });
      }
    return out;
  }

  /* ---------- the fast record ----------
     { sec, at, key: "17" or "ko", parts: [{ label, state, at, url }], games: [[part, id, white, black, result, seconds since the
     last move, clocks, moves], ...] }. It holds the boards being played and is written every few seconds. The full record is
     bigger and comes less often, so the fast one is laid over it. look(id) gives { fen, last, white, black } of a game. */
  function overlay(raw, now, look) {
    if (!raw || !now || now.at < raw.at - 45e3) return raw;
    const player = (key, clock) => ({ id: 0, name: key, title: '', fed: '', rating: 0, ...raw.book.players[key], clock });
    const games = now.games.map(([part, id, w, b, res, since]) => {
      const p = look(id);
      return { part, id, w: player(w, p.white), b: player(b, p.black), res, fen: p.fen, last: p.last, think: since, url: `${now.parts[part].url}/${id}` };
    });
    const out = { ...raw, at: Math.max(raw.at, now.at) };
    if (now.key === 'ko') {
      out.ko = now.parts.map((r, i) => ({ ...r, games: games.filter(g => g.part === i) }));
      return out;
    }
    const rank = { next: 0, live: 1, done: 2 }, state = now.parts[0].state;
    out.rounds = raw.rounds.map(r => (r.key === now.key && rank[state] > rank[r.state] ? { ...r, state } : r));
    out.games = { ...raw.games, [now.key]: games };
    out.book = { players: raw.book.players, results: { ...raw.book.results } };
    if (games.length) record({ players: {}, results: out.book.results }, now.key, games);
    return out;
  }

  /* ---------- knockout ---------- */

  const samePlayer = (p, q) => !!p && !!q && (p.id && q.id ? p.id === q.id : p.name === q.name);

  // One match: a list of its games in order, seen from side a. Four games, then one sudden-death game
  // (marked "sudden") in which a draw wins the match for Black.
  function playMatch(a, b, games) {
    const m = { a, b, cells: [], pa: 0, pb: 0, winner: null, live: false, started: false, games };
    for (const g of games) {
      const s = SCORE[g.res];
      if (m.winner && !s) continue;   // a game that is no longer needed
      const aWhite = samePlayer(g.w, a);
      const cell = { a: null, b: null, sudden: !!g.sudden, live: !s && g.state === 'live' };
      if (s) {
        cell.a = s[aWhite ? 0 : 1]; cell.b = s[aWhite ? 1 : 0];
        if (!g.sudden) { m.pa += cell.a; m.pb += cell.b; }
        else m.winner = cell.a === cell.b ? (aWhite ? 'b' : 'a') : cell.a > cell.b ? 'a' : 'b';
      }
      if (m.pa > 2) m.winner = 'a';
      if (m.pb > 2) m.winner = 'b';
      if (cell.live) m.live = true;
      m.cells.push(cell);
    }
    m.started = m.cells.some(c => c.a != null || c.live);
    return m;
  }

  // The game of a match to put on the big board: the one being played, else the last one with a result
  function gameToShow(m) {
    const ended = m.games.filter(g => SCORE[g.res]);
    return (!m.winner && m.games.filter(g => g.state === 'live' && !SCORE[g.res]).pop()) || ended[ended.length - 1] || m.games[0] || null;
  }

  const stageOf = name => (/semi/i.test(name) ? 'sf' : /final/i.test(name) ? 'f' : null);
  const isSudden = name => /sudden|armageddon|tie-?break/i.test(name);
  // Lichess may give every game a round ("Semifinals | Game 2") or put a whole stage into one ("Semifinals").
  // So a game is named by its place in the match: four games, and a fifth can only be the deciding one.
  const gameLabel = (name, nth) => (isSudden(name) || nth > 3 ? 'Deciding game' : `Game ${nth + 1}`);
  const gameState = (g, round) => (SCORE[g.res] ? 'done' : round !== 'next' && g.last ? 'live' : 'next');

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
          m.list.push([g, r]);
        }
      }
      // A game is named by its place in the match. The feed can list them out of order, so played ones go first.
      const begun = ([g]) => !!(g.last || SCORE[g.res]);
      for (const m of found) {
        m.list = m.list.sort((x, y) => begun(y) - begun(x)).map(([g, r], i) => {
          const label = gameLabel(r.label, i);
          return { ...g, state: gameState(g, r.state), sudden: label === 'Deciding game', label };
        });
      }
      // A game without a result is over all the same once a later one has begun
      for (const m of found) m.list.forEach((g, i) => { if (g.state === 'live' && m.list.slice(i + 1).some(x => x.state !== 'next')) g.state = 'done'; });
      return found.map(m => {
        const match = { ...playMatch(m.a, m.b, m.list), seedA: seedOf(m.a) + 1, seedB: seedOf(m.b) + 1 };
        // Lichess lists all four games in advance. Once the match is decided, the rest are not played.
        if (match.winner) match.games = match.games.filter(g => g.state !== 'next');
        return match;
      }).sort((x, y) => x.seedA - y.seedA);
    };

    // First plays fourth, second plays third. A pairing on the boards replaces the expected one.
    // Games entered by mistake turn up in the feed now and then. So only the qualified players count, each has one
    // semifinal, and if the feed lists more, the one with the most results is the real one.
    const listed = matches('sf'), results = m => m.games.filter(g => SCORE[g.res]).length, meets = m => m.seedA + m.seedB === 5;
    let sf = [];
    for (const m of listed.filter(m => !swissDone || (m.seedA < 9 && m.seedB < 9)).sort((x, y) => results(y) - results(x) || meets(y) - meets(x))) {
      if (!sf.some(n => [n.a, n.b].some(p => samePlayer(p, m.a) || samePlayer(p, m.b)))) sf.push(m);
    }
    sf.sort((x, y) => x.seedA - y.seedA);
    const known = sf.length > 0;
    if (sf.length < 2 && seeds.length === 4) {
      const playing = p => sf.some(m => samePlayer(m.a, p) || samePlayer(m.b, p));
      const free = seeds.map((_, i) => i).filter(i => !playing(seeds[i]));
      const pairs = known ? [free] : [[0, 3], [1, 2]];
      sf = sf.concat(pairs.filter(p => p.length === 2).map(([x, y]) => ({ ...playMatch(seeds[x], seeds[y], []), seedA: x + 1, seedB: y + 1 })))
        .sort((x, y) => x.seedA - y.seedA);
    }
    // The final is the match of the two winners, even while it is still listed among the semifinals
    const w = sf.map(m => (m.winner ? m[m.winner] : null)), finals = matches('f');
    const ofWinners = [...finals, ...listed].filter(m => w.every(p => samePlayer(m.a, p) || samePlayer(m.b, p)));
    let final = w[0] && w[1] ? ofWinners.find(m => m.started) || ofWinners[0] : finals[0];
    if (!final) {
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

  function headline(model, title) {
    const ph = phase(model);
    const { table, rounds, bracket: b, total } = model;
    const n = shortName;
    if (ph === 'done') return `${fullName(b.champion)} wins the ${title}`;
    if (ph === 'f') return `${n(b.final.a)} against ${n(b.final.b)} for the title`;
    if (ph === 'sf') {
      const through = b.sf.filter(m => m.winner).map(m => n(m[m.winner]));
      if (through.length === 2) return `${listNames(through)} will play for the title`;
      if (through.length === 1) return `${through[0]} is in the final`;
      return `Semifinals: ${b.sf.map(m => `${n(m.a)} v ${n(m.b)}`).join(', ')}`;
    }
    if (ph === 'cut') return `${listNames(table.slice(0, 4).map(n))} reach the knockout`;
    if (ph === 'before' || !table.length) return title;
    const left = total - rounds.filter(r => r.state === 'done').length;
    const togo = `${inWords(left)} round${left === 1 ? '' : 's'} to go`;
    const top = table.filter(p => p.pts === table[0].pts);
    if (top.length === 1) return `${n(top[0])} leads by ${gapText(table[0].pts - (table[1] ? table[1].pts : 0))}, ${togo}`;
    if (top.length <= 3) return `${listNames(top.map(n))} share the lead, ${togo}`;
    return `${capital(inWords(top.length))} players share the lead, ${togo}`;
  }

  return {
    START, SCORE, points, fullName, shortName, listNames, timetable, classify, roundState, mergeRounds, readGames,
    keyOf, record, overlay, standings, pointsBefore, byStake, playerGames, samePlayer, playMatch, gameToShow, stageOf, bracket, phase, currentRound, headline,
  };
})();

if (typeof module !== 'undefined') module.exports = Core;
