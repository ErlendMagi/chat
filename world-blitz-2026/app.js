/* Draws the page and keeps it fresh. Data shapes are described in feed.js. */
{
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const link = u => (/^https:\/\/lichess\.org\//.test(u || '') ? esc(u) : '');
  const { points, fullName, shortName } = Core;

  // Small choices are remembered in this browser only
  const keep = {
    get: k => { try { return localStorage.getItem(`wb26.${k}`); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(`wb26.${k}`, v); } catch { /* private window */ } },
  };

  const S = {
    sec: keep.get('sec') === 'women' ? 'women' : 'open',
    pick: null,               // a round the viewer chose; null follows the play
    q: keep.get('find') || '',
    allBoards: false, allRows: false, player: null,
    feed: null, trouble: false, loading: false,
  };
  const model = {};           // section -> data plus bracket and phase
  const full = {};            // "open-16" -> every board of that round
  const lines = {};           // game id -> { text, list of positions, c: clocks, res, movedAt }
  const slow = {}, fast = {}; // hosted copy only: the latest full and fast record per section

  const sec = () => EVENT.sections[S.sec];

  /* ---------- small helpers ---------- */

  const zone = { hour: 'numeric', minute: '2-digit' };
  const clockTime = (ms, tz) => new Intl.DateTimeFormat(undefined, { ...zone, timeZone: tz }).format(ms);
  const local = ms => clockTime(ms);
  const there = ms => clockTime(ms, EVENT.zone);
  const sameZone = () => local(Date.parse(sec().final)) === there(Date.parse(sec().final));

  function until(ms) {
    const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h} h ${m} min` : `${m}:${String(s % 60).padStart(2, '0')}`;
  }
  const ago = ms => {
    const m = Math.round((Date.now() - ms) / 60e3);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
  };

  // A redraw must not drop keyboard focus, so the same control gets it back
  function keepFocus(el, draw) {
    const controls = () => [...el.querySelectorAll('a, button')];
    const i = controls().indexOf(document.activeElement);
    draw();
    if (i >= 0 && !el.contains(document.activeElement) && controls()[i]) controls()[i].focus({ preventScroll: true });
  }

  function put(el, html) { if (el._html !== html) keepFocus(el, () => { el._html = html; el.innerHTML = html; }); }

  // Updates only the items that changed, so a refresh never disturbs scrolling, focus or the other boards
  const putList = (el, items) => keepFocus(el, () => {
    const old = new Map([...el.children].map(n => [n.dataset.k, n]));
    let prev = null;
    for (const [k, html] of items) {
      let n = old.get(k);
      if (!n || n._html !== html) {
        const t = document.createElement('template');
        t.innerHTML = html;
        const fresh = t.content.firstElementChild;
        fresh.dataset.k = k; fresh._html = html;
        if (n) n.replaceWith(fresh);
        n = fresh;
      }
      old.delete(k);
      const at = prev ? prev.nextSibling : el.firstChild;
      if (n !== at) el.insertBefore(n, at);
      prev = n;
    }
    old.forEach(n => n.remove());
  });

  /* ---------- data in ---------- */

  function take(section, raw) {
    if (!raw || (model[section] && raw.at < model[section].at)) return;
    const total = EVENT.sections[section].rounds;
    const swissDone = raw.rounds.filter(r => r.state === 'done').length >= total;
    const table = Core.standings(raw.book);
    const m = { ...raw, total, table, bracket: Core.bracket(table, raw.ko || [], swissDone) };
    m.phase = Core.phase(m);
    model[section] = m;
    if (section === S.sec) render();
  }

  // Remembers a game's moves. Returns its newest position in the form the boards use.
  function learn(id, m, c, res, since, at) {
    const old = lines[id];
    const line = lines[id] = { ...Moves.line(m, old), c, res };
    const n = line.list.length - 1;
    line.movedAt = since != null && since >= 0 ? at - since * 1000 : old && old.list.length === line.list.length ? old.movedAt : null;
    const pos = line.list[n], clock = k => { const t = Moves.clockAt(c, k); return t == null ? null : t * 100; };
    return { fen: Moves.fen(pos, n), last: Moves.uci(pos), white: clock(n % 2 ? n : n - 1), black: clock(n % 2 ? n - 1 : n) };
  }

  // Lays the fast record over the full one and shows the result
  function combine(section) {
    const raw = slow[section], now = fast[section];
    if (!raw) return;
    const boards = {};
    if (now) for (const [, id, , , res, since, c, m] of now.games) boards[id] = learn(id, m, c, res, since, now.at);
    take(section, Core.overlay(raw, now, id => boards[id]));
  }

  const M = () => model[S.sec];
  const paired = r => (M().games[r.key] || []).length > 0;
  const followed = () => Core.currentRound(M().rounds, paired);

  // Knockout games appear in the round picker as two extra steps
  const koGames = stage => {
    const b = M().bracket;
    return (stage === 'sf' ? b.sf : [b.final]).flatMap(x => x.games.map((g, nth) => ({ ...g, nth }))).sort((x, y) => x.nth - y.nth);
  };

  // What the matchups show when nobody has picked a round
  const autoKey = () => ({ sf: 'sf', f: 'f', done: 'f' })[M().phase] || (followed() || {}).key;

  function shown() {
    const m = M(), key = S.pick || autoKey();
    if (key === 'sf' || key === 'f') return { key, label: key === 'sf' ? 'Semifinals' : 'Final', ko: true, games: koGames(key) };
    const r = m.rounds.find(x => x.key === key);
    return r ? { ...r, games: m.games[key] || full[`${S.sec}-${key}`] || [] } : null;
  }

  /* ---------- clocks ---------- */

  const toMove = g => (g.res === '*' ? (g.fen.split(' ')[1] === 'b' ? 'b' : 'w') : '');
  const mmss = c => { const s = Math.max(0, Math.floor(c / 100)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // How old the shown data is, and whether that is recent enough to call it live and let the clocks run
  const lag = () => Date.now() - M().at;
  const running = () => !!S.feed && lag() < (S.feed.kind === 'live' ? 60e3 : 45e3);

  function clock(g, side, state) {
    if (g.res !== '*') return { text: points(Core.SCORE[g.res][side === 'w' ? 0 : 1]), cls: 'res' };
    const p = g[side];
    if (p.clock == null || state === 'next') return { text: '', cls: '' };
    const on = toMove(g) === side && g.last;
    const spent = on && g.think > 0 ? g.think * 100 : 0;
    const left = Math.max(0, p.clock - spent);
    const ticks = on && running() && state === 'live' && g.think !== -1;
    return {
      text: mmss(left), cls: `${on ? 'run' : ''}${left < 1500 ? ' low' : ''}`,
      data: ticks ? ` data-left="${left}" data-at="${M().at}"` : '',
    };
  }

  function tick() {
    for (const el of document.querySelectorAll('[data-left]')) {
      const left = el.dataset.left - (Date.now() - el.dataset.at) / 10;
      const t = mmss(left);
      if (el.textContent !== t) el.textContent = t;
      el.classList.toggle('low', left < 1500);
    }
    for (const el of document.querySelectorAll('[data-to]')) el.textContent = until(+el.dataset.to);
    for (const el of document.querySelectorAll('[data-ago]')) el.textContent = ago(+el.dataset.ago);
  }

  /* ---------- top band ---------- */

  // "NOR 2867" and, in the Swiss, the points a player brings into the round
  function about(p, before) {
    const score = before ? `${points(before[Core.keyOf(p)] || 0)} pts` : '';
    return [p.fed, p.rating || '', score].filter(Boolean).map(esc).join(' &nbsp;');
  }

  function bigBoard(g, state, caption, before) {
    const strip = side => {
      const p = g[side], c = clock(g, side, state);
      return `<div class="pl"><div class="nm">${esc(fullName(p))}<small>${about(p, before)}</small></div>${c.text ? `<div class="clk ${c.cls}"${c.data || ''}>${c.text}</div>` : ''}</div>`;
    };
    const board = Board.svg(g.fen, g.last, esc(`${fullName(g.w)} against ${fullName(g.b)}`));
    return `<figure class="fb">${strip('b')}<button type="button" class="bdb" data-g="${esc(g.id)}">${board}</button>${strip('w')}<figcaption class="cap">${esc(caption)}<button type="button" class="open" data-g="${esc(g.id)}">Open game</button></figcaption></figure>`;
  }

  function race() {
    const m = M(), r = followed();
    const games = r ? m.games[r.key] || [] : [];
    const items = [];
    m.table.slice(0, 9).forEach((p, i) => {
      const g = games.find(x => Core.samePlayer(x.w, p) || Core.samePlayer(x.b, p));
      let now = '';
      const row = inner => (g ? `<li><button type="button" data-g="${esc(g.id)}">${inner}</button></li>` : `<li><div>${inner}</div></li>`);
      if (g) {
        const white = Core.samePlayer(g.w, p), opp = white ? g.b : g.w, s = Core.SCORE[g.res];
        const how = s ? { 1: 'beat', 0.5: 'drew', 0: 'lost to' }[s[white ? 0 : 1]] : r.state === 'live' ? 'playing' : 'next';
        now = `${how} ${shortName(opp)}`;
      }
      items.push(row(`<span class="rk">${p.rank}</span><span class="nm">${esc(fullName(p))}</span><span class="now">${esc(now)}</span><span class="pt">${points(p.pts)}</span>`));
      if (i === 3) items.push('<li class="line">Top four go to the knockout</li>');
    });
    return items.length ? `<div class="race"><h2>Race for the top four</h2><ol>${items.join('')}</ol></div>` : '';
  }

  function scoreboard(x) {
    const side = (p, pts, out) => `<div class="tot${out ? ' out' : ''}"><span>${p ? esc(fullName(p)) : 'To be decided'}</span><b>${points(pts)}</b></div>`;
    const cells = x.cells.map((c, i) => `<div class="${c.live ? 'live' : ''}">${c.sudden ? 'Decider' : `Game ${i + 1}`}<b>${c.a == null ? (c.live ? 'live' : '') : `${points(c.a)} : ${points(c.b)}`}</b></div>`);
    return `<div class="sb">${side(x.a, x.pa, x.winner === 'b')}${side(x.b, x.pb, x.winner === 'a')}<div class="g">${cells.join('')}</div></div>`;
  }

  function drawTop() {
    const m = M();
    put($('headline'), esc(Core.headline(m, sec().title)));

    const slots = Core.timetable(sec());
    const upcoming = k => (k === 'sf' ? !m.bracket.sf.some(x => x.started) : k === 'f' ? !m.bracket.final.started : (m.rounds.find(r => r.key === k) || { state: 'next' }).state === 'next');
    const live = m.rounds.find(r => r.state === 'live');
    const koLive = m.bracket.sf.some(x => x.live) || m.bracket.final.live;
    // Old data cannot know what has started since, so then only the timetable counts
    const fresh = running() || (!!S.feed && S.feed.kind === 'relay' && lag() < 6 * 60e3);
    const next = slots.find(s => (fresh ? upcoming(s.key) : s.at > Date.now()));
    const on = m.bracket.final.live ? 'The final' : koLive ? 'The semifinals' : live ? `Round ${live.key} of ${m.total}` : '';
    const are = koLive && !m.bracket.final.live ? ['are', 'were'] : ['is', 'was'];
    const between = !on && fresh && (m.phase === 'sf' && m.bracket.sf.some(x => !x.winner) ? 'Semifinals, between two games' : m.phase === 'f' ? 'Final, between two games' : '');
    const now = m.phase === 'done' ? 'The championship is over' : between || on && `${on} ${are[fresh ? 0 : 1]} being played${fresh ? '' : ' at the last update'}`;
    const bits = [];
    if (now) bits.push(`<span><i class="dot${(live || koLive) && fresh ? '' : ' off'}"></i><b>${now}</b></span>`);
    if (next && m.phase !== 'done') bits.push(next.at > Date.now()
      ? `<span>${esc(next.label)} at ${esc(local(next.at))}, in <span data-to="${next.at}">${until(next.at)}</span></span>`
      : `<span>${esc(next.label)} about to start</span>`);
    bits.push(m.phase === 'done' ? '<span>Results from Lichess</span>' : !running() ? `<span>Updated <span data-ago="${m.at}">${ago(m.at)}</span></span>` : `<span>${S.feed.kind === 'live' ? 'Live from Lichess' : 'Live, a few seconds behind'}</span>`);
    put($('status'), bits.join(''));

    // What fills the band: a top board and the race, both semifinals, or the final with its score
    let html = '', two = false;
    if (m.phase === 'sf') {
      two = true;
      html = m.bracket.sf.map((x, i) => {
        const g = Core.gameToShow(x);
        const cap = `Semifinal ${i + 1}, ${g ? g.label.toLowerCase() : ''}. Match score: ${shortName(x.a)} ${points(x.pa)}, ${shortName(x.b)} ${points(x.pb)}`;
        return g ? bigBoard(g, g.state, cap) : '';
      }).join('');
    } else if (m.phase === 'f' || m.phase === 'done') {
      const x = m.bracket.final, g = Core.gameToShow(x);
      html = bigBoard(g, g.state, `Final, ${g.label.toLowerCase()}`) + scoreboard(x);
    } else {
      // The leaders' game, or the next one near the top that is still going
      const r = followed(), before = r ? Core.pointsBefore(m.book, r.key) : {};
      const games = r ? Core.byStake(m.games[r.key] || [], before) : [];
      const g = (r && r.state === 'live' && games.slice(0, 8).find(x => x.res === '*')) || games[0];
      html = (g ? bigBoard(g, r.state, `Round ${r.key}`, before) : '') + race();
    }
    $('stage').classList.toggle('two', two);
    put($('stage'), html);
  }

  /* ---------- matchups ---------- */

  function drawRounds() {
    const m = M(), cur = shown();
    const chips = Core.timetable(sec()).map(s => {
      const r = m.rounds.find(x => x.key === s.key);
      let state = r ? r.state : 'next';
      if (s.key === 'sf' && m.bracket.sf.some(x => x.started)) state = m.bracket.sf.some(x => x.live) ? 'live' : 'done';
      if (s.key === 'f' && m.bracket.final.started) state = m.bracket.final.live ? 'live' : 'done';
      const text = s.key === 'sf' ? 'Semis' : s.key === 'f' ? 'Final' : s.key;
      return [s.key, `<button type="button" data-r="${s.key}" class="${state}" aria-pressed="${!!cur && cur.key === s.key}" aria-label="${s.label}">${text}</button>`];
    });
    putList($('rounds'), chips);
    // Keep the chosen round in view, without moving the page
    const key = `${S.sec}-${cur && cur.key}`, box = $('rounds');
    const on = box.querySelector('[aria-pressed=true]');
    if (on && drawRounds.last !== key) { box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2; drawRounds.last = key; }
  }

  const matches = (g, q) => !q || [g.w, g.b].some(p => `${p.name} ${fullName(p)}`.toLowerCase().includes(q));

  function card(g, state, before, tag) {
    const side = s => {
      const c = clock(g, s, state);
      const lost = g.res !== '*' && Core.SCORE[g.res][s === 'w' ? 0 : 1] === 0;
      return `<span class="side"><span class="nm${lost ? ' lost' : ''}${fullName(g[s]).length > 17 ? ' long' : ''}">${esc(fullName(g[s]))}<small>${about(g[s], before)}</small></span><span class="sc ${c.cls}"${c.data || ''}>${c.text}</span></span>`;
    };
    return `<button type="button" class="card" data-g="${esc(g.id)}">${Board.svg(g.fen, g.last, esc(`${shortName(g.w)} against ${shortName(g.b)}`))}<span class="two">${side('b')}${side('w')}${tag ? `<span class="bn"><span>${esc(tag)}</span>${g.res === '*' && state === 'live' ? '<b>Live</b>' : ''}</span>` : ''}</span></button>`;
  }

  function row(g, state, before) {
    const s = Core.SCORE[g.res];
    const res = s ? `${points(s[0])} : ${points(s[1])}` : state === 'live' ? 'live' : 'v';
    const who = (p, i) => `<span class="${i ? 'b' : 'w'}"><b class="${s && s[i] === 0 ? 'lost' : ''}">${esc(fullName(p))}</b><small>${about(p, before)}</small></span>`;
    return `<button type="button" class="row" data-g="${esc(g.id)}">${who(g.w, 0)}<span class="r${!s && state === 'live' ? ' live' : ''}">${res}</span>${who(g.b, 1)}</button>`;
  }

  function drawMatchups() {
    const m = M(), r = shown();
    if (!r) { put($('mh'), 'Matchups'); return; }
    const q = S.q.trim().toLowerCase();
    const slot = Core.timetable(sec()).find(s => s.key === r.key);
    const at = r.at || (slot && slot.at);
    put($('mh'), r.ko ? `${r.label}, game by game` : `${esc(r.label)} matchups`);

    const before = r.ko ? null : Core.pointsBefore(m.book, r.key);
    const games = (r.ko ? r.games : Core.byStake(r.games, before)).filter(g => matches(g, q));
    const left = r.games.filter(g => g.res === '*').length;
    let sub = '';
    if (r.ko) sub = games.length ? '' : `Starts at ${local(at)}`;
    else if (r.state === 'live') sub = `${left} of ${r.games.length} boards still playing`;
    else if (r.state === 'next') sub = `Starts at ${local(at)}${sameZone() ? '' : ` (${there(at)} in Istanbul)`}`;
    else sub = `Played at ${local(at)}`;
    put($('msub'), esc(sub));

    const CARDS = 12;
    const withBoards = r.ko || r.state !== 'next' ? games.slice(0, CARDS) : [];
    const rest = games.slice(withBoards.length);
    putList($('cards'), withBoards.map(g => [g.id, card(g, r.ko ? g.state : r.state, before, r.ko ? g.label : '')]));
    const listed = S.allBoards || q ? rest : rest.slice(0, r.state === 'next' ? 24 : 0);
    putList($('rows'), listed.map(g => [g.id, row(g, r.state, before)]));

    if (!games.length) {
      const text = q ? `No board in ${r.label.toLowerCase()} matches “${S.q.trim()}”.`
        : r.ko ? 'The players are known once the Swiss rounds end.' : r.state === 'next' ? 'Pairings appear here a few minutes before the round.' : S.loading ? 'Loading the boards.' : 'The boards of this round are not available yet.';
      putList($('rows'), [['none', `<p class="none">${esc(text)}</p>`]]);
    }
    const more = rest.length > listed.length;
    $('more-boards').hidden = !more;
    if (more) put($('more-boards'), `Show all ${games.length} boards`);
  }

  /* ---------- bracket ---------- */

  function drawBracket() {
    const m = M(), b = m.bracket;
    const line = (x, side) => {
      const p = x[side], mine = side === 'a' ? 'pa' : 'pb';
      const seed = side === 'a' ? x.seedA : x.seedB;
      const cls = !p ? ' tbd' : x.winner ? (x.winner === side ? ' won' : ' lose') : '';
      const cells = x.cells.map(c => `<i class="${c.sudden ? 'sudden ' : ''}${c.live ? 'now' : c[side] === 1 || (c.sudden && x.winner === side) ? 'win' : ''}"${c.sudden ? ' title="Deciding game"' : ''}>${c[side] == null ? '' : points(c[side])}</i>`).join('');
      return `<div class="pr${cls}"><span class="sd">${seed && seed < 9 ? seed : ''}</span><span class="nm">${p ? esc(fullName(p)) : 'To be decided'}${p && p.fed ? ` <span class="fed">${esc(p.fed)}</span>` : ''}</span><span class="gs">${cells}</span><span class="tt">${x.started ? points(x[mine]) || '0' : ''}</span></div>`;
    };
    const match = (x, title, at) => {
      const g = x.started && Core.gameToShow(x);
      return `<div class="match"><h3>${title}<span class="${x.live ? 'live' : ''}">${x.live ? 'Live' : x.winner ? 'Finished' : x.started ? 'Between games' : esc(local(at))}</span></h3>${line(x, 'a')}${line(x, 'b')}${g ? `<button type="button" class="open" data-g="${esc(g.id)}">Open ${g.label.toLowerCase()}</button>` : ''}</div>`;
    };
    const at = { sf: Date.parse(sec().semis), f: Date.parse(sec().final) };
    put($('tree'), b.sf.length ? `<div class="semis">${b.sf.map((x, i) => match(x, `Semifinal ${i + 1}`, at.sf)).join('')}</div><div class="join"></div>${match(b.final, 'Final', at.f)}` : '<p class="none">The bracket appears once there are standings.</p>');
    const done = m.rounds.filter(r => r.state === 'done').length, live = m.rounds.find(r => r.state === 'live');
    put($('bsub'), b.projected && b.sf.length ? `If the Swiss ${live ? `ended now, with round ${live.key} still being played` : `had ended after round ${done}`}. First plays fourth, second plays third.` : 'First plays fourth, second plays third.');
    // Once the Swiss is over the bracket is the main story, so it moves above the round-by-round list
    const main = $('main'), first = ['cut', 'sf', 'f', 'done'].includes(m.phase) ? $('bracket') : $('matchups');
    if (main.firstElementChild !== first) main.insertBefore(first, main.firstElementChild);
  }

  /* ---------- standings ---------- */

  const gamesList = key => `<ol class="gl">${Core.playerGames(M().book, key).map(x => `<li><button type="button" data-of="${esc(key)}" data-round="${esc(x.round)}"><span class="rn">${esc(x.round)}</span><span class="ch ${x.color}" role="img" aria-label="${x.color === 'w' ? 'White' : 'Black'}"></span><span class="op">${esc(fullName(x.opp))}${x.absent ? ' <small>not played</small>' : ''}</span><b>${x.res == null ? '' : points(x.res)}</b></button></li>`).join('')}</ol>`;

  function drawTable() {
    const m = M(), q = S.q.trim().toLowerCase();
    const hits = m.table.filter(p => !q || `${p.name} ${fullName(p)} ${p.fed}`.toLowerCase().includes(q));
    const list = S.allRows || q ? hits : hits.slice(0, 20);
    const out = [];
    for (const p of list) {
      const key = p.key, open = S.player === key;
      const place = p.rank <= 4 ? ' q' : '';
      out.push([key, `<tr class="${place}${p.rank === 4 && !q ? ' cut' : ''}"><td class="n">${p.rank}</td><td><button type="button" data-p="${esc(key)}" aria-expanded="${open}"><span>${esc(fullName(p))}</span><small>${[p.title, p.fed, p.rating || ''].filter(Boolean).map(esc).join(' &nbsp;')}</small></button></td><td class="n p">${points(p.pts)}</td><td class="n">${points(p.bh1)}</td><td class="n">${points(p.bh)}</td><td class="n wide">${p.perf || ''}</td><td class="n wide">${p.won}, ${p.drawn}, ${p.lost}</td></tr>`]);
      if (open) out.push([`${key}-games`, `<tr class="games"><td colspan="7">${gamesList(key)}</td></tr>`]);
    }
    putList($('table'), out);
    $('none').hidden = hits.length > 0;
    if (!hits.length) $('none').textContent = q ? `No player matches “${S.q.trim()}”.` : 'Standings appear after the first round.';
    const more = !q && !S.allRows && hits.length > list.length;
    $('more-rows').hidden = !more;
    if (more) put($('more-rows'), `Show all ${hits.length} players`);
    const live = m.rounds.find(r => r.state === 'live'), done = m.rounds.filter(r => r.state === 'done').length;
    put($('ssub'), live ? `Including finished games of round ${live.key}. The top four reach the knockout. Select a player to see every result.` : done ? `After round ${done}. The top four reach the knockout. Select a player to see every result.` : '');
  }

  /* ---------- format ---------- */

  function drawFormat() {
    const s = sec(), m = M(), field = m ? m.table.length : 0;
    const [d1, d2] = s.days;
    put($('path'), [
      [s.rounds, 'Swiss rounds', `${field ? `${field} players. ` : ''}Everyone plays every round against someone on a similar score. Rounds 1 to ${d1[1]} on 29 December, ${d2[0]} to ${s.rounds} on 30 December.`],
      [4, 'players go through', 'The top four of the final Swiss standings.'],
      [2, 'semifinals', 'First against fourth, second against third. Four games each.'],
      [1, 'final', 'Four games for the title. The first to 2½ points wins.'],
    ].map(([n, t, d]) => `<li><b>${n}</b><strong>${t}</strong><span>${d}</span></li>`).join(''));

    put($('rules'), `<div><h3>Time control</h3><p>Each player has 3 minutes for the whole game and gains 2 seconds with every move. The same clock is used in the Swiss and the knockout.</p><p>A win is 1 point, a draw ½. The higher seed in a knockout match chooses the colour for games 1 and 3.</p></div>
<div><h3>If a knockout match is 2 : 2</h3><p>One last game decides. White starts with 4 minutes. Before it, each player names the shortest time they would accept with Black, up to 4 minutes.</p><p>The lower bid gets Black, and a draw is then enough to win the match. Equal bids are settled by lot. Both players still gain 2 seconds a move.</p></div>
<div><h3>Level on points in the Swiss</h3><ol>${EVENT.tiebreaks.map(([a, b]) => `<li>${a}${b ? `<br><span>${b}</span>` : ''}</li>`).join('')}</ol></div>`);

    const slots = Core.timetable(s), same = sameZone();
    put($('tzone'), same ? 'Your local time, the same as in Istanbul.' : 'Large figures are your local time.');
    const state = k => {
      if (!m) return 'next';
      if (k === 'sf') return m.bracket.sf.some(x => x.live) ? 'live' : m.bracket.sf.every(x => x.winner) && m.bracket.sf.length ? 'done' : 'next';
      if (k === 'f') return m.bracket.final.live ? 'live' : m.bracket.champion ? 'done' : 'next';
      return (m.rounds.find(r => r.key === k) || {}).state || 'next';
    };
    const day = (title, list) => `<div><h4>${title}</h4><ol>${list.map(x => `<li class="${state(x.key)}">${x.label}<b>${esc(local(x.at))}</b>${same ? '' : `<span>${esc(there(x.at))} Istanbul</span>`}</li>`).join('')}</ol></div>`;
    put($('times'), day('Tuesday 29 December', slots.slice(0, d1[1])) + day('Wednesday 30 December', slots.slice(d1[1])));

    const eur = n => `€${n.toLocaleString('en-GB')}`;
    put($('fund'), `Prizes: ${eur(s.fund)} in total`);
    const nth = i => `${i}${['th', 'st', 'nd', 'rd'][i % 10 < 4 && (i < 11 || i > 13) ? i % 10 : 0]}`;
    put($('prizes'), s.prizes.map((p, i) => (p ? `<li><b>${eur(p)}</b><span>${nth(i + 1)}</span></li>` : '')).join(''));
    $('regs').href = s.rules;
  }

  function drawSource() {
    const live = S.feed && S.feed.kind === 'live';
    put($('source'), `Games, results and standings: <a href="https://lichess.org/broadcast">Lichess broadcast</a>. ${live ? (S.trouble ? 'Lichess is not answering right now, so this is the last saved state.' : 'Read directly from Lichess every few seconds.') : S.feed && S.feed.kind === 'saved' ? 'This is a saved copy. Sign in to Claude to see it live.' : 'This copy is updated from Lichess while the event runs.'}`);
  }

  function render() {
    for (const k of ['open', 'women']) $(`sec-${k}`).setAttribute('aria-pressed', String(S.sec === k));
    if (!M()) { drawFormat(); drawSource(); return; }
    drawTop(); drawRounds(); drawMatchups(); drawBracket(); drawTable(); drawFormat(); drawSource();
    if (view.id) view.draw();
    else if (reopen && findGame(reopen)) { const id = reopen; reopen = null; view.open(id); }
  }

  /* ---------- the game window ---------- */

  // Where a game id belongs: the current boards, a round opened earlier, or the knockout
  function findGame(id) {
    const m = M();
    if (!m) return null;
    const { sf, final } = m.bracket;
    for (const [i, x] of [...sf, final].entries()) {
      const g = x.games.find(y => y.id === id), last = x === final;
      if (g) return { game: g, state: g.state, title: `${last ? 'Final' : `Semifinal ${i + 1}`}, ${g.label.toLowerCase()}`, ko: last ? 'f' : 'sf', decider: g.sudden };
    }
    for (const r of m.rounds) {
      const g = [...(m.games[r.key] || []), ...(full[`${S.sec}-${r.key}`] || [])].find(x => x.id === id);
      if (g) return { game: g, state: r.state, title: `Round ${r.key}`, key: r.key };
    }
    return null;
  }

  const absent = new Set();   // games whose moves could not be had

  const view = GameView({
    esc, link, mmss,
    look(id) { const f = findGame(id); return f && { ...f, line: lines[id] || null, absent: absent.has(id) }; },
    // One player's strip above or below the board
    strip(g, side, c) {
      const p = g[side], done = g.res !== '*' && !c;
      const right = done ? `<div class="clk res">${points(Core.SCORE[g.res][side === 'w' ? 0 : 1])}</div>`
        : c && c.left != null ? `<div class="clk${c.run ? ' run' : ''}${c.left < 15 ? ' low' : ''}"${c.since ? ` data-left="${c.left * 100}" data-at="${c.since}"` : ''}>${mmss(c.left * 100)}</div>` : '';
      return `<div class="pl"><div class="nm">${esc(fullName(p))}<small>${about(p)}</small></div>${right}</div>`;
    },
    watch(id, changed) {
      const f = findGame(id);
      if (!f) return () => {};
      if (!S.feed) return () => {};
      if (S.feed.kind === 'live') return S.feed.watchGame(f.game, g => {
        const old = lines[id], n = g.m ? g.m.split(' ').length : 0;
        // The first look takes the time of the last move from the round, later ones see the move arrive
        const since = !old && f.game.think != null ? (Date.now() - M().at) / 1000 + f.game.think : old && old.list.length === n + 1 ? null : 1;
        learn(id, g.m, g.c, g.res, since, Date.now());
        changed();
      });
      // Boards being played arrive with the fast record. Finished rounds are fetched once.
      const key = f.key || f.ko;
      if (!lines[id]) S.feed.moves(S.sec, key).then(all => {
        for (const [k, g] of Object.entries(all)) if (!lines[k]) learn(k, g.m, g.c, '', null, 0);
      }).catch(() => {}).then(() => { if (!lines[id]) absent.add(id); changed(); });
      return () => {};
    },
  });

  // A game from a player's list of results: its round may have to be loaded first
  async function openFrom(player, round) {
    const r = M().rounds.find(x => x.key === round), key = `${S.sec}-${round}`;
    if (!M().games[round] && !full[key] && S.feed) try { full[key] = await S.feed.round(S.sec, r, M().book.players); } catch { return; }
    const g = [...(M().games[round] || []), ...(full[key] || [])].find(x => [x.w, x.b].some(p => Core.keyOf(p) === player));
    if (g) view.open(g.id);
  }

  document.addEventListener('click', e => {
    const g = e.target.closest('[data-g]'), of = e.target.closest('[data-of]');
    if (g) view.open(g.dataset.g);
    else if (of) openFrom(of.dataset.of, of.dataset.round);
  });

  /* ---------- loading more on demand ---------- */

  // Boards of a round that is not being followed right now
  async function loadBoards() {
    const m = M(), r = m && shown();
    if (!r || r.ko || !S.feed || m.games[r.key]) return;
    const key = `${S.sec}-${r.key}`;
    if (!full[key]) { S.loading = true; drawMatchups(); }
    try { full[key] = await S.feed.round(S.sec, r, m.book.players); } catch { S.trouble = true; }
    S.loading = false;
    render();
  }

  /* ---------- controls ---------- */

  for (const k of ['open', 'women']) $(`sec-${k}`).addEventListener('click', () => {
    if (S.sec === k) return;
    Object.assign(S, { sec: k, pick: null, allBoards: false, allRows: false, player: null });
    keep.set('sec', k);
    render(); follow(); loadBoards();
  });
  $('rounds').addEventListener('click', e => {
    const b = e.target.closest('[data-r]');
    if (!b) return;
    S.pick = b.dataset.r === autoKey() ? null : b.dataset.r;
    render(); loadBoards();
  });
  $('more-boards').addEventListener('click', () => { S.allBoards = true; render(); });
  $('more-rows').addEventListener('click', () => { S.allRows = true; render(); });
  $('table').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) { S.player = S.player === b.dataset.p ? null : b.dataset.p; drawTable(); } });
  $('find').value = S.q;
  $('find').addEventListener('input', e => {
    S.q = e.target.value; keep.set('find', S.q); render();
  });

  /* ---------- staying fresh ---------- */

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const visible = () => new Promise(r => {
    if (!document.hidden) return r();
    document.addEventListener('visibilitychange', function f() { if (!document.hidden) { document.removeEventListener('visibilitychange', f); r(); } });
  });

  let run = 0;
  async function follow() {
    const mine = ++run, section = S.sec;
    if (!S.feed) return;
    if (S.feed.kind !== 'live') {
      S.feed.watch(section, raw => { slow[section] = raw; combine(section); }, now => { fast[section] = now; combine(section); });
      return;
    }
    let fails = 0;
    while (mine === run) {
      await visible();
      try {
        // Someone looking at the lower boards gets them as fast as the top ones
        S.feed.restAge = S.allBoards || S.q.trim() ? 5e3 : 25e3;
        const raw = await S.feed.refresh(section, early => { if (mine === run) take(section, early); });
        if (mine !== run) return;
        fails = 0; S.trouble = false;
        take(section, raw);
      } catch { S.trouble = true; fails++; drawSource(); if (M()) drawTop(); }
      const m = model[section];
      const busy = m && (m.rounds.some(r => r.state === 'live') || (m.ko || []).some(r => r.state === 'live'));
      // After the title is decided only a corrected result can still come. Lichess keeps listing the games nobody had to play.
      await sleep(fails ? Math.min(60e3, 8e3 * 2 ** fails) : m && m.phase === 'done' ? 60e3 : m && ['sf', 'f'].includes(m.phase) ? 2e3 : busy ? 4e3 : 15e3);
    }
  }

  // When a new version of the hosted page arrives it reloads. What was on screen comes back.
  let reopen = null;
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ sec: S.sec, pick: S.pick, game: view.id }));

  async function start(was) {
    if (was && EVENT.sections[was.sec]) Object.assign(S, { sec: was.sec, pick: was.pick || null });
    reopen = was && was.game;
    document.body.insertAdjacentHTML('afterbegin', Board.sprite());
    const snap = window.WB_SNAPSHOT || {};
    for (const k of ['open', 'women']) if (snap[k]) take(k, snap[k]);
    render();
    if (window.claude && window.claude.use) {
      const db = await window.claude.use('db').catch(() => null);
      S.feed = db ? new Feeds.RelayFeed(db) : new Feeds.SavedFeed();
    } else S.feed = new Feeds.LichessFeed(null, snap);
    render(); follow(); loadBoards();
  }

  setInterval(tick, 250);
  // Times pass even when no new data comes in
  setInterval(() => { if (M() && !document.hidden) drawTop(); }, 15e3);
  if (hot && hot.ready) hot.ready(start); else start(hot && hot.data);
}
