/* Reads recorded games (PGN) and replays them move by move. Just enough chess for that:
   it trusts that the moves are legal and only works out which piece each one means. */
const Moves = (() => {
  'use strict';

  const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]], STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const LEAP = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  const RAYS = { B: DIAGONAL, R: STRAIGHT, Q: [...DIAGONAL, ...STRAIGHT] };

  // A position: b = 64 squares from a8 to h1, white = White to move, ep = square a pawn just skipped, last = [from, to]
  const start = () => ({ b: [...'rnbqkbnrpppppppp', ...'.'.repeat(32), ...'PPPPPPPPRNBQKBNR'], white: true, ep: -1, last: null, san: '' });

  const index = (file, rank) => (8 - rank) * 8 + 'abcdefgh'.indexOf(file);
  const square = i => 'abcdefgh'[i & 7] + (8 - (i >> 3));
  const step = (i, [x, y]) => { const f = (i & 7) + x, r = (i >> 3) + y; return f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 8 + f : -1; };
  const own = (kind, white) => (white ? kind : kind.toLowerCase());

  // Squares from which a piece of this kind and colour looks at square `to`
  function lookingAt(b, to, kind, white) {
    const me = own(kind, white), out = [];
    if (kind === 'N' || kind === 'K') {
      for (const d of kind === 'N' ? LEAP : RAYS.Q) { const i = step(to, d); if (i >= 0 && b[i] === me) out.push(i); }
    } else if (kind === 'P') {
      for (const x of [-1, 1]) { const i = step(to, [x, white ? 1 : -1]); if (i >= 0 && b[i] === me) out.push(i); }
    } else {
      for (const d of RAYS[kind]) for (let i = step(to, d); i >= 0; i = step(i, d)) if (b[i] !== '.') { if (b[i] === me) out.push(i); break; }
    }
    return out;
  }

  const inCheck = (b, white) => { const k = b.indexOf(own('K', white)); return k >= 0 && [...'PNBRQK'].some(x => lookingAt(b, k, x, !white).length > 0); };

  function moved(pos, from, to, promote) {
    const b = pos.b.slice(), pawn = b[from].toUpperCase() === 'P';
    if (pawn && to === pos.ep) b[to + (pos.white ? 8 : -8)] = '.';
    b[to] = promote ? own(promote, pos.white) : b[from];
    b[from] = '.';
    return { b, white: !pos.white, ep: pawn && Math.abs(to - from) === 16 ? (from + to) / 2 : -1, last: [from, to] };
  }

  // The position after a move such as "Nbd7", "exd8=Q+" or "O-O", or null if no piece can make it
  function play(pos, san) {
    const s = san.replace(/[+#!?]+$/, ''), white = pos.white;
    const castle = /^[O0]-[O0](-[O0])?$/.exec(s);
    if (castle) {
      const row = white ? 56 : 0, [to, rookFrom, rookTo] = castle[1] ? [2, 0, 3] : [6, 7, 5];
      const next = moved(pos, row + 4, row + to);
      next.b[row + rookTo] = next.b[row + rookFrom]; next.b[row + rookFrom] = '.';
      return { ...next, san };
    }
    const m = /^([KQRBN])?([a-h])?([1-8])?(x)?([a-h])([1-8])(?:=?([QRBN]))?$/.exec(s);
    if (!m) return null;
    const [, kind = 'P', file, rank, takes, toFile, toRank, promote] = m, to = index(toFile, toRank);
    let from;
    if (kind === 'P' && !takes) {
      const back = white ? 8 : -8, me = own('P', white);
      from = pos.b[to + back] === me ? to + back : pos.b[to + back] === '.' && pos.b[to + 2 * back] === me ? to + 2 * back : -1;
    } else {
      const fits = lookingAt(pos.b, to, kind, white).filter(i => (!file || square(i)[0] === file) && (!rank || square(i)[1] === rank));
      // Two pieces fit but the notation names neither: one of them is pinned
      from = fits.length > 1 ? fits.find(i => !inCheck(moved(pos, i, to).b, white)) : fits[0];
    }
    return from >= 0 ? { ...moved(pos, from, to, promote), san } : null;
  }

  // "e4 c5 Nf3" -> every position from the start. Pass the last answer to add only the new moves.
  function line(text, before) {
    const sans = text ? text.split(' ') : [];
    const keep = before && before.text && (text === before.text || text.startsWith(`${before.text} `)) ? before.list.slice() : [start()];
    for (let i = keep.length - 1; i < sans.length; i++) {
      const next = play(keep[i], sans[i]);
      if (!next) break;
      keep.push(next);
    }
    return { text, list: keep };
  }

  const uci = pos => (pos.last ? square(pos.last[0]) + square(pos.last[1]) : '');

  // Position number `ply` of a game as FEN. Castling rights are not tracked, so they are left out.
  function fen(pos, ply) {
    const rows = Array.from({ length: 8 }, (_, r) => pos.b.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, d => d.length));
    return `${rows.join('/')} ${pos.white ? 'w' : 'b'} - - 0 ${(ply >> 1) + 1}`;
  }

  // Clocks travel as two base-36 digits per move, in seconds
  const packClocks = list => list.map(s => (s == null ? '--' : Math.min(1295, s).toString(36).padStart(2, '0'))).join('');
  const clockAt = (packed, ply) => { const t = (packed || '').substr((ply - 1) * 2, 2); return ply < 1 || !t || t === '--' ? null : parseInt(t, 36); };

  // How long each move really took, in seconds. The recorded clocks already include the 2 seconds gained by the move.
  // times[k] belongs to move k (1 = White's first), left[side] is what each player began with.
  // A deciding game starts with other clocks, so there the first recorded clock tells.
  function timing(packed, plies, decider) {
    const first = k => { const t = clockAt(packed, k); return t == null ? 180 : Math.max(1, t - 2); };
    const begin = decider ? [first(1), first(2)] : [180, 180], left = begin.slice(), times = [0];
    for (let k = 1; k <= plies; k++) {
      const side = (k - 1) % 2, now = clockAt(packed, k);
      const took = now == null ? 1 : Math.max(0, left[side] + 2 - now);   // a gap in the record: a quick move
      left[side] = now == null ? Math.max(0, left[side] + 2 - took) : now;
      times.push(took);
    }
    return { times, begin };
  }

  // PGN text -> [{ id, white, black, res, m: "e4 c5", c: packed clocks }]. Players are named by FIDE id where there is one.
  function read(text) {
    const out = [];
    for (const part of String(text).split(/\n(?=\[Event )/)) {
      const gap = part.search(/\r?\n\r?\n/);
      if (gap < 0) continue;
      const tags = {};
      for (const [, k, v] of part.slice(0, gap).matchAll(/^\[(\w+) "(.*)"\]\s*$/gm)) tags[k] = v;
      const sans = [], clocks = [];
      for (const [, note, , move] of part.slice(gap).matchAll(/\{([^}]*)\}|(\d+\.+|1-0|0-1|1\/2-1\/2|\*|\$\d+)|([^\s{}]+)/g)) {
        if (move) { sans.push(move.replace(/[!?]+$/, '')); clocks.push(null); continue; }
        const t = note && /\[%clk (\d+):(\d+):(\d+)/.exec(note);
        if (t && clocks.length) clocks[clocks.length - 1] = t[1] * 3600 + t[2] * 60 + +t[3];
      }
      const url = tags.GameURL || tags.ChapterURL || '';
      const who = side => ({ id: +tags[`${side}FideId`] || 0, name: tags[side] || '', title: tags[`${side}Title`] || '', rating: +tags[`${side}Elo`] || 0, fed: '' });
      out.push({ id: url.split('/').pop(), url, w: who('White'), b: who('Black'), white: tags.WhiteFideId || tags.White || '', black: tags.BlackFideId || tags.Black || '', res: (tags.Result || '*').replace('1/2-1/2', '½-½'), m: sans.join(' '), c: packClocks(clocks) });
    }
    return out;
  }

  return { start, play, line, fen, uci, inCheck, read, packClocks, clockAt, timing };
})();

if (typeof module !== 'undefined') module.exports = Moves;
