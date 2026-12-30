// Renders the Progress Pharmacy state shipping map from the Google Sheet.
// Outputs (in ./site): map.svg, map.png, index.html, statuses.json
//
// Data source, in order:
//   1. SHEET_CSV_FILE  (local CSV, used for previews/tests)
//   2. SHEET_CSV_URL   (defaults to the shipping status Google Sheet's CSV export)
// The run fails (and nothing is published) if any state is missing or has a
// status it doesn't recognise, so a typo in the sheet never wipes the live map.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { feature, mesh } from "topojson-client";
import { geoPath } from "d3-geo";
import { Resvg } from "@resvg/resvg-js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "site");
const SHEET_ID = "1fFaKirspE0dv8cCKx5o20RqD-gej7jO2tFxXOxW6O00";
const SHEET_CSV_URL =
  process.env.SHEET_CSV_URL || `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=957379965`; // "US Shipping Status" tab

// ---- Categories (order = legend order). Matched by keyword so small wording edits still work.
const CATEGORIES = [
  { key: "rx", label: "Shipping Rxs Now", color: "#B9DCA6", match: /rxs?\s*now/i },
  { key: "limited", label: "Shipping Non-sterile and Limited Sterile", color: "#FCE29B", match: /non-?sterile/i },
  { key: "nba", label: "Shipping nuBioAge Supplements, syringes, and needles", color: "#22D3A4", match: /nubioage/i },
  { key: "none", label: "Not Currently Shipping", color: "#EE7559", match: /not\s+currently/i },
];

const STATES = {
  "01": ["AL", "Alabama"], "02": ["AK", "Alaska"], "04": ["AZ", "Arizona"], "05": ["AR", "Arkansas"],
  "06": ["CA", "California"], "08": ["CO", "Colorado"], "09": ["CT", "Connecticut"], "10": ["DE", "Delaware"],
  "11": ["DC", "District of Columbia"], "12": ["FL", "Florida"], "13": ["GA", "Georgia"], "15": ["HI", "Hawaii"],
  "16": ["ID", "Idaho"], "17": ["IL", "Illinois"], "18": ["IN", "Indiana"], "19": ["IA", "Iowa"],
  "20": ["KS", "Kansas"], "21": ["KY", "Kentucky"], "22": ["LA", "Louisiana"], "23": ["ME", "Maine"],
  "24": ["MD", "Maryland"], "25": ["MA", "Massachusetts"], "26": ["MI", "Michigan"], "27": ["MN", "Minnesota"],
  "28": ["MS", "Mississippi"], "29": ["MO", "Missouri"], "30": ["MT", "Montana"], "31": ["NE", "Nebraska"],
  "32": ["NV", "Nevada"], "33": ["NH", "New Hampshire"], "34": ["NJ", "New Jersey"], "35": ["NM", "New Mexico"],
  "36": ["NY", "New York"], "37": ["NC", "North Carolina"], "38": ["ND", "North Dakota"], "39": ["OH", "Ohio"],
  "40": ["OK", "Oklahoma"], "41": ["OR", "Oregon"], "42": ["PA", "Pennsylvania"], "44": ["RI", "Rhode Island"],
  "45": ["SC", "South Carolina"], "46": ["SD", "South Dakota"], "47": ["TN", "Tennessee"], "48": ["TX", "Texas"],
  "49": ["UT", "Utah"], "50": ["VT", "Vermont"], "51": ["VA", "Virginia"], "53": ["WA", "Washington"],
  "54": ["WV", "West Virginia"], "55": ["WI", "Wisconsin"], "56": ["WY", "Wyoming"],
};
// Small states labelled in the margin with a leader line.
const CALLOUTS = ["MA", "RI", "CT", "NJ", "DE", "MD", "DC"];

