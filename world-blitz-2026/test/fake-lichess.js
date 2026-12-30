/* A stand-in for the Lichess broadcast API, with players who cannot be mistaken for the real field.
   fake('swiss') answers the same paths as lichess.org for an event that is in that phase. */
const Core = require('../core.js');

const NAMES = `Capablanca, Jose Raul|CUB;Alekhine, Alexander|FRA;Lasker, Emanuel|GER;Morphy, Paul|USA;Steinitz, Wilhelm|AUT;Botvinnik, Mikhail|URS;Smyslov, Vasily|URS;Tal, Mikhail|LAT;Petrosian, Tigran|ARM;Keres, Paul|EST;Rubinstein, Akiba|POL;Nimzowitsch, Aron|DEN;Menchik, Vera|ENG;Reti, Richard|TCH;Euwe, Max|NED;Bronstein, David|UKR;Reshevsky, Samuel|USA;Fine, Reuben|USA;Najdorf, Miguel|ARG;Tarrasch, Siegbert|GER;Pillsbury, Harry Nelson|USA;Chigorin, Mikhail|RUS;Anderssen, Adolf|GER;Staunton, Howard|ENG;Marshall, Frank James|USA;Spielmann, Rudolf|AUT;Tartakower, Savielly|POL;Bogoljubov, Efim|GER;Flohr, Salo|TCH;Szabo, Laszlo|HUN;Gligoric, Svetozar|YUG;Larsen, Bent|DEN;Geller, Efim|UKR;Stein, Leonid|UKR;Polugaevsky, Lev|RUS;Gurgenidze Bukhuti|GEO;Pachman, Ludek|TCH;Stahlberg, Gideon|SWE;Eliskases, Erich|AUT;Vidmar, Milan|SLO`
  .split(';').map((s, i) => { const [name, fed] = s.split('|'); return { name, fed, title: 'GM', rating: 2800 - i * 9, fideId: 9000001 + i }; });

const FENS = [
  ['r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 9', 'e8g8'],
  ['2r3k1/5ppp/p3p3/1p1b4/3P4/P4N2/1P3PPP/2R3K1 b - - 3 24', 'd2f3'],
  ['8/5pk1/6p1/7p/3R3P/6P1/r4PK1/8 w - - 2 41', 'a3a2'],
  ['r2q1rk1/1b2bppp/ppnppn2/8/2PNP3/1PN1B3/P3BPPP/R2Q1RK1 b - - 1 11', 'c1e3'],
];
const T0 = Date.parse('2026-12-30T11:00:00Z');
const seededResult = (a, b, r) => ['1-0', '½-½', '0-1', '1-0', '½-½'][(a * 7 + b * 3 + r * 5) % 5];

