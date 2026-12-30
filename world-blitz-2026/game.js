/* The game window: one board with its clocks and every move, live or replayed in the time the game really took.
   look(id)        -> { game, title, state, line, absent, decider } for a game the page knows, or null
   watch(id, done) -> starts keeping that game's moves fresh and returns a function that stops it
   strip(...)      -> one player's name and clock as markup */
const GameView = ({ look, watch, strip, esc, link, mmss }) => {
  const $ = id => document.getElementById(id);
  const box = $('game');
  let id = null, stop = null, flip = false;
  let ply = null;            // the position shown; null follows the newest move
  let into = 0;              // seconds since that position arose, while replaying
  let beat = null, last = 0; // the running replay
  let speed = 1, known = null, dragging = false;
  let seen = null, chase = null;   // moves that arrived together are shown one by one: the one shown now, and the timer

  const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  $('g-prev').innerHTML = icon('M15 5l-8 7 8 7');
  $('g-next').innerHTML = icon('M9 5l8 7-8 7');
  $('g-last').innerHTML = icon('M17 5v14M6 5l8 7-8 7');
  $('g-flip').innerHTML = icon('M8 19V6M4 10l4-4 4 4M16 5v13M12 14l4 4 4-4');
  $('g-close').innerHTML = icon('M6 6l12 12M18 6L6 18');
  const PLAY = `${icon('M8 5l11 7-11 7z')}<span>Play</span>`, PAUSE = `${icon('M8 5v14M16 5v14')}<span>Pause</span>`;

  // Everything about the game's moves and times, worked out once per new move
  function facts() {
    const now = id && look(id);
    if (!now) return null;
    const { line } = now, end = line ? line.list.length - 1 : 0;
    if (!known || known.line !== line) {
      const t = line ? Moves.timing(line.c, end, now.decider) : { times: [0], begin: [180, 180] };
      let sum = 0;
      known = { line, ...t, at: t.times.map(x => (sum += x)) };   // at[k] = seconds into the game when move k was made
    }
    return { ...now, end, live: now.game.res === '*' && now.state === 'live' };
  }

  // A player's clock in the position shown. The player to move has been thinking for `into` seconds.
  function clock(f, side, at) {
    const first = side === 'w' ? 1 : 2, mine = (at % 2 === 1) === (side === 'w') ? at : at - 1, thinks = (at % 2 === 0) === (side === 'w');
    const left = mine >= first ? Moves.clockAt(f.line.c, mine) : known.begin[first - 1];
    if (left == null) return { left: null };
    if (ply == null && at < f.end) return { left, run: thinks };   // still catching up
    if (ply == null) return { left, run: thinks && f.live, since: thinks && f.live ? f.line.movedAt : null };
    return { left: Math.max(0, left - (thinks ? into : 0)), run: thinks };
  }

  const seconds = () => { const at = ply == null ? known.at.length - 1 : ply; return known.at[at] + (ply == null ? 0 : into); };

  function words(f, at) {
    if (!f.line) return f.absent ? 'Moves not available' : 'Loading moves';
    if (!f.end) return f.live ? 'Live, no moves yet' : 'Not started yet';
    const move = Math.ceil(at / 2), moves = Math.ceil(f.end / 2);
    if (ply != null) return `Move ${move} of ${moves}, ${mmss(seconds() * 100)} into the game`;
    if (f.live) return `Live, move ${moves}`;
    return f.game.res === '*' ? 'No result yet' : `Final position, ${moves} moves in ${mmss(seconds() * 100)}`;
  }

  // The parts that change while a player is thinking
  function paint(f, at) {
    const dot = f.live && ply == null ? '<i class="dot"></i>' : '';
    $('g-state').innerHTML = dot + esc(words(f, at));
    if (!dragging) { $('g-time').max = Math.max(1, Math.round(known.at[f.end] || 1)); $('g-time').value = Math.round(seconds()); }
    $('g-time').setAttribute('aria-valuetext', `${mmss(seconds() * 100)} into the game`);
    if (ply == null || !f.line) return;
    const side = at % 2 ? 'b' : 'w', el = $((side === 'w') === flip ? 'g-top' : 'g-bottom').querySelector('.clk');
    const c = clock(f, side, at);
    if (el && c.left != null) { const t = mmss(c.left * 100); if (el.textContent !== t) el.textContent = t; el.classList.toggle('low', c.left < 15); }
  }

  function catchUp(f) {
    if (ply != null || !f.live || seen == null || f.end - seen < 2 || f.end - seen > 12) { seen = f.end; clearInterval(chase); chase = null; return; }
    seen++;
    if (!chase) chase = setInterval(draw, 300);
  }

  function draw() {
    const f = facts();
    if (!f) return;
    catchUp(f);
    const at = ply == null ? seen : Math.min(ply, f.end), pos = f.line && f.line.list[at];
    $('g-title').textContent = f.title;

    const over = ply == null && f.game.res !== '*';
    for (const [el, side] of [['g-top', flip ? 'w' : 'b'], ['g-bottom', flip ? 'b' : 'w']])
      $(el).innerHTML = strip(f.game, side, over || !f.line ? null : clock(f, side, at));
    $('g-board').innerHTML = Board.svg(pos ? Moves.fen(pos, at) : f.game.fen, pos ? Moves.uci(pos) : f.game.last, esc(`${f.title}, ${at && pos ? `after ${pos.san}` : 'start'}`), flip);
    paint(f, at);

    $('g-play').innerHTML = beat ? PAUSE : PLAY;
    $('g-play').setAttribute('aria-label', beat ? 'Pause' : 'Play the game in real time');
    for (const b of ['g-play', 'g-speed', 'g-time']) $(b).disabled = !f.end;
    $('g-prev').disabled = !at && !into;
    $('g-next').disabled = $('g-last').disabled = ply == null;
    $('g-last').setAttribute('aria-label', f.live ? 'Back to the live position' : 'Final position');

    const rows = [];
    for (let i = 1; i <= f.end; i += 2)
      rows.push(`<li><span>${(i + 1) / 2}.</span>${[i, i + 1].map(k => (k <= f.end ? `<button type="button" data-ply="${k}"${k === at ? ' aria-current="true"' : ''}>${esc(f.line.list[k].san)}</button>` : '')).join('')}</li>`);
    const html = rows.join(''), moves = $('g-moves');
    if (moves._html !== html) {
      moves._html = html; moves.innerHTML = html;
      const on = moves.querySelector('[aria-current]');
      moves.scrollTop = on ? on.offsetTop - moves.clientHeight / 2 : 0;
    }
    const u = link(f.game.url);
    $('g-link').hidden = !u;
    if (u) $('g-link').href = f.game.url;
  }

  /* ---------- replay ---------- */

  function pause() { clearInterval(beat); beat = null; }

  // Runs on the game's own clock: the next move comes when the player really made it
  function run() {
    const t = performance.now(), f = facts();
    if (!f) return pause();
    into += Math.min(1, (t - last) / 1000) * speed;   // a sleeping phone does not skip ahead
    last = t;
    const from = ply;
    while (ply < f.end && into >= known.times[ply + 1]) into -= known.times[++ply];
    if (ply >= f.end) { pause(); ply = null; into = 0; draw(); } else if (ply !== from) draw(); else paint(f, ply);
  }

  function play() {
    if (ply == null) { ply = 0; into = 0; }   // from the end, start over
    last = performance.now();
    beat = setInterval(run, 100);
    draw();
  }

  function go(to) {
    const f = facts();
    into = 0;
    ply = !f || to >= f.end ? null : Math.max(0, to);
    if (ply == null) pause();
    draw();
  }
  const here = () => (ply == null ? facts().end : ply);

  function open(next) {
    if (stop) stop();
    pause();
    clearInterval(chase); chase = null; seen = null;
    id = next; ply = null; into = 0; flip = false; known = null; $('g-moves')._html = null;
    if (!box.open) { box.showModal(); document.documentElement.classList.add('still'); }
    draw();   // after opening, because a hidden list cannot scroll to its newest move
    stop = watch(id, draw);
  }

  box.addEventListener('close', () => {
    pause(); clearInterval(chase); chase = null;
    if (stop) stop();
    stop = null; id = null;
    document.documentElement.classList.remove('still');
  });
  box.addEventListener('click', e => { if (e.target === box) box.close(); });   // outside the window
  $('g-close').addEventListener('click', () => box.close());
  $('g-prev').addEventListener('click', () => go(into > 1 ? here() : here() - 1));
  $('g-next').addEventListener('click', () => go(here() + 1));
  $('g-last').addEventListener('click', () => go(Infinity));
  $('g-flip').addEventListener('click', () => { flip = !flip; draw(); });
  $('g-play').addEventListener('click', () => { if (beat) { pause(); draw(); } else play(); });
  $('g-speed').addEventListener('click', () => {
    speed = { 1: 2, 2: 4, 4: 8, 8: 1 }[speed];
    $('g-speed').textContent = `${speed}×`;
    $('g-speed').setAttribute('aria-label', speed === 1 ? 'Speed: real time' : `Speed: ${speed} times real time`);
  });
  $('g-moves').addEventListener('click', e => { const b = e.target.closest('[data-ply]'); if (b) go(+b.dataset.ply); });

  // The slider runs over the game's own time
  let resume = false;
  $('g-time').addEventListener('input', e => {
    const f = facts(), t = +e.target.value;
    if (!dragging) { dragging = true; resume = !!beat; pause(); }
    let k = known.at.length - 1;
    while (k > 0 && known.at[k] > t) k--;
    ply = k >= f.end ? null : k; into = ply == null ? 0 : t - known.at[k];
    draw();
  });
  $('g-time').addEventListener('change', () => { dragging = false; if (resume && ply != null) play(); resume = false; });

  box.addEventListener('keydown', e => {
    if (e.target.id === 'g-time') return;
    if (e.key === 'ArrowLeft') { go(here() - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { go(here() + 1); e.preventDefault(); }
    if (e.key === ' ' && e.target.tagName !== 'BUTTON') { $('g-play').click(); e.preventDefault(); }
  });

  return { open, draw, get id() { return id; } };
};