// ---- CSV
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function loadSheet() {
  let text;
  // data/statuses.csv is written by Zapier from the SharePoint Excel workbook.
  // Once it exists it is the source; the Google Sheet is only read before that.
  const committed = path.join(ROOT, "data", "statuses.csv");
  if (process.env.SHEET_CSV_FILE) text = fs.readFileSync(process.env.SHEET_CSV_FILE, "utf8");
  else if (fs.existsSync(committed)) text = fs.readFileSync(committed, "utf8");
  else {
    const res = await fetch(SHEET_CSV_URL, { redirect: "follow" });
    if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`);
    text = await res.text();
    if (/^\s*<!doctype html/i.test(text)) throw new Error("Sheet returned HTML, not CSV (is it still shared by link?)");
  }
  const rows = parseCsv(text);
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iState = header.indexOf("state");
  const iStatus = header.indexOf("status");
  if (iState < 0 || iStatus < 0) throw new Error(`Expected "State" and "Status" columns, got: ${rows[0].join(" | ")}`);

  // "Last Updated:" label with the date in the next cell, anywhere in the first rows.
  let lastUpdated = "";
  for (const r of rows.slice(0, 6))
    r.forEach((v, i) => { if (/last updated/i.test(v) && r[i + 1]?.trim()) lastUpdated = r[i + 1].trim(); });

  const byAbbr = {};
  const problems = [];
  for (const r of rows.slice(1)) {
    const abbr = (r[iState] || "").trim().toUpperCase();
    if (!abbr) continue;
    const status = (r[iStatus] || "").trim();
    const cat = CATEGORIES.find((c) => c.match.test(status));
    if (!cat) problems.push(`${abbr}: unrecognised status "${status}"`);
    else byAbbr[abbr] = { status, cat: cat.key };
  }
  for (const [abbr] of Object.values(STATES)) if (!byAbbr[abbr] && !problems.some((p) => p.startsWith(abbr + ":")))
    problems.push(`${abbr}: missing from sheet`);
  if (problems.length) throw new Error("Sheet check failed; nothing published:\n  " + problems.join("\n  "));
  return { byAbbr, lastUpdated };
}

// ---- Drawing
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const textWidth = (s, size) => s.length * size * 0.56; // close enough for Inter

// interactive: map only (title/legend/footer are HTML), with hooks for the page script.
function buildSvg({ byAbbr, lastUpdated }, { interactive = false } = {}) {
  const topo = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/us-atlas/states-albers-10m.json"), "utf8"));
  const states = feature(topo, topo.objects.states).features;
  const borders = mesh(topo, topo.objects.states, (a, b) => a !== b);
  const pathGen = geoPath();
  const catByKey = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

  const W = 1080, MAP_X = 18, MAP_Y = interactive ? 6 : 104, H = MAP_Y + 610 + (interactive ? 6 : 46);
  const font = `font-family="Inter, Roboto, Helvetica, Arial, sans-serif"`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="map-title map-desc">`);
  out.push(`<title id="map-title">State Shipping Status</title>`);
  const desc = CATEGORIES.map((c) => {
    const list = Object.entries(byAbbr).filter(([, v]) => v.cat === c.key).map(([a]) => a);
    return `${c.label}: ${list.length > 15 ? "all other states" : list.join(", ") || "none"}.`;
  }).join(" ");
  out.push(`<desc id="map-desc">${esc(desc)}</desc>`);
  if (!interactive) out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  if (!interactive) out.push(`<text x="24" y="44" ${font} font-size="26" font-weight="700" fill="#1f1f1f">State Shipping Status</text>`);

  // Legend (wraps if needed)
  let lx = 24, ly = 78;
  for (const c of interactive ? [] : CATEGORIES) {
    const w = 18 + 8 + textWidth(c.label, 14) + 26;
    if (lx + w > W - 20) { lx = 24; ly += 24; }
    out.push(`<rect x="${lx}" y="${ly - 12}" width="16" height="16" rx="2" fill="${c.color}"/>`);
    out.push(`<text x="${lx + 24}" y="${ly + 1}" ${font} font-size="14" fill="#333">${esc(c.label)}</text>`);
    lx += w;
  }

  out.push(`<g transform="translate(${MAP_X},${MAP_Y})">`);
  out.push(`<g class="states">`);
  const centroids = {};
  for (const f of states) {
    const meta = STATES[f.id];
    if (!meta) continue;
    const [abbr, name] = meta;
    const d = byAbbr[abbr];
    const c = catByKey[d.cat];
    centroids[abbr] = pathGen.centroid(f);
    const hooks = interactive ? ` data-cat="${c.key}" tabindex="0" role="button" aria-label="${esc(name)}: ${esc(d.status)}"` : "";
    out.push(`<path class="st" data-state="${abbr}"${hooks} d="${pathGen(f)}" fill="${c.color}"/>`);
  }
  out.push(`</g>`);
  out.push(`<path d="${pathGen(borders)}" fill="none" stroke="#ffffff" stroke-width="1" stroke-linejoin="round" pointer-events="none"/>`);

  // DC is too small to see: draw a dot.
  const dc = centroids.DC;
  const dcHooks = interactive ? ` class="st dc" data-state="DC" data-cat="${byAbbr.DC.cat}"` : "";
  out.push(`<circle${dcHooks} cx="${dc[0]}" cy="${dc[1]}" r="3.5" fill="${catByKey[byAbbr.DC.cat].color}" stroke="#555" stroke-width="0.8"/>`);
  if (interactive) out.push(`<path id="hl" d="" fill="none" stroke="#1f1f1f" stroke-width="2" stroke-linejoin="round" pointer-events="none"/>`);

  // Inline labels
  const nudge = { FL: [12, 0], LA: [-10, 0], MI: [10, 18], KY: [4, 2], ID: [0, 12], HI: [44, 2], AK: [0, 0], VT: [-2, -6], NH: [2, 6] };
  for (const [abbr, [x, y]] of Object.entries(centroids)) {
    if (CALLOUTS.includes(abbr)) continue;
    const [nx, ny] = nudge[abbr] || [0, 0];
    const size = abbr === "VT" || abbr === "NH" ? 10 : 12;
    out.push(`<text class="lbl" data-state="${abbr}" x="${(x + nx).toFixed(1)}" y="${(y + ny + 4).toFixed(1)}" text-anchor="middle" ${font} font-size="${size}" fill="#333" pointer-events="none">${abbr}</text>`);
  }

  // Margin callouts, stacked in centroid order
  const CX = 1000;
  let lastY = -Infinity;
  for (const abbr of [...CALLOUTS].sort((a, b) => centroids[a][1] - centroids[b][1])) {
    const [x, y] = centroids[abbr];
    const ty = Math.max(y, lastY + 22);
    lastY = ty;
    if (interactive) out.push(`<g class="co" data-state="${abbr}" data-cat="${byAbbr[abbr].cat}">`);
    out.push(`<path d="M${x.toFixed(1)},${y.toFixed(1)} L${(CX - 34).toFixed(1)},${ty.toFixed(1)} L${CX - 6},${ty.toFixed(1)}" fill="none" stroke="#888" stroke-width="0.8"/>`);
    out.push(`<rect x="${CX - 4}" y="${ty - 7}" width="12" height="12" rx="2" fill="${catByKey[byAbbr[abbr].cat].color}"/>`);
    out.push(`<text x="${CX + 14}" y="${(ty + 4).toFixed(1)}" ${font} font-size="12" fill="#333">${abbr}</text>`);
    if (interactive) out.push(`<rect x="${CX - 8}" y="${ty - 11}" width="50" height="22" fill="transparent"/></g>`);
  }
  out.push(`</g>`);

  const updated = lastUpdated || new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" });
  if (!interactive) out.push(`<text x="24" y="${H - 16}" ${font} font-size="12" fill="#777">Last updated ${esc(updated)} · Progress Pharmacy</text>`);
  out.push(`</svg>`);
  return out.join("\n");
}

