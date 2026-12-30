const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');
const EVENT = require('../event.js');
const { LichessFeed } = require('../feed.js');
const { fake } = require('./fake-lichess.js');

const build = async phase => {
  const answer = fake(phase);
  const asked = [];
  const feed = new LichessFeed(async url => {
    const path = url.replace('https://lichess.org', '');
    asked.push(path);
    const json = answer(path);
    return { ok: !!json, status: json ? 200 : 404, json: async () => json };
  });
  const raw = await feed.refresh('open');
  const swissDone = raw.rounds.filter(r => r.state === 'done').length >= 19;
  const m = { ...raw, total: 19, bracket: Core.bracket(raw.table, raw.ko, swissDone) };
  return { m, feed, asked };
};

test('points and names read like a scoreboard', () => {
  assert.equal(Core.points(10.5), '10½');
  assert.equal(Core.points(0.5), '½');
  assert.equal(Core.points(0), '0');
  assert.equal(Core.points(null), '');
  assert.equal(Core.fullName('Carlsen, Magnus'), 'Magnus Carlsen');
  assert.equal(Core.fullName('Praggnanandhaa R'), 'Praggnanandhaa R');
  assert.equal(Core.shortName('Carlsen, Magnus'), 'Carlsen');
  assert.equal(Core.shortName('Praggnanandhaa R'), 'Praggnanandhaa');
  assert.equal(Core.shortName('Nihal Sarin'), 'Nihal Sarin');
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
const g = (w, b, res) => ({ w, b, res, state: res === '*' ? 'live' : 'done' });

test('a match is won with 2½ of 4 points', () => {
  const m = Core.playMatch(A, B, [g(A, B, '1-0'), g(B, A, '½-½'), g(A, B, '1-0')]);
  assert.deepEqual([m.pa, m.pb, m.winner], [2.5, 0.5, 'a']);
  assert.equal(Core.playMatch(A, B, [g(A, B, '1-0'), g(B, A, '0-1')]).winner, null);
});

test('at 2 : 2 one game decides, and a draw is enough for Black', () => {
  const level = [g(A, B, '1-0'), g(B, A, '1-0'), g(A, B, '½-½'), g(B, A, '½-½')];
  assert.equal(Core.playMatch(A, B, level).winner, null);
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '*')]).live, true);
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '½-½')]).winner, 'b');
  assert.equal(Core.playMatch(A, B, [...level, g(B, A, '½-½')]).winner, 'a');
  assert.equal(Core.playMatch(A, B, [...level, g(A, B, '1-0')]).winner, 'a');
  assert.deepEqual([Core.playMatch(A, B, [...level, g(A, B, '1-0')]).pa], [2]);
});

test('swiss phase: live round, projected bracket, half the boards from each group', async () => {
  const { m, feed } = await build('swiss');
  assert.equal(Core.phase(m), 'swiss');
  assert.equal(Core.currentRound(m.rounds).key, '16');
  assert.equal(m.games['16'].length, 10);
  assert.equal(m.bracket.projected, true);
  assert.deepEqual(m.bracket.sf.map(x => [x.seedA, x.seedB]), [[1, 4], [2, 3]]);
  const all = await feed.round('open', m.rounds[15]);
  assert.equal(all.length, 20);
  assert.equal(all[10].board, 11);
  assert.match(Core.headline(m, 'World Blitz Championship 2026'), /four rounds to go$/);
  const path = await feed.player('open', m.table[0], m.rounds);
  assert.equal(path.length, 16);
  assert.equal(path.filter(x => x.res != null).reduce((s, x) => s + x.res, 0), m.table[0].pts);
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

test('a 429 keeps the page away from Lichess for a minute', async () => {
  let calls = 0;
  const feed = new LichessFeed(async () => { calls++; return { ok: false, status: 429 }; });
  await assert.rejects(feed.refresh('open'), /429/);
  await assert.rejects(feed.refresh('open'), /pause/);
  assert.equal(calls, 1);
});
