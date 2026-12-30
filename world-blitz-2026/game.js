/* The game window: one board with its clocks and every move, live or replayed.
   look(id)        -> { game, title, state, line, absent } for a game the page knows, or null
   watch(id, done) -> starts keeping that game's moves fresh and returns a function that stops it */
const GameView = ({ look, watch, strip, esc, link }) => {
  const $ = id => document.getElementById(id);
  const box = $('game');
  let id = null, ply = null, flip = false, stop = null;   // ply null = follow the newest move

  const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  $('g-first').innerHTML = icon('M7 5v14M18 5l-8 7 8 7');
  $('g-prev').innerHTML = icon('M15 5l-8 7 8 7');
  $('g-next').innerHTML = icon('M9 5l8 7-8 7');
  $('g-last').innerHTML = icon('M17 5v14M6 5l8 7-8 7');
  $('g-flip').innerHTML = icon('M8 19V6M4 10l4-4 4 4M16 5v13M12 14l4 4 4-4');
  $('g-close').innerHTML = icon('M6 6l12 12M18 6L6 18');

  function draw() {
    const now = id && look(id);
    if (!now) return;
    const { game, title, state, line, absent } = now;
    const list = line ? line.list : null, end = list ? list.length - 1 : 0;
    const at = ply == null ? end : Math.min(ply, end), newest = at === end;
    const live = game.res === '*' && state === 'live';

    $('g-title').textContent = title;
    $('g-state').innerHTML = live ? `<i class="dot${newest ? '' : ' off'}"></i>${newest ? 'Live' : 'Live game, looking back'}`
      : game.res === '*' ? (end || game.last ? 'No result yet' : 'Not started yet') : newest ? 'Final position' : 'Replay';

    // The clocks as they stood at this move. Only the newest position of a running game has a clock that ticks.
    const clock = side => {
      if (newest && game.res !== '*') return null;
      if (!line || !at) return { left: 180, run: false };
      const mine = (at % 2 === 1) === (side === 'w') ? at : at - 1;
      const left = Moves.clockAt(line.c, mine);
      const run = live && newest && (at % 2 === 0) === (side === 'w');
      return { left: left == null ? (mine < 1 ? 180 : null) : left, run, since: run ? line.movedAt : null };
    };
    const [top, bottom] = flip ? ['w', 'b'] : ['b', 'w'];
    $('g-top').innerHTML = strip(game, top, clock(top));
    $('g-bottom').innerHTML = strip(game, bottom, clock(bottom));

    const pos = list && list[at];
    $('g-board').innerHTML = Board.svg(pos ? Moves.fen(pos, at) : game.fen, pos ? Moves.uci(pos) : game.last, esc(`${title}, ${at ? `after ${pos ? pos.san : ''}` : 'start'}`), flip);

    $('g-first').disabled = $('g-prev').disabled = !at;
    $('g-next').disabled = $('g-last').disabled = newest;
    $('g-count').textContent = list ? (end ? `${Math.ceil(at / 2)} of ${Math.ceil(end / 2)}` : 'No moves yet') : absent ? 'Moves not available' : 'Loading moves';

    const rows = [];
    for (let i = 1; i <= end; i += 2)
      rows.push(`<li><span>${(i + 1) / 2}.</span>${[i, i + 1].map(k => (k <= end ? `<button type="button" data-ply="${k}"${k === at ? ' aria-current="true"' : ''}>${esc(list[k].san)}</button>` : '')).join('')}</li>`);
    const html = rows.join('');
    const moves = $('g-moves');
    if (moves._html !== html) {
      moves._html = html; moves.innerHTML = html;
      const on = moves.querySelector('[aria-current]');
      if (on) moves.scrollTop = on.offsetTop - moves.clientHeight / 2;
    }
    const u = link(game.url);
    $('g-link').hidden = !u;
    if (u) $('g-link').href = game.url;
  }

  function go(to) {
    const now = look(id), end = now && now.line ? now.line.list.length - 1 : 0;
    ply = to >= end ? null : Math.max(0, to);
    draw();
  }
  const here = () => { const now = look(id); return ply == null ? (now && now.line ? now.line.list.length - 1 : 0) : ply; };

  function open(next) {
    if (stop) stop();
    id = next; ply = null; flip = false; $('g-moves')._html = null;
    if (!box.open) { box.showModal(); document.documentElement.classList.add('still'); }
    draw();   // after opening, because a hidden list cannot scroll to its newest move
    stop = watch(id, draw);
  }

  box.addEventListener('close', () => {
    if (stop) stop();
    stop = null; id = null;
    document.documentElement.classList.remove('still');
  });
  box.addEventListener('click', e => { if (e.target === box) box.close(); });   // outside the window
  $('g-close').addEventListener('click', () => box.close());
  $('g-first').addEventListener('click', () => go(0));
  $('g-prev').addEventListener('click', () => go(here() - 1));
  $('g-next').addEventListener('click', () => go(here() + 1));
  $('g-last').addEventListener('click', () => go(Infinity));
  $('g-flip').addEventListener('click', () => { flip = !flip; draw(); });
  $('g-moves').addEventListener('click', e => { const b = e.target.closest('[data-ply]'); if (b) go(+b.dataset.ply); });
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { go(here() - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { go(here() + 1); e.preventDefault(); }
  });

  return { open, draw, get id() { return id; } };
};
