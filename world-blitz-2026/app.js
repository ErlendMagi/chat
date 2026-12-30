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
    feed: null, trouble: false,
  };
  const model = {};           // section -> data plus bracket and phase
  const full = {};            // "open-16" -> every board of that round
  const paths = {};           // "open-1503014" -> one player's games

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

  function put(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }

  // Updates only the items that changed, so a refresh never disturbs scrolling, focus or the other boards
  function putList(el, items) {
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
  }

  /* ---------- data in ---------- */

  function take(section, raw) {
    if (!raw || (model[section] && raw.at < model[section].at)) return;
    const total = EVENT.sections[section].rounds;
    const swissDone = raw.rounds.filter(r => r.state === 'done').length >= total;
    const m = { ...raw, total, bracket: Core.bracket(raw.table, raw.ko || [], swissDone) };
    m.phase = Core.phase(m);
    model[section] = m;
    if (section === S.sec) render();
  }

  const M = () => model[S.sec];
  const paired = r => (M().games[r.key] || []).length > 0;
  const followed = () => Core.currentRound(M().rounds, paired);

  // Knockout games appear in the round picker as two extra steps
  const koGames = stage => (M().ko || []).filter(r => Core.stageOf(r.label) === stage)
    .flatMap(r => (r.games || []).map(g => ({ ...g, label: r.label, state: r.state })));

  function shown() {
    const m = M();
    const key = S.pick || (m.phase === 'sf' ? 'sf' : m.phase === 'f' || m.phase === 'done' ? 'f' : (followed() || {}).key);
    if (key === 'sf' || key === 'f') return { key, label: key === 'sf' ? 'Semifinals' : 'Final', ko: true, games: koGames(key) };
    const r = m.rounds.find(x => x.key === key);
    return r ? { ...r, games: full[`${S.sec}-${key}`] || m.games[key] || [] } : null;
  }

  /* ---------- clocks ---------- */

  const toMove = g => (g.res === '*' ? (g.fen.split(' ')[1] === 'b' ? 'b' : 'w') : '');
  const mmss = c => { const s = Math.max(0, Math.floor(c / 100)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  // A clock only ticks when it is read live. In saved copies it would run on a guess.
  function clock(g, side, state) {
    if (g.res !== '*') return { text: points(Core.SCORE[g.res][side === 'w' ? 0 : 1]), cls: 'res' };
    const p = g[side];
    if (p.clock == null || state === 'next') return { text: '', cls: '' };
    const on = toMove(g) === side && g.last;
    const spent = on ? (g.think || 0) * 100 : 0;
    const left = Math.max(0, p.clock - spent);
    const ticks = on && S.feed && S.feed.kind === 'live' && state === 'live';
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

  const tableRow = p => M().table.find(r => Core.samePlayer(r, p));
  const isCurrent = r => { const f = followed(); return !!f && !!r && f.key === r.key; };

  function about(p, withPoints) {
    const row = withPoints && tableRow(p);
    return [p.fed, p.rating || '', row ? `${points(row.pts)} pts` : ''].filter(Boolean).map(esc).join(' &nbsp;');
  }

  function bigBoard(g, state, caption, withPoints) {
    const strip = side => {
      const p = g[side], c = clock(g, side, state);
      return `<div class="pl"><div class="nm">${esc(fullName(p.name))}<small>${about(p, withPoints)}</small></div>${c.text ? `<div class="clk ${c.cls}"${c.data || ''}>${c.text}</div>` : ''}</div>`;
    };
    const board = Board.svg(g.fen, g.last, esc(`${fullName(g.w.name)} against ${fullName(g.b.name)}`));
    const u = link(g.url);
    return `<figure class="fb">${strip('b')}${u ? `<a href="${u}">${board}</a>` : board}${strip('w')}<figcaption class="cap">${esc(caption)}</figcaption></figure>`;
  }

  function race() {
    const m = M(), r = followed();
    const games = r ? m.games[r.key] || [] : [];
    const items = [];
    m.table.slice(0, 9).forEach((p, i) => {
      const g = games.find(x => Core.samePlayer(x.w, p) || Core.samePlayer(x.b, p));
      let now = '';
      if (g) {
        const white = Core.samePlayer(g.w, p), opp = white ? g.b : g.w, s = Core.SCORE[g.res];
        const how = s ? { 1: 'beat', 0.5: 'drew', 0: 'lost to' }[s[white ? 0 : 1]] : r.state === 'live' ? 'playing' : 'next';
        now = `${how} ${shortName(opp.name)}`;
      }
      items.push(`<li><span class="rk">${p.rank}</span><span class="nm">${esc(fullName(p.name))}</span><span class="now">${esc(now)}</span><span class="pt">${points(p.pts)}</span></li>`);
      if (i === 3) items.push('<li class="line">Top four go to the knockout</li>');
    });
    return items.length ? `<div class="race"><h2>Race for the top four</h2><ol>${items.join('')}</ol></div>` : '';
  }

  function scoreboard(x) {
    const side = (p, pts, out) => `<div class="tot${out ? ' out' : ''}"><span>${p ? esc(fullName(p.name)) : 'To be decided'}</span><b>${points(pts)}</b></div>`;
    const cells = x.cells.map((c, i) => `<div class="${c.live ? 'live' : ''}">${c.sudden ? 'Decider' : `Game ${i + 1}`}<b>${c.a == null ? (c.live ? 'live' : '') : `${points(c.a)} : ${points(c.b)}`}</b></div>`);
    return `<div class="sb">${side(x.a, x.pa, x.winner === 'b')}${side(x.b, x.pb, x.winner === 'a')}<div class="g">${cells.join('')}</div></div>`;
  }

  function drawTop() {
    const m = M();
    put($('headline'), esc(Core.headline(m, EVENT.name)));

    const slots = Core.timetable(sec());
    const upcoming = k => (k === 'sf' ? !m.bracket.sf.some(x => x.started) : k === 'f' ? !m.bracket.final.started : (m.rounds.find(r => r.key === k) || { state: 'next' }).state === 'next');
    const next = slots.find(s => s.at > Date.now() && upcoming(s.key));
    const live = m.rounds.find(r => r.state === 'live');
    const koLive = m.bracket.sf.some(x => x.live) || m.bracket.final.live;
    const fresh = Date.now() - m.at < (S.feed && S.feed.kind === 'live' ? 60e3 : 6 * 60e3);
    let now = '';
    if (live) now = `Round ${live.key} of ${m.total} is being played`;
    else if (m.bracket.final.live) now = 'The final is being played';
    else if (koLive) now = 'The semifinals are being played';
    else if (m.phase === 'done') now = 'The championship is over';
    const bits = [];
    if (now) bits.push(`<span><i class="dot${(live || koLive) && fresh ? '' : ' off'}"></i><b>${now}</b></span>`);
    if (next && m.phase !== 'done') bits.push(`<span>${esc(next.label)} at ${esc(local(next.at))}, in <span data-to="${next.at}">${until(next.at)}</span></span>`);
    bits.push(S.feed && S.feed.kind === 'live' && fresh ? '<span>Live from Lichess</span>' : `<span>Updated <span data-ago="${m.at}">${ago(m.at)}</span></span>`);
    put($('status'), bits.join(''));

    // What fills the band: a top board and the race, both semifinals, or the final with its score
    let html = '', two = false;
    if (m.phase === 'sf') {
      two = true;
      html = m.bracket.sf.map((x, i) => {
        const g = x.games[x.games.length - 1];
        const cap = `Semifinal ${i + 1}, game ${x.games.length}. Match score: ${shortName(x.a.name)} ${points(x.pa)}, ${shortName(x.b.name)} ${points(x.pb)}`;
        return g ? bigBoard(g, g.state, cap) : '';
      }).join('');
    } else if (m.phase === 'f' || m.phase === 'done') {
      const x = m.bracket.final, g = x.games[x.games.length - 1];
      html = bigBoard(g, g.state, `Final, game ${x.games.length}`) + scoreboard(x);
    } else {
      const r = followed();
      const g = r && (m.games[r.key] || [])[0];
      html = (g ? bigBoard(g, r.state, `Round ${r.key}, board 1`, true) : '') + race();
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

  const matches = (g, q) => !q || [g.w.name, g.b.name].some(n => `${n} ${fullName(n)}`.toLowerCase().includes(q));

  function card(g, state, withPoints, tag) {
    const side = s => {
      const c = clock(g, s, state);
      const lost = g.res !== '*' && Core.SCORE[g.res][s === 'w' ? 0 : 1] === 0;
      return `<div class="side"><span class="nm${lost ? ' lost' : ''}">${esc(fullName(g[s].name))}<small>${about(g[s], withPoints)}</small></span><span class="sc ${c.cls}"${c.data || ''}>${c.text}</span></div>`;
    };
    const u = link(g.url), el = u ? 'a' : 'div';
    return `<${el} class="card"${u ? ` href="${u}"` : ''}>${Board.svg(g.fen, g.last, esc(`${shortName(g.w.name)} against ${shortName(g.b.name)}`))}<div>${side('b')}${side('w')}<div class="bn"><span>${esc(tag || `Board ${g.board}`)}</span>${g.res === '*' && state === 'live' ? '<b>Live</b>' : ''}</div></div></${el}>`;
  }

  function row(g, state, withPoints) {
    const s = Core.SCORE[g.res];
    const res = s ? `${points(s[0])} : ${points(s[1])}` : state === 'live' ? 'live' : 'v';
    const who = (p, i) => `<span class="${i ? 'b' : 'w'}"><b class="${s && s[i] === 0 ? 'lost' : ''}">${esc(fullName(p.name))}</b><small>${about(p, withPoints)}</small></span>`;
    const u = link(g.url), el = u && state !== 'next' ? 'a' : 'div';
    return `<${el} class="row"${el === 'a' ? ` href="${u}"` : ''}><span class="n">${g.board}</span>${who(g.w, 0)}<span class="r${!s && state === 'live' ? ' live' : ''}">${res}</span>${who(g.b, 1)}</${el}>`;
  }

  function drawMatchups() {
    const m = M(), r = shown();
    if (!r) { put($('mh'), 'Matchups'); return; }
    const q = S.q.trim().toLowerCase();
    const slot = Core.timetable(sec()).find(s => s.key === r.key);
    const at = r.at || (slot && slot.at);
    put($('mh'), r.ko ? `${r.label}, game by game` : `${esc(r.label)} matchups`);

    let games = r.games.filter(g => matches(g, q));
    const left = r.games.filter(g => g.res === '*').length;
    let sub = '';
    if (r.ko) sub = games.length ? '' : `Starts at ${local(at)}`;
    else if (r.state === 'live') sub = `${left} of ${r.games.length} ${full[`${S.sec}-${r.key}`] ? '' : 'top '}boards still playing`;
    else if (r.state === 'next') sub = `Starts at ${local(at)}${sameZone() ? '' : ` (${there(at)} in Istanbul)`}`;
    else sub = `Played at ${local(at)}`;
    put($('msub'), esc(sub));

    const now = isCurrent(r) && !r.ko;
    const CARDS = 12;
    const withBoards = r.ko || r.state !== 'next' ? games.slice(0, CARDS) : [];
    const rest = games.slice(withBoards.length);
    putList($('cards'), withBoards.map(g => [g.id, card(g, r.ko ? g.state : r.state, now, r.ko ? g.label : '')]));
    const listed = S.allBoards || q ? rest : rest.slice(0, r.state === 'next' ? 24 : 0);
    putList($('rows'), listed.map(g => [g.id, row(g, r.state, now)]));

    if (!games.length) {
      const text = q ? `No board in ${r.label.toLowerCase()} matches “${S.q.trim()}”.`
        : r.ko ? 'The players are known once the Swiss rounds end.' : r.state === 'next' ? 'Pairings appear here a few minutes before the round.' : 'No games loaded for this round yet.';
      putList($('rows'), [['none', `<p class="none">${esc(text)}</p>`]]);
    }
    const all = Math.floor((m.table.length || 0) / 2);
    const more = !r.ko && !q && !S.allBoards && (rest.length > listed.length || all > r.games.length) && r.games.length > 0;
    $('more-boards').hidden = !more;
    if (more) put($('more-boards'), `Show all ${Math.max(all, r.games.length)} boards`);
  }

  /* ---------- bracket ---------- */

  function drawBracket() {
    const m = M(), b = m.bracket;
    const line = (x, side) => {
      const p = x[side], other = side === 'a' ? 'pb' : 'pa', mine = side === 'a' ? 'pa' : 'pb';
      const seed = side === 'a' ? x.seedA : x.seedB;
      const cls = !p ? ' tbd' : x.winner ? (x.winner === side ? ' won' : ' lose') : '';
      const cells = x.cells.map(c => `<i class="${c.sudden ? 'sudden ' : ''}${c.live ? 'now' : c[side] === 1 || (c.sudden && x.winner === side) ? 'win' : ''}"${c.sudden ? ' title="Deciding game"' : ''}>${c[side] == null ? '' : points(c[side])}</i>`).join('');
      return `<div class="pr${cls}"><span class="sd">${seed && seed < 9 ? seed : ''}</span><span class="nm">${p ? esc(fullName(p.name)) : 'To be decided'}${p && p.fed ? ` <span class="fed">${esc(p.fed)}</span>` : ''}</span><span class="gs">${cells}</span><span class="tt">${x.started ? points(x[mine]) || '0' : ''}</span></div>`;
    };
    const match = (x, title, at) => `<div class="match"><h3>${title}<span class="${x.live ? 'live' : ''}">${x.live ? 'Live' : x.winner ? 'Finished' : esc(local(at))}</span></h3>${line(x, 'a')}${line(x, 'b')}</div>`;
    const at = { sf: Date.parse(sec().semis), f: Date.parse(sec().final) };
    put($('tree'), b.sf.length ? `<div class="semis">${b.sf.map((x, i) => match(x, `Semifinal ${i + 1}`, at.sf)).join('')}</div><div class="join"></div>${match(b.final, 'Final', at.f)}` : '<p class="none">The bracket appears once there are standings.</p>');
    const done = m.rounds.filter(r => r.state === 'done').length;
    put($('bsub'), b.projected && b.sf.length ? `If the Swiss had ended after round ${done}. First plays fourth, second plays third.` : 'First plays fourth, second plays third.');
    // Once the Swiss is over the bracket is the main story, so it moves above the round-by-round list
    const main = $('main'), first = ['cut', 'sf', 'f', 'done'].includes(m.phase) ? $('bracket') : $('matchups');
    if (main.firstElementChild !== first) main.insertBefore(first, main.firstElementChild);
  }

  /* ---------- standings ---------- */

  function gamesList(key) {
    const g = paths[key];
    if (!g) return '<p class="none">Loading games.</p>';
    if (!g.length) return '<p class="none">No games to show for this player.</p>';
    return `<ol class="gl">${g.map(x => `<li><span class="rn">${esc(x.round)}</span><span class="ch ${x.color === 'w' ? 'w' : 'b'}" title="${x.color === 'w' ? 'White' : 'Black'}"></span><span class="op">${esc(fullName(x.opp))}</span><b>${x.res == null ? '' : points(x.res)}</b></li>`).join('')}</ol>`;
  }

  function drawTable() {
    const m = M(), q = S.q.trim().toLowerCase();
    const hits = m.table.filter(p => !q || `${p.name} ${fullName(p.name)} ${p.fed}`.toLowerCase().includes(q));
    const list = S.allRows || q ? hits : hits.slice(0, 20);
    const out = [];
    for (const p of list) {
      const key = `${S.sec}-${p.id || p.name}`, open = S.player === key;
      const tb = code => { const t = p.tb.find(x => x[0] === code); return t ? points(t[1]) : ''; };
      const place = p.rank <= 4 ? ' q' : '';
      out.push([key, `<tr class="${place}${p.rank === 4 && !q ? ' cut' : ''}"><td class="n">${p.rank}</td><td><button type="button" data-p="${esc(key)}" aria-expanded="${open}"><span>${esc(fullName(p.name))}</span><small>${[p.title, p.fed, p.rating || ''].filter(Boolean).map(esc).join(' &nbsp;')}</small></button></td><td class="n p">${points(p.pts)}</td><td class="n">${tb('BH-C1')}</td><td class="n">${tb('BH')}</td><td class="n wide">${p.perf || ''}</td><td class="n wide">${p.diff == null ? '' : (p.diff > 0 ? '+' : p.diff < 0 ? '−' : '') + Math.abs(p.diff)}</td></tr>`]);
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
    put($('source'), `Games, results and standings: <a href="https://lichess.org/broadcast">Lichess broadcast</a>. ${live ? (S.trouble ? 'Lichess is not answering right now, so this is the last saved state.' : 'Read directly from Lichess every few seconds.') : 'This copy is updated from Lichess while the event runs.'}`);
  }

  function render() {
    for (const k of ['open', 'women']) $(`sec-${k}`).setAttribute('aria-pressed', String(S.sec === k));
    if (!M()) { drawFormat(); drawSource(); return; }
    drawTop(); drawRounds(); drawMatchups(); drawBracket(); drawTable(); drawFormat(); drawSource();
  }

  /* ---------- loading more on demand ---------- */

  async function loadBoards() {
    const m = M(), r = m && shown();
    if (!r || r.ko || !S.feed) return;
    const key = `${S.sec}-${r.key}`;
    const wantAll = S.allBoards || S.q.trim();
    const had = m.games[r.key];
    if (!wantAll && had && had.length) return;
    try {
      const games = await S.feed.round(S.sec, r);
      if (games.length) { full[key] = games; render(); }
    } catch { /* the next pass tries again */ }
  }

  async function togglePlayer(key) {
    S.player = S.player === key ? null : key;
    render();
    if (!S.player || !S.feed) return;
    const row = M().table.find(p => `${S.sec}-${p.id || p.name}` === key);
    try { paths[key] = await S.feed.player(S.sec, row, M().rounds); } catch { paths[key] = paths[key] || []; }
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
    const f = followed();
    S.pick = f && f.key === b.dataset.r && ['swiss', 'before', 'cut'].includes(M().phase) ? null : b.dataset.r;
    render(); loadBoards();
  });
  $('more-boards').addEventListener('click', () => { S.allBoards = true; render(); loadBoards(); });
  $('more-rows').addEventListener('click', () => { S.allRows = true; render(); });
  $('table').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) togglePlayer(b.dataset.p); });
  let typing;
  $('find').value = S.q;
  $('find').addEventListener('input', e => {
    S.q = e.target.value; keep.set('find', S.q); render();
    clearTimeout(typing); typing = setTimeout(loadBoards, 350);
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
    if (S.feed.kind === 'relay') { S.feed.watch(section, raw => take(section, raw), () => {}); return; }
    let fails = 0;
    while (mine === run) {
      await visible();
      try {
        const raw = await S.feed.refresh(section);
        if (mine !== run) return;
        fails = 0; S.trouble = false;
        take(section, raw);
        if (S.allBoards || S.q.trim()) await loadBoards();
      } catch { S.trouble = true; fails++; drawSource(); if (M()) drawTop(); }
      const m = model[section];
      const busy = m && (m.rounds.some(r => r.state === 'live') || (m.ko || []).some(r => r.state === 'live'));
      await sleep(fails ? Math.min(60e3, 8e3 * 2 ** fails) : busy ? 6e3 : 20e3);
    }
  }

  async function start() {
    document.body.insertAdjacentHTML('afterbegin', Board.sprite());
    const snap = window.WB_SNAPSHOT || {};
    for (const k of ['open', 'women']) if (snap[k]) take(k, snap[k]);
    render();
    if (window.claude && window.claude.use) {
      const db = await window.claude.use('db').catch(() => null);
      if (db) S.feed = new Feeds.RelayFeed(db);
    } else S.feed = new Feeds.LichessFeed();
    render(); follow(); loadBoards();
  }

  setInterval(tick, 250);
  setInterval(() => { if (M() && !document.hidden) drawTop(); }, 15e3);
  start();
}
