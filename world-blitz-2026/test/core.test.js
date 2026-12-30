const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');
const EVENT = require('../event.js');
const { LichessFeed } = require('../feed.js');
const { fake, fakeFetch } = require('./fake-lichess.js');

const build = async phase => {
  const answer = fake(phase);
  const asked = [];
  const feed = new LichessFeed(fakeFetch(path => { asked.push(path); return answer(path); }));
  const raw = await feed.refresh('open');
  const swissDone = raw.rounds.filter(r => r.state === 'done').length >= 19;
  const table = Core.standings(raw.book);
  const m = { ...raw, total: 19, table, bracket: Core.bracket(table, raw.ko, swissDone) };
  return { m, feed, asked };
};

test('points and names read like a scoreboard', () => {
  assert.equal(Core.points(10.5), '10½');
  assert.equal(Core.points(0.5), '½');
  assert.equal(Core.points(0), '0');
  assert.equal(Core.points(null), '');
  assert.equal(Core.fullName({ name: 'Tal, Mikhail', fed: 'LAT' }), 'Mikhail Tal');
  assert.equal(Core.fullName({ name: 'Xie, Jun', fed: 'CHN' }), 'Xie Jun');
  assert.equal(Core.fullName({ name: 'Praggnanandhaa R', fed: 'IND' }), 'Praggnanandhaa R');
  assert.equal(Core.shortName({ name: 'Tal, Mikhail' }), 'Tal');
  assert.equal(Core.shortName({ name: 'Praggnanandhaa R' }), 'Praggnanandhaa');
  assert.equal(Core.shortName({ name: 'Nihal Sarin' }), 'Nihal Sarin');
});

test('broadcast names are sorted into section, stage and board group', () => {
  const pre = 'FIDE World Rapid & Blitz Championships 2026 | ';
  assert.deepEqual(Core.classify(`${pre}Blitz | Stage 1 | Open | Boards 31-60`), { section: 'open', stage: 'swiss', firstBoard: 31 });
  assert.deepEqual(Core.classify(`${pre}Blitz | Stage 2 | Women`), { section: 'women', stage: 'ko', firstBoard: 1 });
  assert.equal(Core.classify(`${pre}Rapid | Open | Boards 1-30`), null);
  assert.equal(Core.classify('FIDE World Rapid & Blitz Team Championships 2026 | Blitz | Pool A'), null);
});

test('timetable follows the regulations', () => {
  const open = Core.timetable(EVENT.sections.open), women = Core.timetable(EVENT.sections.women);
  assert.equal(open.length, 21);
  assert.equal(women.length, 17);
  const at = (t, k) => new Date(t.find(s => s.key === k).at).toISOString();
  assert.equal(at(open, '13'), '2026-12-29T17:00:00.000Z');
  assert.equal(at(open, '19'), '2026-12-30T13:30:00.000Z');
  assert.equal(at(women, '15'), '2026-12-30T13:00:00.000Z');
});

const P = (name, id) => ({ name, id });
const A = P('Tal, Mikhail', 1), B = P('Keres, Paul', 2);
const g = (w, b, res, sudden) => ({ w, b, res, sudden, last: 'e2e4', state: res === '*' ? 'live' : 'done' });

test('a match is won with 2½ of 4 points', () => {
  const m = Core.playMatch(A, B, [g(A, B, '1-0'), g(B, A, '½-½'), g(A, B, '1-0')]);
  assert.deepEqual([m.pa, m.pb, m.winner], [2.5, 0.5, 'a']);
  assert.equal(Core.playMatch(A, B, [g(A, B, '1-0'), g(B, A, '0-1')]).winner, null);
});

test('at 2 : 2 one game decides, and a draw is enough for Black', () => {
  const level = [g(A, B, '1-0'), g(B, A, '1-0'), g(A, B, '½-½'), g(B, A, '½-½')];
  assert.equal(Core.playMatch(A, B, level).winner, null);
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '*', true)]).live, true);
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '½-½', true)]).winner, 'b');
  assert.equal(Core.playMatch(A, B, [...level, g(B, A, '½-½', true)]).winner, 'a');
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '1-0', true)]).winner, 'a');
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '1-0', true)]).pa, 2);
});

