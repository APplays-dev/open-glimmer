/**
 * Open Glimmer — Open Graph card generator (dev tool).
 *
 * Builds assets/og.png (1200x630) and one fallback card per category
 * (assets/og-<category>.png). Pure SVG rendered with @resvg/resvg-js, so it
 * needs no browser and no system fonts.
 *
 * Usage:
 *   npm i @resvg/resvg-js
 *   node tools/make_og.mjs
 */
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = join(ROOT, 'tools/fonts');
const land = JSON.parse(readFileSync(join(ROOT, 'assets/land-dots.json'), 'utf8'));
const storiesPath = join(ROOT, 'data/stories.json');
const data = existsSync(storiesPath) ? JSON.parse(readFileSync(storiesPath, 'utf8')) : { stories: [], categories: [] };

const CATEGORIES = data.categories && data.categories.length ? data.categories : [
  { id: 'kindness', name: 'Kindness', color: '#FF9273' },
  { id: 'breakthroughs', name: 'Breakthroughs', color: '#82C7FF' },
  { id: 'planet', name: 'Planet', color: '#7FE0BE' },
  { id: 'community', name: 'Community', color: '#FFCF7A' },
  { id: 'creatures', name: 'Creatures', color: '#C9A8FF' },
  { id: 'culture', name: 'Culture & Joy', color: '#FF9EB8' }
];
const CAT_ICONS = {
  kindness: '<path d="M12 20.2s-7.2-4.4-7.2-9.8A4.1 4.1 0 0 1 12 7.7a4.1 4.1 0 0 1 7.2 2.7c0 5.4-7.2 9.8-7.2 9.8Z"/><path d="M9.3 12.1c.2 1.4 1.3 2.4 2.7 2.6"/>',
  breakthroughs: '<path d="M9.2 18h5.6M10.2 21h3.6M12 3a6.2 6.2 0 0 0-3.7 11.2c.7.5 1.1 1.2 1.1 2.1h5.2c0-.9.4-1.6 1.1-2.1A6.2 6.2 0 0 0 12 3Z"/><path d="M12 9.4v3.4M10.3 11.1h3.4"/>',
  planet: '<path d="M5 19c0-8.2 5-13.2 14.2-13.2C19.2 15 14.2 20 5 19Z"/><path d="M5 19c3-5.2 6.4-8.4 10.6-10.4"/>',
  community: '<circle cx="9" cy="8.2" r="3"/><circle cx="17" cy="9.4" r="2.3"/><path d="M3.4 19.2c.5-3.3 2.7-5.2 5.6-5.2s5.1 1.9 5.6 5.2"/><path d="M15.2 14.3c2.6.1 4.6 1.8 5.2 4.5"/>',
  creatures: '<circle cx="7" cy="9.2" r="1.8"/><circle cx="11" cy="6.6" r="1.8"/><circle cx="15.4" cy="7.4" r="1.8"/><circle cx="18.2" cy="10.8" r="1.5"/><path d="M12.6 11.6c-3 0-6 2.7-6 5.4 0 1.6 1.3 2.4 2.8 2.1 1.1-.2 2.1-.6 3.2-.6s2.1.4 3.2.6c1.5.3 2.8-.5 2.8-2.1 0-2.7-3-5.4-6-5.4Z"/>',
  culture: '<path d="M9 17.6V6l10-2v11.6"/><circle cx="6.4" cy="17.8" r="2.6"/><circle cx="16.4" cy="15.8" r="2.6"/>',
  all: '<path d="M12 3c.7 5 3 7.3 8 8-5 .7-7.3 3-8 8-.7-5-3-7.3-8-8 5-.7 7.3-3 8-8Z"/><circle cx="19" cy="19" r="1.6"/>'
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function project(lat, lon, yaw, tilt, cx, cy, R) {
  const la = lat * Math.PI / 180, lo = lon * Math.PI / 180, cl = Math.cos(la);
  const x = cl * Math.sin(lo), y = Math.sin(la), z = cl * Math.cos(lo);
  const sy = Math.sin(yaw), cyw = Math.cos(yaw), st = Math.sin(tilt), ct = Math.cos(tilt);
  const x1 = x * cyw + z * sy, z0 = z * cyw - x * sy;
  const y1 = y * ct - z0 * st, z1 = y * st + z0 * ct;
  return [cx + R * x1, cy - R * y1, z1];
}

function pickMarkers() {
  const counts = new Map();
  for (const s of data.stories || []) {
    if (!s.location) continue;
    const k = s.location.code;
    if (!counts.has(k)) counts.set(k, { lat: s.location.lat, lon: s.location.lon, count: 0 });
    counts.get(k).count++;
  }
  const top = Array.from(counts.values()).sort((a, b) => b.count - a.count).slice(0, 12);
  const list = top.length ? top : [
    { lat: 38, lon: -97, count: 9 }, { lat: 54, lon: -2, count: 8 }, { lat: 20, lon: 77, count: 7 }, { lat: 1, lon: 38, count: 5 },
    { lat: -10, lon: -53, count: 4 }, { lat: 9, lon: 8, count: 3 }, { lat: -25, lon: 134, count: 4 }, { lat: 36, lon: 138, count: 3 }
  ];
  return list.map((m, i) => ({ ...m, big: i < 3 }));
}

function globe({ cx, cy, R, yaw, tilt, accent, markers }) {
  let dots = '';
  for (const [lat, lon] of land.dots) {
    const [x, y, z] = project(lat, lon, yaw, tilt, cx, cy, R);
    if (z <= 0.02) continue;
    const r = (0.6 + 1.0 * z) * (R / 212);
    const o = (0.18 + 0.7 * z).toFixed(2);
    dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="#FFD9A6" opacity="${o}"/>`;
  }
  let marks = '';
  for (const m of markers) {
    const [x, y, z] = project(m.lat, m.lon, yaw, tilt, cx, cy, R);
    if (z <= 0.1) continue;
    const big = m.big ? 1.3 : 1;
    const X = x.toFixed(1), Y = y.toFixed(1);
    marks += `<circle cx="${X}" cy="${Y}" r="${(27 * big).toFixed(1)}" fill="${accent}" opacity="0.15"/>`
      + `<circle cx="${X}" cy="${Y}" r="${(13 * big).toFixed(1)}" fill="${accent}" opacity="0.28"/>`
      + `<circle cx="${X}" cy="${Y}" r="${(13 * big + 9).toFixed(1)}" fill="none" stroke="${accent}" stroke-opacity="0.5" stroke-width="2"/>`
      + `<circle cx="${X}" cy="${Y}" r="${(6.2 * big).toFixed(1)}" fill="#FFF6E3" stroke="#FFA94D" stroke-width="2.5"/>`;
  }
  return `
  <defs>
    <radialGradient id="halo" cx="50%" cy="50%" r="50%">
      <stop offset="52%" stop-color="${accent}" stop-opacity="0.28"/>
      <stop offset="76%" stop-color="${accent}" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="ocean" cx="36%" cy="32%" r="78%">
      <stop offset="0" stop-color="#2B4292"/>
      <stop offset="0.42" stop-color="#15235B"/>
      <stop offset="0.8" stop-color="#0A1132"/>
      <stop offset="1" stop-color="#05091C"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFE2B0" stop-opacity="0.85"/>
      <stop offset="0.5" stop-color="#FFE2B0" stop-opacity="0.06"/>
      <stop offset="1" stop-color="#8FB4FF" stop-opacity="0.5"/>
    </linearGradient>
    <clipPath id="ball"><circle cx="${cx}" cy="${cy}" r="${R}"/></clipPath>
  </defs>
  <circle cx="${cx}" cy="${cy}" r="${R * 1.45}" fill="url(#halo)"/>
  <circle cx="${cx}" cy="${cy}" r="${R}" fill="url(#ocean)"/>
  <g clip-path="url(#ball)">
    <g opacity="0.5">${[0, 30, 60, 90, 120, 150].map((lat) => {
      let d = '';
      for (let lon = -180; lon <= 180; lon += 6) {
        const [x, y, z] = project(lat, lon, yaw, tilt, cx, cy, R);
        if (z > 0.02) d += (d && z > 0.02 ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
      }
      return `<path d="${d}" fill="none" stroke="#ffffff" stroke-opacity="0.045" stroke-width="1"/>`;
    }).join('')}</g>
    ${dots}${marks}
  </g>
  <circle cx="${cx}" cy="${cy}" r="${R - 1}" fill="none" stroke="url(#rim)" stroke-width="2.5"/>`;
}

function stars() {
  let s = ''; let seed = 11;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 110; i++) {
    const x = (rnd() * 1200).toFixed(0), y = (rnd() * 630).toFixed(0), r = (0.5 + rnd() * 1.4).toFixed(1), o = (0.12 + rnd() * 0.5).toFixed(2);
    const warm = rnd() > 0.6 ? '#FFE2B5' : '#FFFFFF';
    s += `<circle cx="${x}" cy="${y}" r="${r}" fill="${warm}" opacity="${o}"/>`;
  }
  return s;
}

function cardSVG(kind, cat) {
  const isCat = kind === 'category';
  const accent = isCat ? cat.color : '#FFD27D';
  const markers = pickMarkers();
  const gx = 928, gy = 312, gr = 212, yaw = -0.22, tilt = 0.33;
  const pillW = 372;
  const H1 = isCat
    ? [[238, 'Good things are', '#FBF5EA', 'normal', 'Fraunces', 600], [322, 'happening.', '#FBF5EA', 'normal', 'Fraunces', 600], [408, cat.name + '.', accent, 'italic', 'Fraunces', 600]]
    : [[238, 'Good things are', '#FBF5EA', 'normal', 'Fraunces', 600], [322, 'happening.', '#FBF5EA', 'normal', 'Fraunces', 600], [408, 'Everywhere.', 'url(#goldText)', 'italic', 'Fraunces', 600]];
  const sub = isCat
    ? ['Real, sourced good news from around the world — lit up on a living atlas.', 'Every story links to the newsroom that reported it.']
    : ['Real, sourced good news from around the world — lit up on a living atlas.', 'No doom. No bait. Just proof that people are awesome.'];
  const iconFor = isCat ? (CAT_ICONS[cat.id] || CAT_ICONS.all) : CAT_ICONS.all;

  const fonts = [
    'fraunceslatin-600-normal.ttf', 'fraunceslatin-600-italic.ttf', 'fraunceslatin-500-italic.ttf',
    'interlatin-400-normal.ttf', 'interlatin-500-normal.ttf', 'interlatin-600-normal.ttf', 'interlatin-700-normal.ttf'
  ].map((f) => join(FONTS, f)).filter((f) => existsSync(f));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#070B1E"/><stop offset="0.5" stop-color="#0A1029"/><stop offset="1" stop-color="#130F30"/></linearGradient>
    <radialGradient id="g1" cx="0.86" cy="0.32" r="0.62"><stop offset="0" stop-color="${accent}" stop-opacity="0.30"/><stop offset="0.55" stop-color="${accent}" stop-opacity="0.06"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
    <radialGradient id="g2" cx="0.02" cy="0.0" r="0.55"><stop offset="0" stop-color="#7C68FF" stop-opacity="0.30"/><stop offset="0.6" stop-color="#7C68FF" stop-opacity="0.05"/><stop offset="1" stop-color="#7C68FF" stop-opacity="0"/></radialGradient>
    <radialGradient id="g3" cx="0.45" cy="1.12" r="0.5"><stop offset="0" stop-color="#50DCBE" stop-opacity="0.16"/><stop offset="1" stop-color="#50DCBE" stop-opacity="0"/></radialGradient>
    <linearGradient id="goldText" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FFEBC0"/><stop offset="0.45" stop-color="#FFC670"/><stop offset="1" stop-color="#FF9A64"/></linearGradient>
    <linearGradient id="pillFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFD27D" stop-opacity="0.18"/><stop offset="1" stop-color="#FFD27D" stop-opacity="0.08"/></linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#g1)"/>
  <rect width="1200" height="630" fill="url(#g2)"/>
  <rect width="1200" height="630" fill="url(#g3)"/>
  ${stars()}

  <!-- globe -->
  ${globe({ cx: gx, cy: gy, R: gr, yaw, tilt, accent, markers })}

  <!-- brand -->
  <g transform="translate(64,50) scale(1.06)">
    <path d="M16 2c.9 6.9 4.2 10.2 11 11-6.8.9-10.1 4.2-11 11-.9-6.8-4.2-10.1-11-11 6.8-.8 10.1-4.1 11-11Z" fill="#FFD27D"/>
    <circle cx="25.5" cy="24.5" r="2.2" fill="#FFD27D" opacity="0.8"/>
  </g>
  <text x="108" y="82" font-family="Fraunces" font-weight="600" font-size="31" fill="#F8F2E7" letter-spacing="-0.3">Open Glimmer</text>

  <!-- kicker -->
  <text x="64" y="150" font-family="Inter" font-weight="700" font-size="17" letter-spacing="3.2" fill="${accent}">${esc(isCat ? 'OPEN GLIMMER · ' + cat.name.toUpperCase() + ' EDITION' : 'A LIVING ATLAS OF GOOD NEWS')}</text>

  <!-- headline -->
  ${H1.map(([y, text, fill, style]) => `<text x="62" y="${y}" font-family="Fraunces" font-weight="600" font-style="${style}" font-size="86" letter-spacing="-2.2" fill="${fill}">${esc(text)}</text>`).join('\n  ')}

  <!-- sub -->
  <text x="64" y="458" font-family="Inter" font-weight="400" font-size="21.5" fill="#C6CBE3">${esc(sub[0])}</text>
  <text x="64" y="490" font-family="Inter" font-weight="400" font-size="21.5" fill="#C6CBE3">${esc(sub[1])}</text>

  <!-- bottom badge row -->
  <rect x="64" y="524" width="84" height="84" rx="24" fill="${accent}" fill-opacity="0.13" stroke="${accent}" stroke-opacity="0.45" stroke-width="1.5"/>
  <g transform="translate(78,538) scale(2.35)" fill="none" stroke="${accent}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">${iconFor}</g>

  <rect x="168" y="524" width="${pillW}" height="46" rx="23" fill="url(#pillFill)" stroke="#FFD27D" stroke-opacity="0.6" stroke-width="1.5"/>
  <path d="M195 536c.5 3.5 2.1 5.1 5.6 5.6-3.5.5-5.1 2.1-5.6 5.6-.5-3.5-2.1-5.1-5.6-5.6 3.5-.5 5.1-2.1 5.6-5.6Z" fill="#FFD27D"/>
  <text x="210" y="555" font-family="Inter" font-weight="600" font-size="20" fill="#FFE4B0">Built for poidh bounty #1627</text>
  <text x="170" y="600" font-family="Inter" font-weight="500" font-size="17.5" fill="#9AA2C4">applays-dev.github.io/open-glimmer  ·  poidh.xyz/base/bounty/1627</text>

  <text x="1150" y="600" text-anchor="end" font-family="Inter" font-weight="600" font-size="13.5" letter-spacing="2.2" fill="#8A92B6">GOOD NEWS ONLY · ${
    isCat ? esc(cat.name.toUpperCase()) : 'NO DOOM, NO BAIT'
  }</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' }
  });
  return resvg.render().asPng();
}

writeFileSync(join(ROOT, 'assets/og.png'), cardSVG('main'));
console.log('wrote assets/og.png');
for (const cat of CATEGORIES) {
  const buf = cardSVG('category', cat);
  writeFileSync(join(ROOT, `assets/og-${cat.id}.png`), buf);
  console.log('wrote', `assets/og-${cat.id}.png`, buf.length);
}
