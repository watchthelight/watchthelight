// Draws every profile card as an animated SVG, in light and dark, and writes README.md.
// Edit profile/config.json, then run: node profile/render.mjs
// No dependencies: fonts and icons are vendored in profile/fonts and profile/icons.json.
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(here, 'cards');
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const icons = JSON.parse(await readFile(join(here, 'icons.json'), 'utf8'));
const font400 = (await readFile(join(here, 'fonts', 'jbm-400.woff2'))).toString('base64');
const font700 = (await readFile(join(here, 'fonts', 'jbm-700.woff2'))).toString('base64');

let data = null;
try {
  data = JSON.parse(await readFile(join(here, 'data', 'github.json'), 'utf8'));
} catch {
  data = null;
}
const SAMPLE = !data;
if (SAMPLE) data = sampleData();

// ---------- palette ----------
// Squares go from empty (0) to full (4). Dark is true black with sage greens.
const THEMES = {
  dark: {
    bg: '#000000', border: '#1A2820', text: '#E6EFE8', sub: '#8CA595', faint: '#4D6356',
    sq: ['#0C1510', '#14301F', '#215535', '#3A8656', '#79C495'], hi: '#CBF2D6', glow: '#FFFFFF',
  },
  light: {
    bg: '#F7FAF7', border: '#D3E0D6', text: '#0C1911', sub: '#56705E', faint: '#9AB1A2',
    sq: ['#E3EBE5', '#BCD9C5', '#84BA95', '#3B8857', '#1B5B36'], hi: '#0D3B20', glow: '#FFFFFF',
  },
};

const FONT_STACK = `'JBM', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
const CW = 0.6; // JetBrains Mono advance width, in em

// ---------- helpers ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => n.toLocaleString('en-US');

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if ((line + ' ' + w).length <= maxChars) line += ' ' + w;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}

// One timeline per card. Every animated element pops in at its own delay, holds, then clears.
// The resting (no animation) state is always the finished card.
class Anim {
  constructor(duration) {
    this.T = duration;
    this.buckets = new Map();
  }
  cls(delay) {
    const d = Math.max(0, Math.round(delay / 0.04));
    this.buckets.set(d, true);
    return `d${d}`;
  }
  css() {
    const T = this.T;
    // keyframe percentages: build in 0.5s, clear at ~82% of the loop
    const inP = r1((0.5 / T) * 100);
    const holdP = 80;
    const outP = r1(holdP + (0.45 / T) * 100);
    let css = `
.p,.f,.x,.w,.s{animation-duration:${T}s;animation-iteration-count:infinite;animation-fill-mode:backwards;animation-timing-function:cubic-bezier(.2,.8,.2,1)}
.p{animation-name:pop;transform-box:fill-box;transform-origin:center}
.f{animation-name:fade}
.x{animation-name:flip;transform-box:fill-box;transform-origin:center}
.w{animation-name:wipe;transform-box:fill-box;transform-origin:top}
.s{animation-name:sweep;animation-timing-function:ease-in-out}
@keyframes pop{0%{opacity:0;transform:scale(.15)}${inP}%{opacity:1;transform:scale(1)}${holdP}%{opacity:1;transform:scale(1)}${outP}%,100%{opacity:0;transform:scale(.15)}}
@keyframes fade{0%{opacity:0;transform:translateY(6px)}${inP}%{opacity:1;transform:translateY(0)}${holdP}%{opacity:1;transform:translateY(0)}${outP}%,100%{opacity:0;transform:translateY(0)}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}${r1(inP * 1.4)}%{opacity:1;transform:scaleX(1)}${holdP}%{opacity:1;transform:scaleX(1)}${outP}%,100%{opacity:0;transform:scaleX(0)}}
@keyframes wipe{0%{transform:scaleY(0)}${r1(inP * 3)}%{transform:scaleY(1)}${holdP}%{transform:scaleY(1)}${outP}%,100%{transform:scaleY(0)}}
@keyframes sweep{0%,100%{opacity:0;transform:translateX(-30%)}${r1((5 / T) * 100)}%{opacity:0;transform:translateX(-30%)}${r1((5.2 / T) * 100)}%{opacity:1}${r1((7.6 / T) * 100)}%{opacity:1}${r1((7.8 / T) * 100)}%{opacity:0;transform:translateX(130%)}}
@media (prefers-reduced-motion:reduce){.p,.f,.x,.w,.s{animation:none!important}.s{opacity:0}}
`;
    for (const d of [...this.buckets.keys()].sort((a, b) => a - b)) css += `.d${d}{animation-delay:${r1(d * 0.04)}s}`;
    return css;
  }
}

// Cards have no background or frame of their own, so they blend into the page and
// into each other. frame draws an inset tile (for things you click), crop trims empty
// space off the top and bottom.
function svgDoc(w, h, theme, anim, body, { bold = true, sample = false, frame = 0, crop = [0, 0] } = {}) {
  const t = THEMES[theme];
  const fonts =
    `@font-face{font-family:'JBM';font-weight:400;src:url(data:font/woff2;base64,${font400}) format('woff2')}` +
    (bold ? `@font-face{font-family:'JBM';font-weight:700;src:url(data:font/woff2;base64,${font700}) format('woff2')}` : '');
  const sampleTag = sample
    ? `<g><rect x="${w - 132}" y="${crop[0] + 4}" width="116" height="24" rx="2" fill="none" stroke="${t.faint}" stroke-dasharray="3 3"/><text x="${w - 74}" y="${crop[0] + 20.5}" text-anchor="middle" font-size="12" fill="${t.sub}">sample data</text></g>`
    : '';
  const [ct, cb] = crop;
  const vh = h - ct - cb;
  const tile = frame
    ? `<rect x="${frame + 0.5}" y="${frame + 0.5}" width="${w - 2 * frame - 1}" height="${h - 2 * frame - 1}" rx="4" fill="${t.bg}" stroke="${t.border}"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${vh}" viewBox="0 ${ct} ${w} ${vh}" font-family="${FONT_STACK}">