test('a game that is no longer needed does not keep the match alive', () => {
  const m = Core.playMatch(A, B, [g(A, B, '1-0'), g(B, A, '0-1'), g(A, B, '1-0'), g(B, A, '*')]);
  assert.deepEqual([m.winner, m.live, m.cells.length], ['a', false, 3]);
});

test('standings order: points, Buchholz Cut 1, Buchholz, opponent rating, direct encounter', () => {
  const [W, X, Y, Z] = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1, rating: 2700 - i * 100, title: 'GM', fed: 'FID' }));
  const book = { players: {}, results: {} };
  const play = (w, b, res) => ({ w, b, res, fen: '8/8/4k3/8/8/4K3/8/8 w - - 0 60' });
  Core.record(book, '1', [play(W, X, '1-0'), play(Y, Z, '½-½')]);
  Core.record(book, '2', [play(Y, W, '1-0'), play(Z, X, '0-1')]);
  Core.record(book, '3', [play(W, Z, '*'), play(X, Y, '*')]);
  const t = Core.standings(book);
  assert.deepEqual(t.map(p => [p.name, p.pts, p.bh1, p.bh, p.won, p.drawn, p.lost]), [
    ['Y', 1.5, 1, 1.5, 1, 1, 0], ['W', 1, 1.5, 2.5, 1, 0, 1], ['X', 1, 1, 1.5, 1, 0, 1], ['Z', 0.5, 1.5, 2.5, 0, 1, 1]]);
  assert.equal(t[0].perf, 2550 + 193);
  assert.deepEqual(Core.pointsBefore(book, '2'), { 1: 1, 2: 0, 3: 0.5, 4: 0.5 });
  assert.deepEqual(Core.playerGames(book, '1').map(x => [x.round, x.color, x.opp.name, x.res]), [['1', 'w', 'X', 1], ['2', 'b', 'Y', 0], ['3', 'w', 'Z', null]]);
  assert.deepEqual(Core.byStake([play(X, Y, '*'), play(W, Z, '*')], { 1: 2, 2: 0, 3: 1, 4: 0 }).map(x => x.w.name), ['W', 'X']);
});

test('a win against someone who never appeared counts as points, not as performance', () => {
  const [W, X, Y] = ['W', 'X', 'Y'].map((name, i) => ({ name, id: i + 1, rating: 2700 - i * 100, title: 'GM', fed: 'FID' }));
  const book = { players: {}, results: {} };
  const oneMove = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  Core.record(book, '1', [{ w: W, b: X, res: '1-0', fen: oneMove }]);
  Core.record(book, '2', [{ w: Y, b: W, res: '½-½', fen: '8/8/4k3/8/8/4K3/8/8 w - - 0 60' }]);
  const [w, , x] = Core.standings(book).sort((a, b) => a.id - b.id).map((r, i, all) => all[[0, 2, 1][i]]);
  assert.deepEqual([w.pts, w.perf], [1.5, 2500]);
  assert.deepEqual([x.pts, x.played, x.perf], [0, 1, 0]);
  assert.deepEqual(Core.playerGames(book, '1').map(g => g.absent), [true, false]);
  // The first move of a running game is not a no-show
  Core.record(book, '3', [{ w: W, b: X, res: '*', fen: oneMove }]);
  assert.equal(book.results['3'][0].length, 3);
});

test('swiss phase: live round, projected bracket, boards from both groups', async () => {
  const { m, feed } = await build('swiss');
  assert.equal(Core.phase(m), 'swiss');
  assert.equal(Core.currentRound(m.rounds).key, '16');
  assert.equal(m.games['16'].length, 20);
  assert.equal(m.whole.length, 15);
  assert.equal(m.table.length, 40);
  assert.equal(m.bracket.projected, true);
  assert.deepEqual(m.bracket.sf.map(x => [x.seedA, x.seedB]), [[1, 4], [2, 3]]);
  const all = await feed.round('open', m.rounds[15]);
  assert.equal(all.length, 20);
  assert.match(Core.headline(m, 'World Blitz Championship 2026'), /four rounds to go$/);
  const path = Core.playerGames(m.book, m.table[0].key);
  assert.equal(path.length, 16);
  assert.equal(path.filter(x => x.res != null).reduce((s, x) => s + x.res, 0), m.table[0].pts);
});

