/* Facts about the event that never come from the live feed: timetable, rules, prizes, links.
   Sources: FIDE regulations 2026 (Open and Women), linked below. All clock times are Istanbul time (UTC+3). */
const EVENT = {
  name: 'World Blitz Championship 2026',
  place: 'Istanbul',
  dates: '29 to 30 December',
  zone: 'Europe/Istanbul',
  venue: 'WOW Istanbul Hotel & Convention Center',

  // Round 1 of the Open (boards 1 to 30) and of the Women on Lichess. Either one leads to the group that
  // lists every other broadcast of the event, including the knockout, which is created late.
  lichess: { seeds: ['vHMreyUz', 'MD0ZWV4s'] },

  sections: {
    open: {
      label: 'Open',
      title: 'World Blitz Championship 2026',
      rounds: 19,
      // [first round of the day, number of rounds, local start]; rounds are 30 minutes apart
      days: [[1, 13, '2026-12-29T14:00:00+03:00'], [14, 6, '2026-12-30T14:00:00+03:00']],
      semis: '2026-12-30T17:30:00+03:00',
      final: '2026-12-30T19:15:00+03:00',
      fund: 350000,
      prizes: [70000, 50000, 28000, 28000, 24000, 21000, 18000, 15000, 12000, 10000],
      rules: 'https://handbook.fide.com/files/handbook/wrbc_regulations_2026_open.pdf',
    },
    women: {
      label: 'Women',
      title: 'Women’s World Blitz Championship 2026',
      rounds: 15,
      days: [[1, 10, '2026-12-29T14:00:00+03:00'], [11, 5, '2026-12-30T14:00:00+03:00']],
      semis: '2026-12-30T17:15:00+03:00',
      final: '2026-12-30T19:00:00+03:00',
      fund: 175000,
      prizes: [40000, 25000, 15000, 15000, 12000, 9500, 7500, 5500, 4250, 4250],
      rules: 'https://handbook.fide.com/files/handbook/wrbc_regulations_2026_women.pdf',
    },
  },

  tiebreaks: [
    ['Buchholz Cut 1', 'sum of your opponents’ points, leaving out the lowest'],
    ['Buchholz', 'sum of all your opponents’ points'],
    ['Average opponent rating Cut 1', 'their blitz ratings, leaving out the lowest'],
    ['Direct encounter', 'the result between the tied players'],
    ['Drawing of lots', ''],
  ],
};

if (typeof module !== 'undefined') module.exports = EVENT;
