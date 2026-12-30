/* Chess pieces and boards as SVG. The pieces are drawn for this page, so there is no third-party art to license. */
const Board = (() => {
  'use strict';

  const base = '<rect x="9.5" y="30" width="21" height="4.8" rx="1.6"/>';
  const PIECES = {
    p: '<path d="M14.6 30c0-5.4 3-7.6 3.4-11.4h4c.4 3.8 3.4 6 3.4 11.4z"/><circle cx="20" cy="13" r="5.3"/><rect x="14.4" y="17.2" width="11.2" height="2.8" rx="1.4"/>' + base,
    r: '<path d="M14.4 17.4h11.2l1.4 12.6H13z"/><path d="M10.8 7.6H15v2.8h3V7.6h4v2.8h3V7.6h4.2v7l-3.2 3H14l-3.2-3z"/>' + base,
    n: '<path d="M12.6 30c0-5.6 5-7.8 6-11.4-2 1.3-4.1 1.6-5.3 3-1.3 1.5-3.7 1-4.5-1-.6-1.6.3-3 1.3-4.2 1.5-1.9 2.3-4.2 4.2-5.9L13.9 6l4.3 2.5C25.6 8.3 30 14.2 30 21.8c0 3.4-.4 5.8-1 8.2z"/><circle class="eye" cx="16.6" cy="13.2" r="1.1"/>' + base,
    b: '<circle cx="20" cy="7" r="2.3"/><path d="M20 9.2c5.8 4 7.6 9 4.6 14.2h-9.2c-3-5.2-1.2-10.2 4.6-14.2z"/><path class="cut" d="M20.6 13.2l3 3.8"/><path d="M16.4 25.8h7.2l2 4.2H14.4z"/><rect x="13.8" y="23" width="12.4" height="2.8" rx="1.4"/>' + base,
    q: '<path d="M9.2 12.4l4.6 9.2 1.8-11.2L20 20.6l4.4-10.2 1.8 11.2 4.6-9.2-3 14.8H12.2z"/><circle cx="9" cy="11" r="1.9"/><circle cx="15.6" cy="8.8" r="1.9"/><circle cx="24.4" cy="8.8" r="1.9"/><circle cx="31" cy="11" r="1.9"/><rect x="11.8" y="26.2" width="16.4" height="3" rx="1.4"/>' + base,
    k: '<path class="cross" d="M20 4.2v8M16.6 7.2h6.8"/><path d="M20 12.2c2.8-2.6 11.6-2 11.6 4.8 0 4.6-3.6 6.6-4 10.2H12.4c-.4-3.6-4-5.6-4-10.2 0-6.8 8.8-7.4 11.6-4.8z"/><rect x="11.8" y="26.2" width="16.4" height="3" rx="1.4"/>' + base,
  };
  const NAMES = { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' };

  // Put once in the page; every board then refers to these shapes
  const sprite = () => '<svg width="0" height="0" style="position:absolute" aria-hidden="true">' +
    Object.entries(PIECES).map(([k, d]) => `<symbol id="pc-${k}" viewBox="0 0 40 40">${d}</symbol>`).join('') + '</svg>';

  const squareXY = s => [s.charCodeAt(0) - 97, 8 - +s[1]];

  // fen + last move ("e2e4") -> SVG markup. Everything taken from the feed is checked here, so nothing from it becomes markup.
  function svg(fen, last, label, flip) {
    const rows = String(fen).split(' ')[0].split('/');
    const at = n => (flip ? 7 - n : n) * 40;
    let marks = '';
    if (/^[a-h][1-8][a-h][1-8]/.test(last || ''))
      for (const s of [last.slice(0, 2), last.slice(2, 4)]) {
        const [x, y] = squareXY(s);
        marks += `<rect class="mv${(x + y) % 2 ? ' d' : ''}" x="${at(x)}" y="${at(y)}" width="40" height="40"/>`;
      }
    let men = '';
    rows.slice(0, 8).forEach((row, y) => {
      let x = 0;
      for (const c of row) {
        if (c >= '1' && c <= '8') { x += +c; continue; }
        const k = c.toLowerCase();
        if (PIECES[k] && x < 8) men += `<use class="${c === k ? 'bl' : 'wh'}" href="#pc-${k}" x="${at(x)}" y="${at(y)}" width="40" height="40"/>`;
        x++;
      }
    });
    let dark = '';
    for (let y = 0; y < 8; y++) for (let x = (y + 1) % 2; x < 8; x += 2) dark += `M${x * 40} ${y * 40}h40v40h-40z`;
    return `<svg class="bd" viewBox="0 0 320 320" role="img" aria-label="${label || 'Position'}"><rect class="lt" width="320" height="320"/><path class="dk" d="${dark}"/>${marks}${men}</svg>`;
  }

  return { sprite, svg, NAMES };
})();