test('the bracket keeps both semifinals when only one is on the boards yet', () => {
  const seeds = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1 }));
  const round = games => [{ label: 'Semifinals | Game 1', state: 'live', games }];
  const pairs = b => b.sf.map(m => `${m.a.name}${m.b.name}${m.started ? ' on' : ''}`);
  assert.deepEqual(pairs(Core.bracket(seeds, [], true)), ['WZ', 'XY']);
  assert.deepEqual(pairs(Core.bracket(seeds, round([g(seeds[2], seeds[1], '*')]), true)), ['WZ', 'XY on']);
  assert.deepEqual(pairs(Core.bracket(seeds, round([g(seeds[3], seeds[0], '1-0'), g(seeds[1], seeds[2], '*')]), true)), ['WZ on', 'XY on']);
});

test('the big board keeps the last result until the next game starts', () => {
  const show = games => { const x = Core.gameToShow(Core.playMatch(A, B, games)); return x && `${x.res} ${x.state}`; };
  const ahead = { ...g(B, A, '*'), state: 'next' };
  assert.equal(show([]), null);
  assert.equal(show([g(A, B, '1-0'), ahead]), '1-0 done');
  assert.equal(show([g(A, B, '1-0'), g(B, A, '*')]), '* live');
  assert.equal(show([ahead]), '* next');
  assert.equal(show([g(A, B, '1-0'), g(B, A, '0-1'), g(A, B, '1-0'), g(B, A, '*')]), '1-0 done');
});

test('a whole stage in one Lichess round: games are numbered per match, and the fifth decides', async () => {
  const [w, x, y, z] = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1 }));
  const game = (id, a, b, res, last = 'e2e4') => ({ id, w: a, b, res, last });
  const games = [game('a1', z, w, '½-½'), game('b1', x, y, '1-0'), game('a2', w, z, '½-½'), game('b2', y, x, '*'), game('a3', z, w, '½-½'), game('a4', w, z, '½-½'), game('a5', w, z, '*', '')];
  const b = Core.bracket([w, x, y, z], [{ label: 'Semifinals', state: 'live', games }, { label: 'Finals', state: 'next', games: [] }], true);
  assert.deepEqual(b.sf[0].games.map(g => [g.id, g.label, g.state]), [['a1', 'Game 1', 'done'], ['a2', 'Game 2', 'done'], ['a3', 'Game 3', 'done'], ['a4', 'Game 4', 'done'], ['a5', 'Deciding game', 'next']]);
  assert.deepEqual(b.sf[1].games.map(g => [g.label, g.state]), [['Game 1', 'done'], ['Game 2', 'live']]);
  assert.deepEqual([b.sf[0].winner, b.sf[0].live, b.sf[1].live], [null, false, true]);
  assert.equal(Core.gameToShow(b.sf[0]).id, 'a4');
  // A drawn decider goes to Black, here Z
  games[6] = game('a5', w, z, '½-½');
  const after = Core.bracket([w, x, y, z], [{ label: 'Semifinals', state: 'live', games }], true);
  assert.equal(after.sf[0].winner, 'b');
  assert.equal(after.final.a.name, 'Z');
});

test('a pause between knockout games is not taken for the end', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T14:40:00Z') });
  const answer = fake('sf');
  let more = false;
  // Lichess calls the whole stage finished as soon as every game listed so far has ended
  const feed = new LichessFeed(fakeFetch(path => {
    if (path.startsWith('/api/broadcast/round/KALL.pgn')) return answer('/api/broadcast/round/K0.pgn') + (more ? answer('/api/broadcast/round/K2.pgn') : '');
    const json = structuredClone(answer(path));
    if (path === '/api/broadcast/KOOPEN01') json.rounds = [{ id: 'KALL', name: 'Semifinals', finished: true, url: 'https://lichess.org/broadcast/x/y/KALL' }];
    return json;
  }));
  const first = await feed.refresh('open');
  assert.deepEqual([first.ko[0].games.length, first.ko[0].state], [2, 'done']);
  more = true;
  t.mock.timers.tick(7e3);
  const then = await feed.refresh('open');
  assert.deepEqual([then.ko[0].games.length, then.ko[0].state], [4, 'live']);
  const game = then.ko[0].games[3];
  assert.deepEqual([game.w.name, game.w.fed, game.w.clock, game.b.clock, game.last], [game.w.name, then.book.players[game.w.id].fed, 10100, 1200, 'f1b5']);
});