function fake(phase, now = Date.now()) {
  const rounds = 19, live = phase === 'swiss' ? 16 : 0;
  const done = { before: 0, swiss: 15, gap: 15, cut: 19, sf: 19, f: 19, done: 19 }[phase];
  const score = new Map(NAMES.map(p => [p.fideId, 0]));
  const all = {};
  for (let n = 1; n <= rounds; n++) {
    const paired = n <= done || n === live || (phase === 'gap' && n === done + 1);
    if (!paired) { all[n] = []; continue; }
    const order = NAMES.slice().sort((a, b) => score.get(b.fideId) - score.get(a.fideId) || b.rating - a.rating);
    all[n] = [];
    for (let i = 0; i < order.length; i += 2) {
      const [w, b] = n % 2 ? [order[i], order[i + 1]] : [order[i + 1], order[i]];
      const over = n <= done || (n === live && i % 6 === 4);
      const status = over ? seededResult(NAMES.indexOf(w), NAMES.indexOf(b), n) : '*';
      const [fen, lastMove] = n > done && n !== live ? [undefined, undefined] : FENS[(i / 2 + n) % FENS.length];
      all[n].push({ id: `g${n}x${i / 2 + 1}`, name: `${w.name} - ${b.name}`, fen, lastMove, status, thinkTime: status === '*' ? 3 : undefined,
        players: [{ ...w, clock: 4200 + i * 310 }, { ...b, clock: 900 + i * 420 }] });
      if (over) {
        const s = { '1-0': 1, '0-1': 0, '½-½': 0.5 }[status];
        score.set(w.fideId, score.get(w.fideId) + s); score.set(b.fideId, score.get(b.fideId) + 1 - s);
      }
    }
  }
  // The knockout is seeded from the final standings
  const book = { players: {}, results: {} };
  for (let n = 1; n <= rounds; n++) Core.record(book, String(n), Core.readGames({ games: all[n] }));
  const [s1, s2, s3, s4] = Core.standings(book).map(r => NAMES.find(p => p.fideId === r.id));

  const url = 'https://lichess.org/broadcast/fake';
  const info = (n, part) => ({
    id: `R${n}${part}`, name: `Round ${n}`, slug: `round-${n}`, url: `${url}/round-${n}/R${n}${part}`,
    startsAt: n < 14 ? T0 - 24 * 36e5 + (n - 1) * 18e5 : T0 + (n - 14) * 18e5,
    ...(n <= done ? { finished: true, finishedAt: T0 } : n === live ? { ongoing: true } : {}),
  });
  const g = (id, w, b, status, i = 0) => ({ id, name: `${w.name} - ${b.name}`, players: [{ ...w, clock: 7300 }, { ...b, clock: 1250 }], status, fen: FENS[i][0], lastMove: FENS[i][1], thinkTime: 2 });
  const koPlan = {
    sf: [['Semifinals | Game 1', 'done', [g('k1', s1, s4, '1-0'), g('k2', s3, s2, '½-½', 1)]], ['Semifinals | Game 2', 'done', [g('k3', s4, s1, '½-½'), g('k4', s2, s3, '0-1', 1)]], ['Semifinals | Game 3', 'live', [g('k5', s1, s4, '*', 1), g('k6', s3, s2, '*', 3)]]],
    f: [['Semifinals | Game 1', 'done', [g('k1', s1, s4, '1-0'), g('k2', s3, s2, '½-½', 1)]], ['Semifinals | Game 2', 'done', [g('k3', s4, s1, '0-1'), g('k4', s2, s3, '½-½', 1)]], ['Semifinals | Game 3', 'done', [g('k5', s1, s4, '½-½', 1), g('k6', s3, s2, '½-½', 3)]], ['Semifinals | Game 4', 'done', [g('k7', s2, s3, '½-½', 3)]], ['Semifinals | Tiebreak', 'done', [g('k8', s3, s2, '½-½', 2)]], ['Final | Game 1', 'done', [g('f1', s1, s2, '1-0')]], ['Final | Game 2', 'live', [g('f2', s2, s1, '*', 2)]]],
  };
  koPlan.done = koPlan.f.slice(0, 5).concat([['Final | Game 1', 'done', [g('f1', s1, s2, '1-0')]], ['Final | Game 2', 'done', [g('f2', s2, s1, '½-½', 2)]], ['Final | Game 3', 'done', [g('f3', s1, s2, '1-0', 1)]]]);
  const ko = koPlan[phase] || [];
  const koInfo = i => ({ id: `K${i}`, name: ko[i][0], slug: 'k', url: `${url}/k/K${i}`, startsAt: T0 + 126e5, ...(ko[i][1] === 'done' ? { finished: true } : { ongoing: true }) });

  const tours = [['TOPOPEN1', 'Stage 1 | Open | Boards 1-10'], ['TOPOPEN2', 'Stage 1 | Open | Boards 11-20'], ...(ko.length ? [['KOOPEN01', 'Stage 2 | Open | Knockout']] : [])];
  const group = { id: 'grp', slug: 'grp', name: 'FIDE World Rapid & Blitz Championships 2026 | Blitz', tours: tours.map(([id, name]) => ({ id, name, active: true, live: true })) };

  return path => {
    let m;
    if ((m = /^\/api\/broadcast\/round\/K(\d+)\.pgn/.exec(path))) return pgn(ko[m[1]][2], koInfo(+m[1]).url);
    path = path.replace(/-\/-\/(vHMreyUz|MD0ZWV4s)$/, '-/-/R1a');
    if ((m = /^\/api\/broadcast\/(\w{8})$/.exec(path))) {
      const list = m[1] === 'KOOPEN01' ? ko.map((_, i) => koInfo(i)) : Array.from({ length: rounds }, (_, i) => info(i + 1, m[1] === 'TOPOPEN2' ? 'b' : 'a'));
      return { tour: { id: m[1], name: 'x', slug: 'x', url }, group, rounds: list };
    }
    if ((m = /^\/api\/broadcast\/-\/-\/R(\d+)([ab])$/.exec(path)))
      return { round: info(+m[1], m[2]), tour: { id: 'TOPOPEN1', name: 'x' }, group, games: m[2] === 'a' ? all[m[1]].slice(0, 10) : all[m[1]].slice(10) };
    if ((m = /^\/api\/broadcast\/-\/-\/K(\d+)$/.exec(path))) return { round: koInfo(+m[1]), games: ko[m[1]][2] };
    return null;
  };
}

// The games of a knockout round as Lichess writes them down
const pgn = (games, url) => games.map(g => {
  const [w, b] = g.players, tag = (k, v) => `[${k} "${v}"]\n`, side = (n, p) => tag(n, p.name) + tag(`${n}Elo`, p.rating) + tag(`${n}Title`, p.title) + tag(`${n}FideId`, p.fideId);
  const res = g.status.replace('½-½', '1/2-1/2');
  return `${tag('Event', 'Fake')}${side('White', w)}${side('Black', b)}${tag('Result', res)}${tag('GameURL', `${url}/${g.id}`)}\n1. e4 { [%clk 0:02:58] } 1... e5 { [%clk 0:02:55] } 2. Nf3 { [%clk 0:01:50] } 2... Nc6 { [%clk 0:00:12] } 3. Bb5 { [%clk 0:01:41] } ${res}\n\n\n`;
}).join('');

// Stands in for fetch: answer is what fake() returned, or any function from a path to data
const fakeFetch = answer => async url => {
  const data = answer(url.replace('https://lichess.org', ''));
  return { ok: data != null, status: data != null ? 200 : 404, json: async () => data, text: async () => data };
};

module.exports = { fake, fakeFetch, NAMES };
