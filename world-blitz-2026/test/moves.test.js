const test = require('node:test');
const assert = require('node:assert/strict');
const Moves = require('../moves.js');
const Core = require('../core.js');

const board = text => { const { list } = Moves.line(text); return Moves.fen(list[list.length - 1], list.length - 1).split(' ')[0]; };

test('replays a whole game: castling, captures, checks and mate (Morphy, Paris 1858)', () => {
  const opera = 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#';
  const { list } = Moves.line(opera), end = list.length - 1;
  assert.equal(end, 33);
  assert.equal(Moves.fen(list[end], end), '1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b - - 0 17');
  assert.equal(Moves.uci(list[end]), 'd1d8');
  assert.equal(Moves.uci(list[23]), 'e1c1');
  assert.equal(Moves.inCheck(list[end].b, false), true);
});

test('special moves', () => {
  assert.equal(board('e4 a6 e5 d5 exd6'), 'rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR');                  // en passant
  assert.equal(board('a4 b5 axb5 a6 bxa6 Nc6 a7 Rb8 a8=Q'), 'Qrbqkbnr/2pppppp/2n5/8/8/8/1PPPPPPP/RNBQKBNR'); // promotion
  assert.equal(board('e4 e5 d4 Bb4+ Nc3 d6 Ne2'), 'rnbqk1nr/ppp2ppp/3p4/4p3/1b1PP3/2N5/PPP1NPPP/R1BQKB1R');  // the c3 knight is pinned
});

test('thinking times come from the clocks: 3 minutes to start with, 2 seconds back for every move', () => {
  const c = Moves.packClocks([182, 180, 170, null, 171, 100]);
  const { times, begin } = Moves.timing(c, 6);
  assert.deepEqual(begin, [180, 180]);
  // White: at once, 14 s, 1 s. Black: 2 s, a gap counted as 1 s, then 83 s. The fifth clock went up by a rounding second.
  assert.deepEqual(times, [0, 0, 2, 14, 1, 1, 83]);
  assert.deepEqual(Moves.timing(Moves.packClocks([240, 141, 236]), 3, true), { times: [0, 0, 0, 6], begin: [238, 139] });
});

test('a move that fits no piece stops the replay instead of inventing a position', () => {
  assert.equal(Moves.line('e4 e5 Ke3 Nc6').list.length, 3);
});

test('adding moves to a known game gives the same as starting over', () => {
  const first = Moves.line('e4 c5 Nf3'), more = Moves.line('e4 c5 Nf3 d6 d4', first);
  assert.deepEqual(more, Moves.line('e4 c5 Nf3 d6 d4'));
  assert.equal(more.list[3], first.list[3]);
  assert.deepEqual(Moves.line('d4', more), Moves.line('d4'));
  assert.deepEqual(Moves.line('e4 c5 Nf', more).list.length, 3);
});

test('reads broadcast PGN with clocks, comments and several games', () => {
  const pgn = `[Event "x"]\n[White "A"]\n[Black "B"]\n[Result "1/2-1/2"]\n[WhiteFideId "11"]\n[BlackFideId "22"]\n[GameURL "https://lichess.org/broadcast/a/b/ROUND/GAMEONE1"]\n\n1. e4 { [%eval 0.2] [%clk 0:03:01] } 1... c5?! { Inaccuracy [x]. } { [%clk 0:02:59] } 2. Nf3 $6 1/2-1/2\n\n\n[Event "x"]\n[White "C"]\n[Black "D"]\n[Result "*"]\n[GameURL "https://lichess.org/broadcast/a/b/ROUND/GAMETWO2"]\n\n *\n\n\n`;
  const [one, two] = Moves.read(pgn);
  assert.deepEqual([one.id, one.white, one.black, one.res, one.m], ['GAMEONE1', '11', '22', '½-½', 'e4 c5 Nf3']);
  assert.deepEqual([1, 2, 3].map(n => Moves.clockAt(one.c, n)), [181, 179, null]);
  assert.deepEqual([two.id, two.white, two.res, two.m], ['GAMETWO2', 'C', '*', '']);
});

const raw = () => ({
  at: 1000e3, rounds: [{ key: '1', state: 'done' }, { key: '2', state: 'next' }], games: { 1: [] }, ko: [], whole: ['1'],
  book: { players: { 11: { id: 11, name: 'Tal, Mikhail', fed: 'LAT', rating: 2700, title: 'GM' }, 22: { id: 22, name: 'Keres, Paul', fed: 'EST', rating: 2690, title: 'GM' } }, results: { 1: [['11', '22', '1-0']] } },
});
const look = () => ({ fen: '8/8/4k3/8/8/4K3/8/8 w - - 0 40', last: 'e4e3', white: 900, black: 4200 });

test('the fast record brings new pairings, positions, clocks and results', () => {
  const before = raw(), frozen = JSON.stringify(before);
  const now = { at: 1010e3, key: '2', parts: [{ label: 'Round 2', state: 'live', url: 'https://lichess.org/broadcast/a/b/R2' }], games: [[0, 'g1', '22', '11', '½-½', -1, '', '']] };
  const m = Core.overlay(before, now, look);
  assert.equal(JSON.stringify(before), frozen);
  assert.equal(m.rounds[1].state, 'live');
  assert.deepEqual([m.games['2'][0].w.name, m.games['2'][0].w.clock, m.games['2'][0].url], ['Keres, Paul', 900, 'https://lichess.org/broadcast/a/b/R2/g1']);
  assert.deepEqual(Core.standings(m.book).map(p => [p.name, p.pts]), [['Tal, Mikhail', 1.5], ['Keres, Paul', 0.5]]);
});

test('a fast record that has fallen behind is ignored', () => {
  const full = raw();
  assert.equal(Core.overlay(full, { at: 900e3, key: '2', parts: [], games: [] }, look), full);
  assert.equal(Core.overlay(full, null, look), full);
});

test('in the knockout the fast record carries every game of the matches', () => {
  const url = 'https://lichess.org/broadcast/a/b/K';
  const now = { at: 1010e3, key: 'ko', parts: [{ label: 'Finals | Game 1', state: 'done', url }, { label: 'Finals | Game 2', state: 'live', url }], games: [[0, 'f1', '11', '22', '1-0', -1, '', ''], [1, 'f2', '22', '11', '*', 3, '', '']] };
  const m = Core.overlay(raw(), now, look), b = Core.bracket(Core.standings(m.book), m.ko, true);
  assert.deepEqual([b.final.pa, b.final.pb, b.final.live], [1, 0, true]);
  assert.equal(Core.gameToShow(b.final).id, 'f2');
});