function buildHtml(data, svg) {
  const cats = CATEGORIES.map((c) => ({
    key: c.key, label: c.label, color: c.color,
    states: Object.values(STATES).filter(([a]) => data.byAbbr[a].cat === c.key).map(([a, n]) => [a, n]),
  }));
  const names = Object.fromEntries(Object.values(STATES));
  const statusOf = Object.fromEntries(Object.entries(data.byAbbr).map(([a, v]) => [a, v.status]));
  const updated = data.lastUpdated || new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" });
  const options = Object.values(STATES).sort((a, b) => a[1].localeCompare(b[1]))
    .map(([a, n]) => `<option value="${a}">${esc(n)}</option>`).join("");
  const legend = cats.map((c) =>
    `<button type="button" class="lg" data-cat="${c.key}" aria-pressed="false"><span class="sw" style="background:${c.color}"></span><span class="lt">${esc(c.label)}</span><span class="ct">${c.states.length}</span></button>`).join("\n");
  const list = cats.map((c) =>
    `<li><span class="sw" style="background:${c.color}"></span><strong>${esc(c.label)}</strong> (${c.states.length}): ${esc(c.states.map(([, n]) => n).join(", "))}</li>`).join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>State Shipping Status | Progress Pharmacy</title>
<style>
  :root{--ink:#1f1f1f;--muted:#6b6b6b;--line:#e6e6e6}
  *{box-sizing:border-box}
  html,body{margin:0;background:#fff;color:var(--ink);font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
  .wrap{max-width:1080px;margin:0 auto;padding:8px 12px 12px}
  header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;margin:4px 0 12px}
  h1{font-size:24px;margin:0 0 4px;font-weight:700}
  .sub{margin:0;color:var(--muted);font-size:14px}
  .finder{display:flex;align-items:center;gap:8px;font-size:14px;color:var(--muted)}
  .finder select{font:inherit;color:var(--ink);padding:7px 30px 7px 10px;border:1px solid #cfcfcf;border-radius:8px;background:#fff;cursor:pointer}
  .finder select:focus-visible{outline:2px solid #1f1f1f;outline-offset:1px}
  .legend{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:4px}
  .lg{display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:13px;color:var(--ink);background:#fff;border:1px solid var(--line);border-radius:999px;padding:6px 12px 6px 8px;cursor:pointer;text-align:left;transition:border-color .15s,box-shadow .15s,opacity .15s}
  .lg:hover{border-color:#bdbdbd;box-shadow:0 1px 4px rgba(0,0,0,.08)}
  .lg[aria-pressed="true"]{border-color:#1f1f1f;box-shadow:0 0 0 1px #1f1f1f inset}
  .lg .ct{font-size:12px;color:var(--muted);background:#f3f3f3;border-radius:999px;padding:1px 7px}
  .sw{display:inline-block;width:14px;height:14px;border-radius:3px;flex:none}
  .map{position:relative}
  svg{width:100%;height:auto;display:block;overflow:visible}
  .st{transition:opacity .2s ease,filter .2s ease;cursor:pointer;outline:none}
  .map.focus .st:not(.match){opacity:.28}
  .map.focus .lbl:not(.match){opacity:.35}
  .map.focus .co:not(.match){opacity:.3}
  .lbl,.co{transition:opacity .2s ease}
  .co{cursor:pointer}
  #hl{transform-box:fill-box;transform-origin:center;transition:transform .18s ease;filter:drop-shadow(0 3px 6px rgba(0,0,0,.25))}
  #hl.up{transform:scale(1.04)}
  .tip{position:absolute;pointer-events:none;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:10px 12px;min-width:180px;max-width:280px;opacity:0;transform:translateY(4px);transition:opacity .12s,transform .12s;z-index:5}
  .tip.show{opacity:1;transform:none}
  .tip .nm{font-weight:700;font-size:15px;margin-bottom:6px}
  .tip .ss{display:flex;gap:8px;align-items:flex-start;font-size:13px;line-height:1.35}
  .tip .ss .sw{margin-top:2px}
  .tip .also{margin-top:6px;font-size:12px;color:var(--muted)}
  footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:6px;font-size:12px;color:var(--muted)}
  details{margin-top:8px;font-size:14px}
  summary{cursor:pointer;color:var(--muted)}
  details ul{padding-left:0;list-style:none;line-height:1.55}
  details li{margin:6px 0}
  details .sw{width:12px;height:12px;margin-right:6px;vertical-align:-1px}
  @keyframes rise{from{opacity:0}to{opacity:1}}
  .st{animation:rise .5s ease backwards;animation-delay:var(--d,0ms)}
  @media (prefers-reduced-motion:reduce){.st,#hl,.tip,.lg{transition:none;animation:none}}
  @media (max-width:600px){h1{font-size:20px}.lg .lt{font-size:12px}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>State Shipping Status</h1>
      <p class="sub">Hover over or tap a state to see what we ship there.</p>
    </div>
    <label class="finder">Find a state
      <select id="finder"><option value="">Choose…</option>${options}</select>
    </label>
  </header>
  <div class="legend" role="group" aria-label="Filter by status">
${legend}
  </div>
  <div class="map" id="map">
${svg}
    <div class="tip" id="tip" role="status" aria-live="polite"></div>
  </div>
  <footer><span>Last updated ${esc(updated)}</span><span>Progress Pharmacy</span></footer>
  <details>
    <summary>View as a list</summary>
    <ul>
${list}
    </ul>
  </details>
</div>
<script>
(() => {
  const CATS = ${JSON.stringify(cats.map(({ key, label, color, states }) => ({ key, label, color, n: states.length })))};
  const NAMES = ${JSON.stringify(names)};
  const STATUS = ${JSON.stringify(statusOf)};
  const catOf = {}; document.querySelectorAll('[data-state][data-cat]').forEach(el => catOf[el.dataset.state] = el.dataset.cat);
  const byKey = Object.fromEntries(CATS.map(c => [c.key, c]));
  const map = document.getElementById('map'), tip = document.getElementById('tip');
  const svg = map.querySelector('svg'), hl = document.getElementById('hl');
  const finder = document.getElementById('finder');
  const shapes = [...svg.querySelectorAll('path.st')];
  let pinnedCat = null, pinnedState = null;

  // Staggered fade-in, west to east
  shapes.forEach(p => { const b = p.getBBox(); p.style.setProperty('--d', Math.round(b.x / 2) + 'ms'); });

  function setFocus(cat) {
    map.classList.toggle('focus', !!cat);
    svg.querySelectorAll('[data-state]').forEach(el => el.classList.toggle('match', !!cat && catOf[el.dataset.state] === cat));
  }
  function lift(abbr) {
    const p = svg.querySelector('path.st[data-state="' + abbr + '"]');
    if (!p) { hl.setAttribute('d', ''); hl.classList.remove('up'); return; }
    hl.setAttribute('d', p.getAttribute('d'));
    hl.setAttribute('fill', p.getAttribute('fill'));
    hl.classList.remove('up'); void hl.getBBox(); requestAnimationFrame(() => hl.classList.add('up'));
  }
  function showTip(abbr, x, y) {
    const c = byKey[catOf[abbr]];
    const others = c.n - 1;
    tip.innerHTML = '<div class="nm"></div><div class="ss"><span class="sw"></span><span class="tx"></span></div>' +
      (others > 0 ? '<div class="also"></div>' : '');
    tip.querySelector('.nm').textContent = NAMES[abbr];
    tip.querySelector('.sw').style.background = c.color;
    tip.querySelector('.tx').textContent = STATUS[abbr];
    if (others > 0) tip.querySelector('.also').textContent = others + ' other ' + (others === 1 ? 'state has' : 'states have') + ' this status';
    const r = map.getBoundingClientRect();
    let left = x - r.left + 14, top = y - r.top + 14;
    tip.classList.add('show');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    if (left + w > r.width - 4) left = x - r.left - w - 14;
    if (top + h > r.height - 4) top = y - r.top - h - 14;
    tip.style.left = Math.max(4, left) + 'px'; tip.style.top = Math.max(4, top) + 'px';
  }
  function hideTip() { tip.classList.remove('show'); }
  function centerOf(abbr) {
    const el = svg.querySelector('path.st[data-state="' + abbr + '"]');
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }
  function activate(abbr, x, y) {
    lift(abbr); setFocus(catOf[abbr]);
    if (x == null) [x, y] = centerOf(abbr);
    showTip(abbr, x, y);
  }
  function reset() {
    if (pinnedState) { activate(pinnedState); return; }
    lift(null); hideTip(); setFocus(pinnedCat);
  }

  const stateFrom = e => { const el = e.target.closest('[data-state]'); return el && catOf[el.dataset.state] ? el.dataset.state : null; };
  svg.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    const a = stateFrom(e);
    if (a) { if (svg.dataset.cur !== a) { svg.dataset.cur = a; lift(a); setFocus(catOf[a]); } showTip(a, e.clientX, e.clientY); }
  });
  svg.addEventListener('pointerleave', () => { svg.dataset.cur = ''; reset(); });
  svg.addEventListener('pointerover', e => { if (e.pointerType !== 'touch' && !stateFrom(e)) { svg.dataset.cur = ''; reset(); } });
  svg.addEventListener('click', e => {
    const a = stateFrom(e);
    if (!a) { pinnedState = null; finder.value = ''; reset(); return; }
    pinnedState = pinnedState === a ? null : a; finder.value = pinnedState || '';
    pinnedState ? activate(a, e.clientX, e.clientY) : reset();
  });
  shapes.forEach(p => {
    p.addEventListener('focus', () => activate(p.dataset.state));
    p.addEventListener('blur', () => reset());
    p.addEventListener('keydown', e => { if (e.key === 'Escape') { pinnedState = null; p.blur(); } });
  });
  finder.addEventListener('change', () => { pinnedState = finder.value || null; reset(); });
  document.addEventListener('click', e => { if (!map.contains(e.target) && e.target !== finder && pinnedState) { pinnedState = null; finder.value = ''; reset(); } });

  document.querySelectorAll('.lg').forEach(b => {
    b.addEventListener('mouseenter', () => { if (!pinnedState) setFocus(b.dataset.cat); });
    b.addEventListener('mouseleave', () => { if (!pinnedState) setFocus(pinnedCat); });
    b.addEventListener('click', () => {
      pinnedCat = pinnedCat === b.dataset.cat ? null : b.dataset.cat;
      document.querySelectorAll('.lg').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.cat === pinnedCat)));
      pinnedState = null; finder.value = ''; lift(null); hideTip(); setFocus(pinnedCat);
    });
  });

  // Let an embedding page size its iframe to fit.
  const post = () => parent !== window && parent.postMessage({ type: 'pp-shipping-map-height', height: document.documentElement.scrollHeight }, '*');
  new ResizeObserver(post).observe(document.body); post();
})();
</script>
</body>
</html>
`;
}

async function main() {
  const data = await loadSheet();
  fs.mkdirSync(OUT, { recursive: true });

  const svgStatic = buildSvg(data);
  fs.writeFileSync(path.join(OUT, "map.svg"), svgStatic);

  const png = new Resvg(svgStatic, {
    fitTo: { mode: "width", value: 2160 },
    font: { fontFiles: ["Inter-Regular.otf", "Inter-Bold.otf"].map((f) => path.join(ROOT, "fonts", f)), loadSystemFonts: false, defaultFontFamily: "Inter" },
  }).render().asPng();
  fs.writeFileSync(path.join(OUT, "map.png"), png);

  fs.writeFileSync(path.join(OUT, "index.html"), buildHtml(data, buildSvg(data, { interactive: true })));
  fs.writeFileSync(path.join(OUT, "statuses.json"), JSON.stringify({ lastUpdated: data.lastUpdated, states: data.byAbbr }, null, 2));
  fs.writeFileSync(path.join(OUT, ".nojekyll"), "");

  const counts = CATEGORIES.map((c) => `${c.label}: ${Object.values(data.byAbbr).filter((v) => v.cat === c.key).length}`);
  console.log("Rendered map.\n  " + counts.join("\n  "));
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