<style>${fonts}text{font-family:${FONT_STACK}}${anim ? anim.css() : ''}</style>
${tile}
${body}
${sampleTag}
</svg>`;
}

function iconPath(name, x, y, size, fill, extra = '') {
  const s = size / 24;
  if (name === 'powershell') {
    return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${fill}" stroke-width="2.2" stroke-linecap="square" ${extra}><rect x="1.5" y="3.5" width="21" height="17" rx="1"/><path d="M6 9l4 3-4 3M12 16h6"/></g>`;
  }
  if (name === 'site') {
    return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${fill}" stroke-width="2" ${extra}><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2c3 3.2 3 16.8 0 20M12 2c-3 3.2-3 16.8 0 20"/></g>`;
  }
  if (name === 'more') {
    return `<g transform="translate(${x} ${y}) scale(${s})" fill="${fill}" ${extra}><rect x="2" y="2" width="9" height="9"/><rect x="13" y="2" width="9" height="9" opacity=".55"/><rect x="2" y="13" width="9" height="9" opacity=".55"/><rect x="13" y="13" width="9" height="9" opacity=".3"/></g>`;
  }
  const ic = icons[name];
  if (!ic) return '';
  return `<path transform="translate(${x} ${y}) scale(${s})" d="${ic.path}" fill="${fill}" ${extra}/>`;
}

// ---------- 5x7 pixel font ----------
const PIX = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '10001', '11001', '10101', '10011', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10011', '10101', '10101', '10101', '11001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
};

// Returns the lit cells [col,row] of a line of text, and its width in columns.
function pixelText(str) {
  const cells = [];
  let col = 0;
  for (const ch of str.toUpperCase()) {
    if (ch === ' ') { col += 3; continue; }
    const g = PIX[ch];
    if (!g) { col += 6; continue; }
    g.forEach((row, r) => [...row].forEach((b, c) => { if (b === '1') cells.push([col + c, r]); }));
    col += 6;
  }
  return { cells, width: Math.max(0, col - 1) };
}

// ---------- header ----------
// Left: an eye made of contribution squares, with a glint of light. Right: the name, alone.
function eyeLevels(theme) {
  const N = 40;
  const grid = [];
  const rand = rng(7);
  const c = (N - 1) / 2;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const u = (i - c) / (N / 2 - 0.5);
      const v = (j - c) / (N / 2 - 0.5);
      const lid = 0.56 * Math.pow(Math.max(0, 1 - u * u), 1.15);
      const r = Math.hypot(u, v);
      const inside = Math.abs(v) < lid;
      const edge = inside && Math.abs(v) > lid - 0.085;
      const irisR = 0.43;
      let region;
      if (!inside) region = r < 1.02 && Math.abs(v) < lid + 0.2 + 0.1 * rand() ? 'halo' : 'out';
      else if (edge) region = 'lid';
      else if (r < 0.13) region = 'pupil';
      else if (r < irisR - 0.06) region = 'iris';
      else if (r < irisR) region = 'limbus';
      else region = 'sclera';
      // a glint up and left of the pupil
      const gi = Math.hypot(u + 0.11, v + 0.12);
      if (inside && gi < 0.07) region = 'glint';
      let lvl;
      const n = rand();
      if (theme === 'dark') {
        lvl = { out: 0, halo: n < 0.45 ? 1 : 0, lid: 4, sclera: n < 0.5 ? 1 : 2, limbus: 1, iris: r < 0.24 ? (n < 0.6 ? 4 : 3) : n < 0.5 ? 3 : 4, pupil: 0, glint: 'hi' }[region];
      } else {
        lvl = { out: 0, halo: n < 0.35 ? 1 : 0, lid: 4, sclera: n < 0.5 ? 0 : 1, limbus: 4, iris: r < 0.24 ? (n < 0.6 ? 2 : 3) : n < 0.5 ? 2 : 3, pupil: 4, glint: 'hi' }[region];
      }
      grid.push({ i, j, lvl, r, region });
    }
  }
  return grid;
}

function header(theme) {
  const t = THEMES[theme];
  const W = 1280, H = 420;
  const a = new Anim(12);
  let body = '';

  // eye
  const pitch = 8, size = 7, ox = 78, oy = 50;
  for (const cell of eyeLevels(theme)) {
    const fill = cell.lvl === 'hi' ? t.hi : t.sq[cell.lvl];
    const delay = 0.15 + cell.r * 1.6 + (cell.region === 'glint' ? 0.6 : 0);
    body += `<rect class="p ${a.cls(delay)}" x="${ox + cell.i * pitch}" y="${oy + cell.j * pitch}" width="${size}" height="${size}" rx="1" fill="${fill}"/>`;
  }

  // name grid
  const lines = config.nameLines.map(pixelText);
  const cols = Math.max(...lines.map((l) => l.width)) + 2;
  const rows = 7 * lines.length + (lines.length - 1) + 2;
  const p2 = Math.min(14, Math.floor(790 / cols));
  const s2 = p2 - 2;
  // the name stands alone, centred on the eye
  const nx = 476, ny = Math.round(oy + 160 - (rows * p2) / 2);
  const lit = new Set();
  lines.forEach((l, li) => l.cells.forEach(([c, r]) => lit.add(`${c + 1},${r + 1 + li * 8}`)));
  const rand = rng(42);
  let bg = '', fg = '', clip = '';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = nx + c * p2, y = ny + r * p2;
      const n = rand();
      const lvl = n < 0.72 ? 0 : n < 0.95 ? 1 : 2;
      const d0 = 0.05 + rand() * 1.2;
      if (!lit.has(`${c},${r}`)) bg += `<rect class="p ${a.cls(d0)}" x="${x}" y="${y}" width="${s2}" height="${s2}" rx="1" fill="${t.sq[lvl]}"/>`;
      else {
        fg += `<rect class="p ${a.cls(1.7 + c * 0.045 + r * 0.01)}" x="${x}" y="${y}" width="${s2}" height="${s2}" rx="1" fill="${t.sq[4]}"/>`;
        clip += `<rect x="${x}" y="${y}" width="${s2}" height="${s2}"/>`;
      }
    }
  }
  const gw = cols * p2, gh = rows * p2;
  body += `<g>${bg}</g><g>${fg}</g>`;
  body += `<defs><clipPath id="nameclip">${clip}</clipPath><linearGradient id="sweep" x1="0" x2="1"><stop offset="0" stop-color="${t.glow}" stop-opacity="0"/><stop offset=".5" stop-color="${t.glow}" stop-opacity="${theme === 'dark' ? 0.75 : 0.55}"/><stop offset="1" stop-color="${t.glow}" stop-opacity="0"/></linearGradient></defs>`;
  body += `<g clip-path="url(#nameclip)"><rect class="s" x="${nx}" y="${ny}" width="${Math.round(gw * 0.35)}" height="${gh}" fill="url(#sweep)" opacity="0"/></g>`;

  return svgDoc(W, H, theme, a, body, { crop: [38, 39] });
}

// ---------- about: git log --graph ----------
function about(theme) {
  const t = THEMES[theme];
  const items = config.about;
  const W = 1280, rowH = 44, top = 78;
  const H = top + items.length * rowH + 30;
  const a = new Anim(12);
  let body = cardTitle(t, a, 'git log --oneline --graph');
  const gx = 56;
  const lineTop = top - 6, lineBottom = top + (items.length - 1) * rowH;
  body += `<rect class="w ${a.cls(0.2)}" x="${gx - 1.5}" y="${lineTop}" width="3" height="${lineBottom - lineTop}" fill="${t.sq[2]}"/>`;
  items.forEach((it, i) => {
    const y = top + i * rowH;
    const d = 0.35 + i * 0.32;
    const hash = createHash('sha1').update(it.message).digest('hex').slice(0, 7);
    body += `<rect class="p ${a.cls(d)}" x="${gx - 7}" y="${y - 7}" width="14" height="14" rx="1" fill="${i === 0 ? t.sq[4] : t.sq[3]}"/>`;
    let x = gx + 30;
    let row = `<text x="${x}" y="${y + 6}" font-size="18"><tspan fill="${t.sq[4]}">${hash}</tspan>`;
    if (i === 0) row += `<tspan fill="${t.sub}"> (</tspan><tspan fill="${t.hi}" font-weight="700">HEAD -&gt; main</tspan><tspan fill="${t.sub}">)</tspan>`;
    row += `<tspan fill="${t.text}"> ${esc(it.message)}</tspan></text>`;
    body += `<g class="f ${a.cls(d + 0.1)}">${row}`;
    if (it.date) body += `<text x="${W - 40}" y="${y + 6}" font-size="15" text-anchor="end" fill="${t.faint}">${esc(it.date)}</text>`;
    body += `</g>`;
  });
  return svgDoc(W, H, theme, a, body, { crop: [20, 52] });
}

function cardTitle(t, a, cmd, x = 40, y = 44) {
  return `<g class="f ${a.cls(0)}"><text x="${x}" y="${y}" font-size="16"><tspan fill="${t.sq[4]}" font-weight="700">$</tspan><tspan fill="${t.sub}"> ${esc(cmd)}</tspan></text></g>`;
}

// ---------- stack ----------
function stack(theme) {
  const t = THEMES[theme];
  const items = config.stack.slice(0, 16);
  const perRow = 8, tw = 140, th = 116, gap = 10;
  const rows = Math.ceil(items.length / perRow);
  const W = 1280;
  const gridW = perRow * tw + (perRow - 1) * gap;
  const ox = (W - gridW) / 2, oy = 70;
  const H = oy + rows * th + (rows - 1) * gap + 34;
  const a = new Anim(12);
  let body = cardTitle(t, a, 'ls ~/stack');
  items.forEach((it, k) => {
    const c = k % perRow, r = Math.floor(k / perRow);
    const x = ox + c * (tw + gap), y = oy + r * (th + gap);
    const d = 0.25 + k * 0.11;
    body += `<g class="x ${a.cls(d)}">`;
    body += `<rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="3" fill="${t.sq[0]}" stroke="${t.border}"/>`;
    body += `<rect x="${x}" y="${y}" width="6" height="6" fill="${t.sq[3]}"/>`;
    body += iconPath(it.icon, x + tw / 2 - 20, y + 22, 40, t.text);
    body += `<text x="${x + tw / 2}" y="${y + th - 18}" font-size="14" text-anchor="middle" fill="${t.sub}">${esc(it.name)}</text>`;
    body += `</g>`;
  });
  return svgDoc(W, H, theme, a, body, { bold: true, crop: [20, 21] });
}

// ---------- stats ----------
const HALF_H = 380;
function stats(theme) {
  const t = THEMES[theme];
  const s = data.stats;
  const withOrgs = s.orgs && s.orgs.length ? config.orgsNote || 'incl. orgs' : 'own repos';
  const items = [
    ['commits', s.commits, s.commitsPrivate === false ? 'public, 1 yr' : 'past year'],
    ['PRs', s.prs, 'all time'],
    ['issues', s.issues, 'all time'],
    ['stars', s.stars, withOrgs],
    ['repos', s.repos, withOrgs],
  ];
  const W = 630, H = HALF_H;
  const a = new Anim(12);
  let body = cardTitle(t, a, 'git stats');
  const base = H - 60, block = 16, bgap = 3, colW = 96;
  const ox = (W - items.length * colW) / 2;
  const maxLog = Math.max(...items.map(([, n]) => Math.log10(n + 1)), 1);
  const maxBlocks = 12;
  items.forEach(([label, n, note], i) => {
    const cx = ox + i * colW + colW / 2;
    const blocks = Math.max(1, Math.round((Math.log10(n + 1) / maxLog) * maxBlocks));
    for (let b = 0; b < blocks; b++) {
      const lvl = b >= blocks - 2 ? 4 : b >= blocks / 2 ? 3 : 2;
      const y = base - (b + 1) * (block + bgap);
      body += `<rect class="p ${a.cls(0.3 + i * 0.25 + b * 0.07)}" x="${cx - 20}" y="${y}" width="40" height="${block}" rx="1" fill="${t.sq[lvl]}"/>`;
    }
    const topY = base - blocks * (block + bgap) - 14;
    body += `<text class="f ${a.cls(0.4 + i * 0.25 + blocks * 0.07)}" x="${cx}" y="${topY}" font-size="22" font-weight="700" text-anchor="middle" fill="${t.text}">${fmt(n)}</text>`;
    body += `<text x="${cx}" y="${base + 26}" font-size="14" text-anchor="middle" fill="${t.sub}">${label}</text>`;
    if (note) body += `<text x="${cx}" y="${base + 44}" font-size="12" text-anchor="middle" fill="${t.faint}">${note}</text>`;
  });
  body += `<rect x="${ox}" y="${base}" width="${items.length * colW}" height="1" fill="${t.border}"/>`;
  return svgDoc(W, H, theme, a, body, { sample: SAMPLE, crop: [20, 0] });
}

// ---------- languages ----------
function languages(theme) {
  const t = THEMES[theme];
  const total = data.languages.reduce((s, l) => s + l.size, 0) || 1;
  const top = data.languages.slice(0, 5).map((l) => ({ name: l.name, pct: (l.size / total) * 100 }));
  const rest = Math.max(0, 100 - top.reduce((s, l) => s + l.pct, 0));
  // whole squares that add up to 100
  const entries = [...top];
  if (rest > 0.5) entries.push({ name: 'other', pct: rest });
  let counts = entries.map((e) => Math.floor(e.pct));
  let left = 100 - counts.reduce((s, n) => s + n, 0);
  entries.map((e, i) => [e.pct - Math.floor(e.pct), i]).sort((x, y) => y[0] - x[0]).forEach(([, i]) => { if (left > 0) { counts[i]++; left--; } });
  const shades = [t.hi, t.sq[4], t.sq[3], t.sq[2], t.sq[1], t.faint];
  const W = 630, H = HALF_H;
  const a = new Anim(12);
  let body = cardTitle(t, a, 'languages --top');
  const cell = 24, gap = 4, ox = 40, oy = 74;
  let k = 0;
  entries.forEach((e, ei) => {
    for (let n = 0; n < counts[ei]; n++, k++) {
      const c = k % 10, r = Math.floor(k / 10);
      body += `<rect class="p ${a.cls(0.3 + k * 0.022)}" x="${ox + c * (cell + gap)}" y="${oy + r * (cell + gap)}" width="${cell}" height="${cell}" rx="1.5" fill="${e.name === 'other' ? t.border : shades[ei]}"/>`;
    }
  });
  const lx = ox + 10 * (cell + gap) + 30;
  entries.forEach((e, ei) => {
    const y = oy + 14 + ei * 44;
    const d = 0.5 + ei * 0.18;
    body += `<g class="f ${a.cls(d)}"><rect x="${lx}" y="${y - 12}" width="14" height="14" rx="1" fill="${e.name === 'other' ? t.border : shades[ei]}"/>`;
    body += `<text x="${lx + 26}" y="${y}" font-size="16" fill="${t.text}">${esc(e.name)}</text>`;
    body += `<text x="${W - 36}" y="${y}" font-size="16" text-anchor="end" fill="${t.sub}">${counts[ei]}%</text></g>`;
  });
  return svgDoc(W, H, theme, a, body, { sample: SAMPLE, crop: [20, 0] });
}

// ---------- streak ----------
function streaks(days) {
  let longest = { len: 0, start: null, end: null }, run = 0, runStart = null;
  days.forEach((d) => {
    if (d.count > 0) {
      if (run === 0) runStart = d.date;
      run++;
      if (run > longest.len) longest = { len: run, start: runStart, end: d.date };
    } else run = 0;
  });
  // current streak counts back from today, or yesterday when today is still empty
  let current = 0, curStart = null, curEnd = null, i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  if (i >= 0 && days[i].count > 0) curEnd = days[i].date;
  for (; i >= 0 && days[i].count > 0; i--) { current++; curStart = days[i].date; }
  return { longest, current, curStart, curEnd };
}
const shortDate = (iso) => (iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');

function streak(theme) {
  const t = THEMES[theme];
  const days = data.calendar.days;
  const st = streaks(days);
  const W = 1280, H = 250;
  const a = new Anim(13);
  let body = cardTitle(t, a, 'git log --since="1 year ago"');
  const pitch = 14, size = 12, ox = 40, oy = 74;
  const first = new Date(days[0].date + 'T00:00:00Z').getUTCDay();
  const inLongest = new Set();
  if (st.longest.len) {
    let on = false;
    for (const d of days) { if (d.date === st.longest.start) on = true; if (on) inLongest.add(d.date); if (d.date === st.longest.end) break; }
  }
  let li = 0;
  const L = Math.max(1, inLongest.size);
  days.forEach((d, idx) => {
    const k = idx + first;
    const c = Math.floor(k / 7), r = k % 7;
    const x = ox + c * pitch, y = oy + r * pitch;
    body += `<rect class="p ${a.cls(0.1 + c * 0.03 + r * 0.01)}" x="${x}" y="${y}" width="${size}" height="${size}" rx="1.5" fill="${t.sq[d.level]}"/>`;
    if (inLongest.has(d.date)) {
      body += `<rect class="p ${a.cls(2.2 + (li / L) * 2.6)}" x="${x}" y="${y}" width="${size}" height="${size}" rx="1.5" fill="${t.hi}"/>`;
      li++;
    }
  });
  const px = 860;
  const stat = (y, d, big, label, note) =>
    `<g class="f ${a.cls(d)}"><text x="${px}" y="${y}" font-size="30" font-weight="700" fill="${t.text}">${big}</text><text x="${px + 150}" y="${y - 4}" font-size="15" fill="${t.sub}">${label}</text>${note ? `<text x="${px + 150}" y="${y + 16}" font-size="12" fill="${t.faint}">${note}</text>` : ''}</g>`;
  body += stat(oy + 22, 0.8, fmt(data.calendar.total), 'contributions', 'past year');
  body += stat(oy + 76, 1.2, `${st.current}d`, 'current streak', st.current ? `${shortDate(st.curStart)} to ${shortDate(st.curEnd)}` : '');
  body += stat(oy + 130, 4.9, `${st.longest.len}d`, 'longest streak', st.longest.len ? `${shortDate(st.longest.start)} to ${shortDate(st.longest.end)}` : '');
  body += `<rect x="${px - 30}" y="${oy}" width="1" height="${7 * pitch}" fill="${t.border}"/>`;
  return svgDoc(W, H, theme, a, body, { sample: SAMPLE, crop: [20, 15] });
}

// ---------- section heading ----------
function heading(theme, cmd, note = '') {
  const t = THEMES[theme];
  const W = 1280, H = 76;
  const a = new Anim(12);
  let body = cardTitle(t, a, cmd, 40, 46);
  const n = 24;
  for (let i = 0; i < n; i++) {
    const lvl = [1, 2, 3, 4][Math.min(3, Math.floor((i / n) * 4))];
    body += `<rect class="p ${a.cls(0.2 + i * 0.04)}" x="${W - 40 - (n - i) * 14}" y="31" width="12" height="12" rx="1" fill="${t.sq[lvl]}"/>`;
  }
  if (note) body += `<text x="${W - 40 - n * 14 - 20}" y="46" font-size="14" text-anchor="end" fill="${t.faint}">${esc(note)}</text>`;
  return svgDoc(W, H, theme, a, body, { bold: true, crop: [19, 14] });
}

// ---------- project ----------
const LANG_COLORS = { Rust: '#dea584', Go: '#00ADD8', Python: '#3572A5', TypeScript: '#3178c6', Java: '#b07219', JavaScript: '#f1e05a', 'C++': '#f34b7d', C: '#555555', Swift: '#F05138', Zig: '#ec915c' };
function project(theme, p, idx) {
  const t = THEMES[theme];
  const W = 630, H = 190;
  const a = new Anim(12);
  let body = '';
  // corner motif: a tiny contribution strip seeded by the name
  const rand = rng(idx * 131 + 7);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) {
    const n = rand();
    body += `<rect class="p ${a.cls(0.1 + i * 0.05 + j * 0.03)}" x="${W - 40 - (8 - i) * 12}" y="${26 + j * 12}" width="10" height="10" rx="1" fill="${t.sq[n < 0.3 ? 1 : n < 0.6 ? 2 : n < 0.85 ? 3 : 4]}"/>`;
  }
  body += `<g class="f ${a.cls(0.15)}"><text x="36" y="52" font-size="26" font-weight="700" fill="${t.text}">${esc(p.name)}</text>`;
  body += `<text x="${36 + p.name.length * 26 * CW + 12}" y="52" font-size="20" fill="${t.sq[4]}">-&gt;</text></g>`;
  const lines = wrap(p.description, 60).slice(0, 2);
  lines.forEach((l, i) => { body += `<text class="f ${a.cls(0.35 + i * 0.1)}" x="36" y="${90 + i * 24}" font-size="16" fill="${t.sub}">${esc(l)}</text>`; });
  const by = H - 34;
  body += `<g class="f ${a.cls(0.7)}"><rect x="36" y="${by - 11}" width="12" height="12" rx="1" fill="${LANG_COLORS[p.language] || t.sq[3]}"/><text x="56" y="${by}" font-size="14" fill="${t.text}">${esc(p.language)}</text></g>`;
  let x = 56 + p.language.length * 14 * CW + 24;
  p.tags.forEach((tag, i) => {
    const w = tag.length * 13 * CW + 18;
    body += `<g class="p ${a.cls(0.85 + i * 0.12)}"><rect x="${x}" y="${by - 16}" width="${w}" height="22" rx="2" fill="${t.sq[1]}"/><text x="${x + w / 2}" y="${by - 1}" font-size="13" text-anchor="middle" fill="${theme === 'dark' ? t.sq[4] : t.sq[4]}">${esc(tag)}</text></g>`;
    x += w + 8;
  });
  return svgDoc(W, H, theme, a, body, { frame: 6 });
}

// ---------- link button ----------
function button(theme, l, idx) {
  const t = THEMES[theme];
  const W = 300, H = 64;
  const a = new Anim(12);
  let body = '';
  body += `<g class="x ${a.cls(0.2 + (idx % 4) * 0.12)}">`;
  body += iconPath(l.icon, 22, 20, 24, t.text);
  body += `<text x="60" y="38" font-size="17" fill="${t.text}">${esc(l.name)}</text>`;
  body += `<rect x="${W - 26}" y="${H / 2 - 4}" width="8" height="8" fill="${t.sq[4]}"/>`;
  body += `</g>`;
  return svgDoc(W, H, theme, a, body, { bold: false, frame: 5 });
}

// ---------- footer ----------
function footer(theme) {
  const t = THEMES[theme];
  const W = 1280, H = 150;
  const a = new Anim(12);
  let body = cardTitle(t, a, 'git push origin main');
  const n = 48, p = 24, ox = 40, oy = 66;
  for (let i = 0; i < n; i++) {
    const lvl = i < n * 0.25 ? 2 : i < n * 0.6 ? 3 : 4;
    body += `<rect class="p ${a.cls(0.5 + i * 0.05)}" x="${ox + i * p}" y="${oy}" width="${p - 4}" height="20" rx="1" fill="${t.sq[lvl]}"/>`;
  }
  body += `<g class="f ${a.cls(0.5 + n * 0.05 + 0.2)}"><text x="40" y="${oy + 54}" font-size="16" fill="${t.sub}">Everything up-to-date.</text>`;
  body += `<text x="${W - 40}" y="${oy + 54}" font-size="13" text-anchor="end" fill="${t.faint}">${SAMPLE ? 'sample data' : 'cards drawn ' + new Date(data.fetchedAt).toISOString().slice(0, 10)}</text></g>`;
  return svgDoc(W, H, theme, a, body, { bold: true, crop: [20, 14] });
}

// ---------- sample data ----------
function sampleData() {
  const rand = rng(2026);
  const days = [];
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 364);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  let total = 0;
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const n = rand();
    const count = n < 0.35 ? 0 : Math.floor(n * n * 18);
    const level = count === 0 ? 0 : count < 3 ? 1 : count < 7 ? 2 : count < 11 ? 3 : 4;
    total += count;
    days.push({ date: d.toISOString().slice(0, 10), count, level });
  }
  // a visible run, so the streak animation has something to show
  for (let i = 140; i < 172 && i < days.length; i++) if (days[i].count === 0) { days[i].count = 2; days[i].level = 1; }
  return {
    fetchedAt: new Date().toISOString(),
    login: config.username,
    stats: { commits: 1840, prs: 96, issues: 41, stars: 58, repos: 64, followers: 0 },
    languages: [
      { name: 'Rust', size: 420 }, { name: 'TypeScript', size: 260 }, { name: 'Python', size: 150 },
      { name: 'Go', size: 90 }, { name: 'Java', size: 50 }, { name: 'Shell', size: 30 },
    ],
    calendar: { total, days },
  };
}

// ---------- README ----------
function pic(name, alt, width, href) {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><source media="(prefers-color-scheme: light)" srcset="profile/cards/${name}-light.svg"><img src="profile/cards/${name}-dark.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

// One HTML block with no blank lines and no spaces between images, so GitHub adds no
// paragraph gaps and the cards sit edge to edge.
function readme() {
  const rows = [];
  rows.push(pic('header', config.nameLines.join(' '), '100%'));
  rows.push(pic('about', `git log: ${config.about.map((x) => x.message).join('; ')}`, '100%'));
  rows.push(pic('stack', `Stack: ${config.stack.map((x) => x.name).join(', ')}`, '100%'));
  rows.push(pic('stats', 'GitHub stats: commits, pull requests, issues, stars and repos', '50%') + pic('languages', 'Top languages by code size', '50%'));
  rows.push(pic('streak', 'Contributions over the past year with current and longest streak', '100%'));
  rows.push(pic('projects', 'Projects', '100%'));
  for (let i = 0; i < config.projects.length; i += 2) {
    rows.push(config.projects.slice(i, i + 2).map((p, k) => pic(`project-${i + k + 1}`, `${p.name}: ${p.description}`, '50%', p.url)).join(''));
  }
  if (config.music) {
    rows.push(pic('music', config.music.heading, '100%'));
    rows.push(config.music.embeds.map((m) => `<a href="${esc(m.url)}"><img src="${esc(m.img)}" height="180" alt="${esc(m.alt)}"></a>`).join(' '));
  }
  rows.push(pic('links', 'Links', '100%'));
  for (let i = 0; i < config.links.length; i += 4) {
    rows.push(config.links.slice(i, i + 4).map((l, k) => pic(`link-${i + k + 1}`, l.name, '25%', l.url)).join(''));
  }
  if (config.support?.length) {
    rows.push(pic('support', 'Support', '100%'));
    rows.push(config.support.map((l, k) => pic(`support-${k + 1}`, l.name, '25%', l.url)).join(''));
  }
  rows.push(pic('footer', 'git push origin main: Everything up-to-date', '100%'));
  return [
    '<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->',
    `<div align="center">${rows.join('<br>')}</div>`,
    '',
  ].join('\n');
}

// ---------- write ----------
await mkdir(outDir, { recursive: true });
for (const f of await readdir(outDir)) if (f.endsWith('.svg')) await rm(join(outDir, f));
const out = [];
for (const theme of ['light', 'dark']) {
  const put = (name, svg) => out.push([`${name}-${theme}.svg`, svg]);
  put('header', header(theme));
  put('about', about(theme));
  put('stack', stack(theme));
  put('stats', stats(theme));
  put('languages', languages(theme));
  put('streak', streak(theme));
  put('projects', heading(theme, 'ls ~/projects', 'click a card to open it'));
  config.projects.forEach((p, i) => put(`project-${i + 1}`, project(theme, p, i)));
  if (config.music) put('music', heading(theme, `cat ~/${config.music.heading.replace(/\s+/g, '-')}`));
  put('links', heading(theme, 'open ~/links'));
  config.links.forEach((l, i) => put(`link-${i + 1}`, button(theme, l, i)));
  if (config.support?.length) {
    put('support', heading(theme, 'support --if-you-want'));
    config.support.forEach((l, i) => put(`support-${i + 1}`, button(theme, l, i)));
  }
  put('footer', footer(theme));
}
for (const [name, svg] of out) await writeFile(join(outDir, name), svg);
await writeFile(join(root, 'README.md'), readme());
console.log(`render: wrote ${out.length} cards${SAMPLE ? ' (sample data)' : ''} and README.md`);
