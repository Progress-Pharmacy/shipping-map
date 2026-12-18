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
  process.env.SHEET_CSV_URL || `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv`;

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
  if (process.env.SHEET_CSV_FILE) text = fs.readFileSync(process.env.SHEET_CSV_FILE, "utf8");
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

function buildSvg({ byAbbr, lastUpdated }, { interactive = false } = {}) {
  const topo = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/us-atlas/states-albers-10m.json"), "utf8"));
  const states = feature(topo, topo.objects.states).features;
  const borders = mesh(topo, topo.objects.states, (a, b) => a !== b);
  const pathGen = geoPath();
  const catByKey = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

  const W = 1080, MAP_X = 18, MAP_Y = 104, H = MAP_Y + 610 + 46;
  const font = `font-family="Inter, Roboto, Helvetica, Arial, sans-serif"`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="map-title map-desc">`);
  out.push(`<title id="map-title">State Shipping Status</title>`);
  const desc = CATEGORIES.map((c) => {
    const list = Object.entries(byAbbr).filter(([, v]) => v.cat === c.key).map(([a]) => a);
    return `${c.label}: ${list.length > 15 ? "all other states" : list.join(", ") || "none"}.`;
  }).join(" ");
  out.push(`<desc id="map-desc">${esc(desc)}</desc>`);
  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  out.push(`<text x="24" y="44" ${font} font-size="26" font-weight="700" fill="#1f1f1f">State Shipping Status</text>`);

  // Legend (wraps if needed)
  let lx = 24, ly = 78;
  for (const c of CATEGORIES) {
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
    const tip = interactive ? `<title>${esc(name)}: ${esc(d.status)}</title>` : "";
    out.push(`<path class="st" data-state="${abbr}" d="${pathGen(f)}" fill="${c.color}">${tip}</path>`);
  }
  out.push(`</g>`);
  out.push(`<path d="${pathGen(borders)}" fill="none" stroke="#ffffff" stroke-width="1" stroke-linejoin="round" pointer-events="none"/>`);

  // DC is too small to see: draw a dot.
  const dc = centroids.DC;
  out.push(`<circle cx="${dc[0]}" cy="${dc[1]}" r="3.5" fill="${catByKey[byAbbr.DC.cat].color}" stroke="#555" stroke-width="0.8"/>`);

  // Inline labels
  const nudge = { FL: [12, 0], LA: [-10, 0], MI: [10, 18], KY: [4, 2], ID: [0, 12], HI: [44, 2], AK: [0, 0], VT: [-2, -6], NH: [2, 6] };
  for (const [abbr, [x, y]] of Object.entries(centroids)) {
    if (CALLOUTS.includes(abbr)) continue;
    const [nx, ny] = nudge[abbr] || [0, 0];
    const size = abbr === "VT" || abbr === "NH" ? 10 : 12;
    out.push(`<text x="${(x + nx).toFixed(1)}" y="${(y + ny + 4).toFixed(1)}" text-anchor="middle" ${font} font-size="${size}" fill="#333" pointer-events="none">${abbr}</text>`);
  }

  // Margin callouts, stacked in centroid order
  const CX = 1000;
  let lastY = -Infinity;
  for (const abbr of [...CALLOUTS].sort((a, b) => centroids[a][1] - centroids[b][1])) {
    const [x, y] = centroids[abbr];
    const ty = Math.max(y, lastY + 22);
    lastY = ty;
    out.push(`<path d="M${x.toFixed(1)},${y.toFixed(1)} L${(CX - 34).toFixed(1)},${ty.toFixed(1)} L${CX - 6},${ty.toFixed(1)}" fill="none" stroke="#888" stroke-width="0.8"/>`);
    out.push(`<rect x="${CX - 4}" y="${ty - 7}" width="12" height="12" rx="2" fill="${catByKey[byAbbr[abbr].cat].color}"/>`);
    out.push(`<text x="${CX + 14}" y="${(ty + 4).toFixed(1)}" ${font} font-size="12" fill="#333">${abbr}</text>`);
  }
  out.push(`</g>`);

  const updated = lastUpdated || new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" });
  out.push(`<text x="24" y="${H - 16}" ${font} font-size="12" fill="#777">Last updated ${esc(updated)} · Progress Pharmacy</text>`);
  out.push(`</svg>`);
  return out.join("\n");
}

function buildHtml(data, svg) {
  const rows = CATEGORIES.map((c) => {
    const names = Object.values(STATES).filter(([a]) => data.byAbbr[a].cat === c.key).map(([, n]) => n);
    return `<li><span class="sw" style="background:${c.color}"></span><strong>${esc(c.label)}</strong> (${names.length}): ${esc(names.join(", "))}</li>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>State Shipping Status | Progress Pharmacy</title>
<style>
  html,body{margin:0;background:#fff;font-family:Inter,Roboto,Helvetica,Arial,sans-serif;color:#333}
  .wrap{max-width:1080px;margin:0 auto}
  svg{width:100%;height:auto;display:block}
  .st{cursor:default;transition:opacity .1s}
  .st:hover{opacity:.75}
  details{margin:4px 24px 16px;font-size:14px}
  summary{cursor:pointer;color:#555}
  ul{padding-left:0;list-style:none;line-height:1.5}
  .sw{display:inline-block;width:12px;height:12px;border-radius:2px;margin-right:6px;vertical-align:-1px}
</style>
</head>
<body>
<div class="wrap">
${svg}
<details>
<summary>View as a list</summary>
<ul>
${rows}
</ul>
</details>
</div>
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