test('an old game without a result does not hide the one being played', () => {
  const [w, x, y, z] = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1 }));
  const b = Core.bracket([w, x, y, z], [{ label: 'Semifinals', state: 'live', games: [
    { id: 'a1', w, b: z, res: '*', last: 'e2e4' }, { id: 'a2', w: z, b: w, res: '*', last: 'd2d4' }] }], true);
  assert.deepEqual(b.sf[0].games.map(g => g.state), ['done', 'live']);
  assert.equal(Core.gameToShow(b.sf[0]).id, 'a2');
});

test('a pairing set up by mistake does not replace the real final', () => {
  const [w, x, y, z, stray] = ['W', 'X', 'Y', 'Z', 'Stray'].map((name, i) => ({ name, id: i + 1 }));
  const game = (id, a, b, res, last = 'e2e4') => ({ id, w: a, b, res, last });
  const semis = { label: 'Semifinals', state: 'done', games: [game('s0', w, stray, '*', ''), ...['a', 'b', 'c'].flatMap(k => [game(`1${k}`, w, z, '1-0'), game(`2${k}`, x, y, '1-0')])] };
  const bracket = games => Core.bracket([w, x, y, z], [semis, { label: 'Finals', state: 'live', games }], true);
  const b = bracket([game('f0', x, stray, '*', ''), game('f1', x, w, '*')]);
  assert.deepEqual(b.sf.map(m => [m.a.name, m.b.name]), [['W', 'Z'], ['X', 'Y']]);
  assert.deepEqual([b.final.a.name, b.final.b.name, b.final.games.map(g => g.id)], ['W', 'X', ['f1']]);
  // The first game of the final was entered under the semifinals before it moved to its own round
  semis.games.push(game('f1', x, w, '*'));
  const misplaced = bracket([]);
  assert.deepEqual(misplaced.sf.map(m => [m.a.name, m.b.name, m.winner]), [['W', 'Z', 'a'], ['X', 'Y', 'a']]);
  assert.deepEqual([misplaced.final.a.name, misplaced.final.b.name, misplaced.final.started, misplaced.final.games.map(g => g.label)], ['W', 'X', true, ['Game 1']]);
  assert.deepEqual(bracket([game('f2', x, w, '*', '')]).final.games.map(g => g.id), ['f1']);
  assert.deepEqual(bracket([game('f2', x, w, '*')]).final.games.map(g => g.id), ['f2']);
  semis.games.pop();
  const early = bracket([game('f0', x, stray, '*', '')]);
  assert.deepEqual([early.final.a.name, early.final.b.name, early.final.started], ['W', 'X', false]);
});

test('games listed out of order are named in the order they are played', () => {
  const [w, x, y, z] = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1 }));
  const game = (id, a, b, res, last = 'e2e4') => ({ id, w: a, b, res, last });
  const semis = { label: 'Semifinals', state: 'done', games: ['a', 'b', 'c'].flatMap(k => [game(`1${k}`, w, z, '1-0'), game(`2${k}`, x, y, '1-0')]) };
  const final = games => Core.bracket([w, x, y, z], [semis, { label: 'Finals', state: 'live', games }], true).final.games.map(g => [g.id, g.label, g.state]);
  assert.deepEqual(final([game('f1', w, x, '1-0'), game('f2', x, w, '*', ''), game('f3', w, x, '*', ''), game('f4', x, w, '0-1')]),
    [['f1', 'Game 1', 'done'], ['f4', 'Game 2', 'done'], ['f2', 'Game 3', 'next'], ['f3', 'Game 4', 'next']]);
});

test('games that are no longer needed are not listed', () => {
  const [w, x, y, z] = ['W', 'X', 'Y', 'Z'].map((name, i) => ({ name, id: i + 1 }));
  const game = (id, a, b, res, last = 'e2e4') => ({ id, w: a, b, res, last });
  const games = [game('a1', w, z, '0-1'), game('a2', z, w, '½-½'), game('a3', w, z, '0-1'), game('a4', z, w, '*', ''), game('b1', x, y, '½-½'), game('b2', y, x, '*', '')];
  const b = Core.bracket([w, x, y, z], [{ label: 'Semifinals', state: 'live', games }], true);
  assert.deepEqual([b.sf[0].winner, b.sf[0].pa, b.sf[0].pb, b.sf[0].games.map(g => g.id)], ['b', 0.5, 2.5, ['a1', 'a2', 'a3']]);
  assert.deepEqual(b.sf[1].games.map(g => g.id), ['b1', 'b2']);
});

test('knockout phases follow the games', async () => {
  const sf = (await build('sf')).m;
  assert.equal(Core.phase(sf), 'sf');
  assert.equal(sf.bracket.projected, false);
  assert.equal(sf.bracket.sf.length, 2);
  assert.equal(sf.bracket.sf[0].live, true);
  assert.deepEqual([sf.bracket.sf[0].pa, sf.bracket.sf[0].pb], [1.5, 0.5]);

  const f = (await build('f')).m;
  assert.equal(Core.phase(f), 'f');
  assert.deepEqual(f.bracket.sf.map(x => x.winner), ['a', 'a']);
  assert.match(Core.headline(f, 'x'), /for the title$/);

  const over = (await build('done')).m;
  assert.equal(Core.phase(over), 'done');
  assert.ok(Core.samePlayer(over.bracket.champion, over.table[0]));
  assert.match(Core.headline(over, 'World Blitz Championship 2026'), /wins the World Blitz Championship 2026$/);
});

test('finished rounds are not asked for twice, and requests go one at a time', async () => {
  const { feed, asked } = await build('gap');
  const n = asked.filter(p => p.includes('/R15a')).length;
  await feed.refresh('open');
  assert.equal(asked.filter(p => p.includes('/R15a')).length, n);
  assert.equal(n, 1);

  let open = 0, most = 0;
  const slow = new LichessFeed(async url => {
    most = Math.max(most, ++open);
    await new Promise(r => setTimeout(r, 1));
    open--;
    return { ok: true, status: 200, json: async () => fake('swiss')(url.replace('https://lichess.org', '')) };
  });
  await Promise.all([slow.refresh('open'), slow.get('/api/broadcast/TOPOPEN2')]);
  assert.equal(most, 1);
});

test('when the next round starts, the boards of the last one are not left half played', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T12:10:00Z') });
  let phase = 'swiss';
  const feed = new LichessFeed(async url => ({ ok: true, status: 200, json: async () => fake(phase)(url.replace('https://lichess.org', '')) }));
  const before = await feed.refresh('open');
  assert.ok(before.games['16'].some(g => g.res === '*'));
  phase = 'cut';
  t.mock.timers.tick(5 * 60e3);
  const after = await feed.refresh('open');
  assert.equal(after.games['16'], undefined);
  assert.equal(after.whole.length, 19);
  const games = await feed.round('open', after.rounds[15]);
  assert.ok(games.length === 20 && games.every(g => g.res !== '*'));
});

test('a result corrected after the round reaches the standings', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T11:50:00Z') });
  const answer = fake('gap');
  let fixed = false;
  const fetcher = async url => {
    const json = structuredClone(answer(url.replace('https://lichess.org', '')));
    if (fixed && url.endsWith('/R15a')) json.games[0].status = json.games[0].status === '1-0' ? '0-1' : '1-0';
    return { ok: true, status: 200, json: async () => json };
  };
  const feed = new LichessFeed(fetcher);
  const first = structuredClone(await feed.refresh('open'));
  fixed = true;
  t.mock.timers.tick(4 * 60e3);
  assert.notDeepEqual((await feed.refresh('open')).book.results['15'][0], first.book.results['15'][0]);
  // A visitor who starts from the saved copy gets the correction too
  const later = await new LichessFeed(fetcher, { open: first }).refresh('open');
  assert.notDeepEqual(later.book.results['15'][0], first.book.results['15'][0]);
});

test('a 429 keeps the page away from Lichess for a minute', async () => {
  let calls = 0;
  const feed = new LichessFeed(async () => { calls++; return { ok: false, status: 429 }; });
  await assert.rejects(feed.refresh('open'), /429/);
  await assert.rejects(feed.refresh('open'), /pause/);
  assert.equal(calls, 1);
});
