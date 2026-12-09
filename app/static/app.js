/* Coin Inventory – single-page web app (no build step, no frameworks). */
"use strict";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const view = $("#view");

const state = {
  config: { currency: "$", categories: [], statuses: [] },
  options: null,
  list: { q: "", category: "", status: "owned", sort: "updated_at", dir: "desc", grid: false },
};
try { Object.assign(state.list, JSON.parse(localStorage.getItem("listPrefs") || "{}")); } catch {}
if (!state.list.view) state.list.view = state.list.grid ? "grid" : "list";

const CAT_LABEL = { coin: "Coins", banknote: "Paper money", set: "Sets", token: "Tokens",
  medal: "Medals", bullion: "Bullion", other: "Other" };
const CAT_ONE = { coin: "Coin", banknote: "Paper money", set: "Set", token: "Token",
  medal: "Medal", bullion: "Bullion", other: "Other" };
const STATUS_LABEL = { owned: "Owned", wishlist: "Wishlist", sold: "Sold" };

/* ---------------- utilities ---------------- */
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function money(n, opts = {}) {
  if (n === null || n === undefined || n === "") return "—";
  const v = Number(n);
  const s = Math.abs(v).toLocaleString(undefined, {
    minimumFractionDigits: opts.whole ? 0 : 2, maximumFractionDigits: opts.whole ? 0 : 2 });
  return (v < 0 ? "−" : "") + state.config.currency + s;
}
/* ---- metals: mirrors app/metals.py ---- */
const METAL_GRAMS = { XAU: 31.1034768, XAG: 31.1034768, XPT: 31.1034768, XPD: 31.1034768, HG: 453.59237 };
const METAL_ABBR = { XAU: "Au", XAG: "Ag", XPT: "Pt", XPD: "Pd", HG: "Cu" };
const METAL_SYM = { Gold: "XAU", Silver: "XAG", Platinum: "XPT", Palladium: "XPD", Copper: "HG" };
const PRECIOUS = ["Gold", "Platinum", "Palladium", "Silver"];
const COMP_RULES = [["palladium", [["Palladium", 100]]], ["platinum", [["Platinum", 100]]], ["gold", [["Gold", 100]]],
  ["silver", [["Silver", 100]]], ["copper-nickel", [["Copper", 75], ["Nickel", null]]], ["copper nickel", [["Copper", 75], ["Nickel", null]]],
  ["cupronickel", [["Copper", 75], ["Nickel", null]]], ["cupro-nickel", [["Copper", 75], ["Nickel", null]]],
  ["bronze", [["Copper", 95]]], ["brass", [["Copper", 70], ["Zinc", null]]], ["copper", [["Copper", 100]]]];
function normFine(f) {
  if (f === "" || f == null || isNaN(parseFloat(f))) return null;
  f = parseFloat(f);
  return f > 1 ? (f > 100 ? f / 1000 : f / 100) : f;
}
function rowsFromComposition(comp, fineness) {
  const c = String(comp || "").toLowerCase();
  if (!c || c.includes("plated")) return [];
  const r = COMP_RULES.find(([w]) => c.includes(w));
  if (!r) return [];
  const rows = r[1].map(([metal, pct]) => ({ metal, pct }));
  if (fineness != null) rows[0].pct = Math.round(fineness * 1e6) / 1e4;
  return rows;
}
function parseMetals(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim().startsWith("[")) { try { return JSON.parse(v); } catch {} }
  return [];
}
// Fill in the "balance" row: [{metal, pct, balance}]
function resolveRows(rows) {
  const given = rows.reduce((a, r) => a + (r.pct == null || r.pct === "" ? 0 : +r.pct), 0);
  return rows.map(r => r.pct == null || r.pct === ""
    ? { metal: r.metal, pct: Math.max(0, Math.round((100 - given) * 1e4) / 1e4), balance: true }
    : { metal: r.metal, pct: +r.pct, balance: false });
}
function itemRows(i) {
  let rows = parseMetals(i.metals);
  if (!rows.length) rows = rowsFromComposition(i.composition, normFine(i.fineness));
  return resolveRows(rows);
}
function mainMetal(rows) {
  const present = rows.filter(r => r.pct > 0);
  return PRECIOUS.find(m => present.some(r => r.metal === m)) ||
    (present.length ? present.reduce((a, b) => (b.pct > a.pct ? b : a)).metal : null);
}
function compositionText(rows) {
  return resolveRows(rows).map(r => `${+r.pct.toFixed(4)}% ${r.metal}`).join(", ");
}
// Grams and melt for ONE piece. total is null when no priced metal can be valued.
function meltRows(rows, weight, prices) {
  const w = parseFloat(weight);
  let total = null;
  const lines = resolveRows(rows).map(r => {
    const sym = METAL_SYM[r.metal], grams = w ? w * r.pct / 100 : null;
    let melt = null;
    if (sym && grams != null && prices[sym]) { melt = grams / METAL_GRAMS[sym] * prices[sym]; total = (total || 0) + melt; }
    return { ...r, sym, grams, melt };
  });
  return { lines, total: total == null ? null : Math.round(total * 100) / 100 };
}
// Weight units: grams per unit. Weights are always stored in grams.
const WEIGHT_UNITS = [
  ["g", "grams", 1], ["ozt", "troy oz", 31.1034768], ["oz", "ounces (avdp)", 28.349523125],
  ["dwt", "pennyweight", 1.55517384], ["gr", "grains", 0.06479891], ["kg", "kilograms", 1000],
];
const UNIT_WORDS = { g: "g", gram: "g", grams: "g", gm: "g", ozt: "ozt", "oz t": "ozt", "troy oz": "ozt", "troy ounce": "ozt",
  "troy ounces": "ozt", toz: "ozt", "t oz": "ozt", oz: "oz", ounce: "oz", ounces: "oz", dwt: "dwt", pennyweight: "dwt",
  gr: "gr", grain: "gr", grains: "gr", kg: "kg", kilo: "kg", kilogram: "kg", kilograms: "kg" };
function unitFactor(u) { return (WEIGHT_UNITS.find(x => x[0] === u) || WEIGHT_UNITS[0])[2]; }
// "8.1", "1/10", "1 1/2", "1 ozt", "8.1g", "1 troy oz" → { value, unit } (unit null if none typed),
// { value: null } when empty, or null when it can't be read.
function parseWeight(text) {
  const t = String(text || "").trim().toLowerCase().replace(/,/g, "");   // "1,000 g" = 1000 g
  if (!t) return { value: null, unit: null };
  const m = t.match(/^(?:(\d+)\s+(?=\d*\.?\d+\s*\/))?(\d*\.?\d+)(?:\s*\/\s*(\d*\.?\d+))?\s*([a-z][a-z ]*?)?\.?$/);
  if (!m) return null;
  const [, whole, numStr, den, word] = m;
  if (den !== undefined && !+den) return null;
  const value = (whole ? +whole : 0) + (den !== undefined ? +numStr / +den : +numStr);
  let unit = null;
  if (word) { unit = UNIT_WORDS[word.trim()]; if (!unit) return null; }
  return { value, unit };
}
function fmtNum(n, dp = 4) { return String(+(+n).toFixed(dp)); }
function weightText(g) {
  g = +g;
  return `${fmtNum(g, 3)} g · ${fmtNum(g / 31.1034768, 4)} oz t`;
}

function priceMap(metalsResp) {
  const out = {};
  for (const p of metalsResp.prices) if (p.price) out[p.symbol] = p.price;
  return out;
}
function ago(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (isNaN(mins)) return iso;
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return new Date(iso).toLocaleDateString();
}
function spotPrice(p) {
  return p.price == null ? "—" : money(p.price) + (p.unit === "lb" ? "/lb" : "/oz");
}
// Standard weights (g) and metal content. pct null = balance.
const PRESETS = [
  ["US 90% silver", [
    ["Dime 1892–1964 (Barber, Mercury, Roosevelt)", 2.5, [["Silver", 90], ["Copper", null]]],
    ["Quarter 1892–1964 (Barber, Standing Liberty, Washington)", 6.25, [["Silver", 90], ["Copper", null]]],
    ["Half dollar 1892–1964 (Barber, Walking Liberty, Franklin, 1964 Kennedy)", 12.5, [["Silver", 90], ["Copper", null]]],
    ["Morgan / Peace dollar", 26.73, [["Silver", 90], ["Copper", null]]],
  ]],
  ["US 40% / 35% silver", [
    ["Kennedy half 1965–1970 (40%)", 11.5, [["Silver", 40], ["Copper", null]]],
    ["Eisenhower dollar, silver (40%)", 24.59, [["Silver", 40], ["Copper", null]]],
    ["War nickel 1942–1945 (35% silver)", 5.0, [["Copper", 56], ["Silver", 35], ["Manganese", null]]],
  ]],
  ["US base metal", [
    ["Lincoln cent 1962–1982 (95% copper)", 3.11, [["Copper", 95], ["Zinc", null]]],
    ["Lincoln cent 1909–1962 (bronze, 95% copper)", 3.11, [["Copper", 95]]],
    ["Lincoln cent 1982– (copper-plated zinc)", 2.5, [["Zinc", 97.5], ["Copper", null]]],
    ["Jefferson nickel (not 1942–45)", 5.0, [["Copper", 75], ["Nickel", null]]],
    ["Clad dime 1965–", 2.268, [["Copper", 91.67], ["Nickel", null]]],
    ["Clad quarter 1965–", 5.67, [["Copper", 91.67], ["Nickel", null]]],
    ["Clad half dollar 1971–", 11.34, [["Copper", 91.67], ["Nickel", null]]],
  ]],
  ["Silver bullion", [
    ["American Silver Eagle 1 oz", 31.103, [["Silver", 99.9]]],
    ["Canadian Maple Leaf 1 oz silver", 31.11, [["Silver", 99.99]]],
    ["Generic 1 oz round / bar (.999)", 31.1035, [["Silver", 99.9]]],
    ["10 oz bar (.999)", 311.035, [["Silver", 99.9]]],
    ["1 kg bar (.999)", 1000, [["Silver", 99.9]]],
  ]],
  ["Gold", [
    ["American Gold Eagle 1 oz", 33.931, [["Gold", 91.67], ["Silver", 3], ["Copper", null]]],
    ["American Gold Eagle 1/2 oz", 16.966, [["Gold", 91.67], ["Silver", 3], ["Copper", null]]],
    ["American Gold Eagle 1/4 oz", 8.483, [["Gold", 91.67], ["Silver", 3], ["Copper", null]]],
    ["American Gold Eagle 1/10 oz", 3.393, [["Gold", 91.67], ["Silver", 3], ["Copper", null]]],
    ["American Gold Buffalo 1 oz", 31.108, [["Gold", 99.99]]],
    ["Canadian Maple Leaf 1 oz gold", 31.11, [["Gold", 99.99]]],
    ["Krugerrand 1 oz", 33.93, [["Gold", 91.67], ["Copper", null]]],
    ["$20 Double Eagle (pre-1933)", 33.436, [["Gold", 90], ["Copper", null]]],
    ["$10 Eagle (pre-1933)", 16.718, [["Gold", 90], ["Copper", null]]],
    ["$5 Half Eagle (pre-1933)", 8.359, [["Gold", 90], ["Copper", null]]],
    ["$2.50 Quarter Eagle (pre-1933)", 4.18, [["Gold", 90], ["Copper", null]]],
    ["Generic 1 oz gold bar (.9999)", 31.1035, [["Gold", 99.99]]],
  ]],
  ["Platinum / palladium", [
    ["American Platinum Eagle 1 oz", 31.12, [["Platinum", 99.95]]],
    ["Generic 1 oz platinum (.9995)", 31.1035, [["Platinum", 99.95]]],
    ["Generic 1 oz palladium (.9995)", 31.1035, [["Palladium", 99.95]]],
  ]],
  ["Canada", [
    ["Canada 80% silver dime (1920–1966)", 2.33, [["Silver", 80], ["Copper", null]]],
    ["Canada 80% silver quarter (1920–1966, 1967)", 5.83, [["Silver", 80], ["Copper", null]]],
    ["Canada 80% silver 50 cents (1920–1966, 1967)", 11.66, [["Silver", 80], ["Copper", null]]],
    ["Canada 80% silver dollar (1935–1966, 1967)", 23.33, [["Silver", 80], ["Copper", null]]],
  ]],
];

function num(n) { return Number(n || 0).toLocaleString(); }
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2600);
}
async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.body = JSON.stringify(opts.json);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}
const placeholder = '<img class="ph" src="/icon.svg" alt="">';
function itemSubtitle(it) {
  const ym = [it.year, it.mint_mark].filter(Boolean).join("-");
  return [ym, it.denomination, it.country].filter(Boolean).join(" · ");
}
function gradeText(it) {
  return [it.grading_service && it.grading_service !== "Raw" ? it.grading_service : "", it.grade]
    .filter(Boolean).join(" ");
}
async function loadOptions(force) {
  if (!state.options || force) state.options = await api("/api/options");
  return state.options;
}

/* ---------------- router ---------------- */
const routes = [
  [/^#?\/?$/, renderList],
  [/^#\/item\/(\d+)$/, id => renderDetail(+id)],
  [/^#\/edit\/(\d+)$/, id => renderForm(+id)],
  [/^#\/new(?:\?(.*))?$/, qs => renderForm(null, new URLSearchParams(qs || ""))],
  [/^#\/stats$/, renderStats],
  [/^#\/settings$/, renderSettings],
];
async function route() {
  const hash = location.hash || "#/";
  const tab = hash.startsWith("#/stats") ? "stats" : hash.startsWith("#/settings") ? "settings" : "list";
  $$("[data-tab]").forEach(a => a.classList.toggle("active", a.dataset.tab === tab));
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try { await fn(...m.slice(1)); }
      catch (e) { view.innerHTML = `<div class="empty">Something went wrong: ${esc(e.message)}</div>`; }
      return;
    }
  }
  location.hash = "#/";
}
window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });

// The Collection page's controls stay pinned under the top bar on wide screens.
function syncTopbar() {
  document.documentElement.style.setProperty("--topbar-h", $(".topbar").offsetHeight + "px");
}
window.addEventListener("resize", syncTopbar);
window.addEventListener("scroll", () => {
  const c = $("#listcontrols");
  if (c) c.classList.toggle("stuck", window.scrollY > 8);
}, { passive: true });

/* ---------------- list ---------------- */
async function renderList() {
  const L = state.list;
  const cats = state.config.categories;
  view.innerHTML = `
    <div class="listcontrols" id="listcontrols">
    <div class="toolbar">
      <div class="search"><input id="q" type="search" placeholder="Search year, country, variety, notes, or #28 for item 28…" value="${esc(L.q)}"></div>
      <select id="sort" aria-label="Sort">
        ${[["updated_at","Recently changed"],["created_at","Recently added"],["year","Year"],["title","Name"],
           ["country","Country"],["denomination","Denomination"],["current_value","Value"],["purchase_price","Cost"],
           ["grade","Grade"]].map(([v,l]) => `<option value="${v}" ${L.sort===v?"selected":""}>${l}</option>`).join("")}
      </select>
      <button class="btn" id="dir" title="Sort direction">${L.dir === "asc" ? "↑" : "↓"}</button>
    </div>
    <div class="chips" id="cats">
      <button class="chip ${!L.category?"on":""}" data-cat="">All</button>
      ${cats.map(c => `<button class="chip ${L.category===c?"on":""}" data-cat="${c}">${CAT_LABEL[c]}</button>`).join("")}
      <span style="width:12px;flex:none"></span>
      ${state.config.statuses.map(s => `<button class="chip ${L.status===s?"on":""}" data-status="${s}">${STATUS_LABEL[s]}</button>`).join("")}
      <button class="chip ${L.strike==="proofs"?"on":""}" id="prooftoggle" title="Proof and reverse proof coins">Proofs</button>
    </div>
    <div class="listhead">
      <div class="summary-line" id="sumline"></div>
      <div class="viewsw" role="group" aria-label="View">
        ${[["list","☰","List"],["grid","▦","Grid"],["tree","⌥","Tree"]].map(([v, ic, l]) =>
          `<button class="${L.view === v ? "on" : ""}" data-view="${v}" title="${l} view"><span aria-hidden="true">${ic}</span> ${l}</button>`).join("")}
      </div>
    </div>
    <a class="spotline" id="spotline" href="#/stats"></a>
    <div id="treeslot"></div>
    </div>
    <div id="results"><div class="loading">Loading…</div></div>
    <div class="desktop-only" style="margin-top:18px"><a class="btn primary" href="#/new">+ Add item</a></div>`;

  const save = () => localStorage.setItem("listPrefs", JSON.stringify(L));
  let timer;
  $("#q").addEventListener("input", e => {
    clearTimeout(timer);
    timer = setTimeout(() => { L.q = e.target.value; save(); loadResults(); }, 220);
  });
  $("#sort").addEventListener("change", e => {
    L.sort = e.target.value;
    L.dir = ["title", "country", "denomination", "grade"].includes(L.sort) ? "asc" : "desc";
    save(); renderList();
  });
  $("#dir").addEventListener("click", () => { L.dir = L.dir === "asc" ? "desc" : "asc"; save(); renderList(); });
  $$("[data-cat]").forEach(b => b.addEventListener("click", () => { L.category = b.dataset.cat; save(); renderList(); }));
  $$("[data-status]").forEach(b => b.addEventListener("click", () => {
    L.status = L.status === b.dataset.status ? "" : b.dataset.status; save(); renderList(); }));
  $$("[data-view]").forEach(b => b.addEventListener("click", () => { L.view = b.dataset.view; save(); renderList(); }));
  $("#prooftoggle").addEventListener("click", () => { L.strike = L.strike === "proofs" ? "" : "proofs"; save(); renderList(); });
  await loadResults();
  api("/api/metals").then(m => {
    const el = $("#spotline");
    const shown = m.prices.filter(p => p.price && p.symbol !== "HG");
    if (!el || !shown.length) return;
    const newest = shown.map(p => p.fetched_at).sort().pop();
    el.innerHTML = shown.map(p => `<span><b>${METAL_ABBR[p.symbol]}</b> ${money(p.price)}</span>`).join("") +
      `<span class="muted">${ago(newest)}</span>`;
  }).catch(() => {});
}

async function loadResults() {
  const L = state.list;
  const p = new URLSearchParams();
  for (const k of ["q", "category", "status", "strike", "sort", "dir"]) if (L[k]) p.set(k, L[k]);
  if (L.view === "tree") p.set("with_pieces", "1");   // so sets can be opened even when filtered
  const [items] = await Promise.all([
    api("/api/items?" + p),
    state.list.view === "tree" && !state.metalPrices
      ? api("/api/metals").then(m => { state.metalPrices = priceMap(m); }).catch(() => {}) : null,
  ]);
  const box = $("#results");
  if (!box) return;
  // Same rules as the Summary page: a set with pieces listed counts as its
  // pieces, and a set's own value replaces its pieces' values.
  const byId = Object.fromEntries(items.map(i => [i.id, i]));
  let pieces = 0, value = 0;
  for (const i of items) {
    const qty = i.quantity || 1, parent = byId[i.set_id];
    // A set with pieces counts as its pieces; if they aren't in this list (a filter
    // hid them), count them from the set.
    if (i.category === "set" && i.piece_count > 0) {
      if (!items.some(c => c.set_id === i.id)) pieces += i.piece_count;
    } else pieces += qty;
    if (i.current_value != null && !(parent && parent.current_value != null)) value += qty * i.current_value;
  }
  const entries = items.filter(i => !i.via_set).length;
  $("#sumline").textContent = `${num(entries)} entries · ${num(pieces)} pieces · ${money(value, { whole: true })} est. value`;
  if (L.view !== "tree" || !items.length) { const sl = $("#treeslot"); if (sl) sl.innerHTML = ""; }
  if (!items.length) {
    box.innerHTML = `<div class="empty"><img src="/icon.svg" alt="">
      ${L.q || L.category || L.strike ? "Nothing matches those filters." : "Your collection is empty. Add your first coin, note or set."}
      <div style="margin-top:14px"><a class="btn primary" href="#/new">+ Add item</a></div></div>`;
    return;
  }
  if (L.view === "tree") return renderTree(items, box);
  setNav(items.filter(i => !i.via_set).map(i => i.id));
  box.innerHTML = `<div class="grid ${L.view === "grid" ? "force-grid" : "list"}">${items.map(card).join("")}</div>`;
}

function card(it) {
  const g = gradeText(it);
  const total = it.current_value != null ? it.current_value * (it.quantity || 1) : null;
  return `<a class="card" href="#/item/${it.id}">
    <div class="thumb">${it.cover ? `<img loading="lazy" src="${esc(it.cover)}" alt=""${it.category === "banknote" ? ' class="wide"' : ""}>` : placeholder}</div>
    <div class="body">
      <div class="title"><span class="idtag">#${it.id}</span> ${esc(it.title)}</div>
      <div class="meta">${esc(itemSubtitle(it))}</div>
      <div class="meta">${esc([it.variety, it.set_title ? "in " + it.set_title : "",
        it.category === "set" && it.piece_count ? it.piece_count + " pieces" : ""].filter(Boolean).join(" · "))}</div>
      <div class="foot">
        <span>${g ? `<span class="badge">${esc(g)}</span>` : `<span class="badge muted">${CAT_ONE[it.category]}</span>`}
          ${it.strike && it.strike !== "Business strike" ? `<span class="badge strike">${esc(it.strike)}</span>` : ""}
          ${it.quantity > 1 ? `<span class="badge muted">×${it.quantity}</span>` : ""}
          ${it.status !== "owned" ? `<span class="badge muted">${STATUS_LABEL[it.status]}</span>` : ""}</span>
        <span class="value">${total != null ? money(total)
          : it.melt_value != null ? `<span class="muted">melt ${money(it.melt_value * (it.quantity || 1))}</span>` : ""}</span>
      </div>
    </div></a>`;
}

/* ---------------- tree view ---------------- */
const METAL_ORDER = ["Gold", "Silver", "Platinum", "Palladium", "Copper", "Base metal", "Paper money", "Mixed (sets)", "Not set"];
function metalGroup(i) {
  if (i.category === "banknote") return "Paper money";
  if (METAL_SYM[i.main_metal]) return i.main_metal;
  if (i.main_metal || i.composition) return "Base metal";
  return i.category === "set" ? "Mixed (sets)" : "";
}
// field: label, how to read it from an item, and whether "rename everywhere" applies.
const TREE_FIELDS = {
  country: { label: "Country", get: i => i.country, rename: true },
  type: { label: "Type", get: i => CAT_LABEL[i.category],
          order: () => state.config.categories.map(c => CAT_LABEL[c]) },
  metal: { label: "Metal", get: metalGroup, order: () => METAL_ORDER },
  denomination: { label: "Denomination", get: i => i.denomination, rename: true, value: faceValue },
  series: { label: "Series / type", get: i => i.series, rename: true },
  decade: { label: "Decade", get: i => /^\d{4}/.test(i.year || "") ? i.year.slice(0, 3) + "0s" : "", numeric: true },
  year: { label: "Year", get: i => i.year, numeric: true },
  mint_mark: { label: "Mint mark", get: i => i.mint_mark, rename: true },
  district: { label: "Fed district", get: i => i.category === "banknote" ? i.district : "",
              order: () => state.config.districts },
  strike: { label: "Strike", get: i => i.category === "banknote" ? "" : i.strike,
            order: () => state.config.strikes },
  grading_service: { label: "Grading service", get: i => i.grading_service, rename: true },
  storage_location: { label: "Storage location", get: i => i.storage_location, rename: true },
  composition: { label: "Composition", get: i => i.composition, rename: true },
  status: { label: "Status", get: i => STATUS_LABEL[i.status], order: () => Object.values(STATUS_LABEL) },
};
const TREE_PRESETS = [
  ["country,type,denomination", "Country › Type › Denomination"],
  ["country,type,series", "Country › Type › Series"],
  ["metal,country,type", "Metal › Country › Type"],
  ["metal,type,denomination", "Metal › Type › Denomination"],
  ["type,country,denomination", "Type › Country › Denomination"],
  ["type,district,denomination", "Type › Fed district › Denomination"],
  ["storage_location,type", "Storage location › Type"],
  ["decade,year", "Decade › Year"],
  ["strike,country", "Strike › Country"],
];
const NOT_SET = "Not set";

function treeLevels() {
  const L = state.list;
  const levels = (L.treeLevels || TREE_PRESETS[0][0]).split(",").filter(f => TREE_FIELDS[f]);
  return levels.length ? levels.slice(0, 3) : TREE_PRESETS[0][0].split(",");
}
function treeOpenKey() { return "treeOpen:" + treeLevels().join(","); }
function loadOpen() {
  try { return new Set(JSON.parse(localStorage.getItem(treeOpenKey()) || "[]")); } catch { return new Set(); }
}
function saveOpen(set) {
  try { localStorage.setItem(treeOpenKey(), JSON.stringify([...set].slice(-500))); } catch {}
}

// "1 Cent" → 0.01, "25 Cents" → 0.25, "Half Dollar" → 0.5, "$20" / "20 Dollars" → 20; null if unknown.
function faceValue(label) {
  const t = String(label).toLowerCase().replace(/,/g, "");
  const n = parseFloat((t.match(/\d+(\.\d+)?/) || [])[0]);
  const qty = isNaN(n) ? (/half/.test(t) ? 0.5 : /quarter/.test(t) ? 0.25 : 1) : n;
  if (/cent|penny|pennies|¢/.test(t)) return qty / 100;
  if (/dime/.test(t)) return qty * 0.1;
  if (/nickel/.test(t)) return qty * 0.05;
  if (/quarter/.test(t) && !/dollar/.test(t)) return qty * 0.25;
  if (/half dollar/.test(t)) return isNaN(n) ? 0.5 : qty * 0.5;
  if (/dollar|\$/.test(t)) return qty;
  return null;
}

function sortLabels(field, labels) {
  const f = TREE_FIELDS[field];
  if (f.value) {
    return labels.sort((a, b) => {
      if (a === NOT_SET) return 1;
      if (b === NOT_SET) return -1;
      const va = f.value(a), vb = f.value(b);
      if (va != null && vb != null && va !== vb) return va - vb;
      if ((va == null) !== (vb == null)) return va == null ? 1 : -1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    });
  }
  const order = f.order ? f.order() : null;
  return labels.sort((a, b) => {
    if (a === NOT_SET) return 1;
    if (b === NOT_SET) return -1;
    if (order) {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    }
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  });
}

// Work out what each item adds to totals (same rules as the Summary page).
function treePrepare(items) {
  const byId = Object.fromEntries(items.map(i => [i.id, i]));
  for (const i of items) {
    const qty = i.quantity || 1, parent = byId[i.set_id];
    i._container = i.category === "set" && (i.piece_count > 0 || items.some(c => c.set_id === i.id));
    i._pieces = i._container ? 0 : qty;
    i._value = i.current_value == null || (parent && parent.current_value != null) ? 0 : qty * i.current_value;
    i._melt = i._container ? 0 : (i.melt_value || 0) * qty;
    i._ozt = !i._container && PRECIOUS.includes(i.main_metal) && i.main_pure_g ? (i.main_pure_g * qty) / 31.1034768 : 0;
  }
  return byId;
}

function buildTree(items, levels, nestSets, byId) {
  // With sets nested, a set's pieces live inside the set, not in the groups.
  const top = nestSets ? items.filter(i => !(i.set_id && byId[i.set_id] && byId[i.set_id].category === "set")) : items;
  const kidsOf = {};
  if (nestSets) for (const i of items) if (i.set_id && byId[i.set_id]) (kidsOf[i.set_id] ||= []).push(i);

  function totals(list) {
    const t = { pieces: 0, value: 0, melt: 0, ozt: 0, entries: 0 };
    const add = i => { t.pieces += i._pieces; t.value += i._value; t.melt += i._melt; t.ozt += i._ozt; t.entries++;
      (kidsOf[i.id] || []).forEach(add); };
    list.forEach(add);
    return t;
  }
  function group(list, depth, path) {
    if (depth === levels.length) return { leaves: list };
    const field = levels[depth], buckets = new Map();
    for (const i of list) {
      const label = String(TREE_FIELDS[field].get(i) || "").trim() || NOT_SET;
      if (!buckets.has(label)) buckets.set(label, []);
      buckets.get(label).push(i);
    }
    // Nothing here has a value for this level (e.g. sets have no denomination): skip it.
    if (buckets.size === 1 && buckets.has(NOT_SET)) return group(list, depth + 1, path);
    return {
      branches: sortLabels(field, [...buckets.keys()]).map(label => {
        const key = path + "/" + field + "=" + label;
        const sub = buckets.get(label);
        return { key, field, label, raw: label === NOT_SET ? "" : label, depth, totals: totals(sub),
                 ...group(sub, depth + 1, key) };
      }),
    };
  }
  return { root: group(top, 0, ""), kidsOf };
}

function treeMeta(t, field) {
  const parts = [`${num(t.pieces)} pc${t.pieces === 1 ? "" : "s"}`];
  if (t.value) parts.push(money(t.value, { whole: t.value >= 1000 }));
  if (field === "metal" && t.ozt) parts.push(`${t.ozt.toFixed(t.ozt < 10 ? 3 : 1)} oz t`);
  if (field === "metal" && t.melt) parts.push(`melt ${money(t.melt, { whole: t.melt >= 1000 })}`);
  return parts.join(" · ");
}

// "1921-D Morgan Dollar $1 United States" under United States › $1 → "1921-D Morgan Dollar".
function shortTitle(title, ancestors) {
  let t = String(title || "");
  for (const a of ancestors) {
    if (!a || a.length < 2) continue;
    const re = new RegExp(`(^|\\s)${a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "g");
    const next = t.replace(re, "$1").replace(/\s{2,}/g, " ").trim();
    if (next.length >= 2) t = next;
  }
  return t;
}

function leafRow(i, depth, kidsOf, open, forceOpen, ancestors = []) {
  const g = gradeText(i);
  const kids = kidsOf[i.id] || [];
  const isOpen = forceOpen || open.has("set:" + i.id);
  const val = i._value ? money(i._value) : i._melt ? `<span class="muted">melt ${money(i._melt)}</span>`
    : i._container ? `<span class="muted">see pieces</span>` : "";
  const sub = [kids.length ? `${kids.length} piece${kids.length === 1 ? "" : "s"}` : "",
    i._container && !kids.length ? "pieces listed separately" : "",
    i.status !== "owned" ? STATUS_LABEL[i.status] : ""].filter(Boolean).join(" · ");
  return `<div class="tleaf" style="--d:${depth}">
      ${kids.length ? `<button class="caret ${isOpen ? "open" : ""}" data-toggle="set:${i.id}" aria-label="Show pieces">▸</button>` : `<span class="caret-sp"></span>`}
      <a class="tleaf-link" href="#/item/${i.id}">
        <span class="tthumb">${i.cover ? `<img loading="lazy" src="${esc(i.cover)}" alt=""${i.category === "banknote" ? ' class="wide"' : ""}>` : `<img class="ph" src="/icon.svg" alt="">`}</span>
        <span class="tlabel" title="#${i.id} ${esc(i.title)}"><span class="idtag">#${i.id}</span> ${esc(shortTitle(i.title, ancestors))}${i.quantity > 1 ? ` <span class="muted">×${i.quantity}</span>` : ""}
          ${sub ? `<small>${esc(sub)}</small>` : ""}
          ${g || (i.strike && i.strike !== "Business strike") ? `<small class="mob-only">${esc([g, i.strike !== "Business strike" ? i.strike : ""].filter(Boolean).join(" · "))}</small>` : ""}</span>
        <span class="tbadges">${i.strike && i.strike !== "Business strike" ? `<span class="badge strike">${esc(i.strike)}</span>` : ""}${g ? `<span class="badge">${esc(g)}</span>` : ""}</span>
        <span class="tval">${val}</span>
      </a>
    </div>
    ${kids.length ? `<div class="tkids" ${isOpen ? "" : "hidden"} data-kids="set:${i.id}">${kids.map(k => leafRow(k, depth + 1, kidsOf, open, forceOpen, ancestors)).join("")}</div>` : ""}`;
}

function branchHtml(node, kidsOf, open, forceOpen, ancestors = []) {
  // Only country/denomination are dropped from names (never e.g. "Silver" in "Silver Eagle").
  const anc = ["country", "denomination"].includes(node.field) ? [...ancestors, node.raw] : ancestors;
  const isOpen = forceOpen || open.has(node.key);
  const canRename = TREE_FIELDS[node.field].rename && node.raw;
  const inner = node.branches ? node.branches.map(b => branchHtml(b, kidsOf, open, forceOpen, anc)).join("")
    : node.leaves.map(i => leafRow(i, node.depth + 1, kidsOf, open, forceOpen, anc)).join("");
  return `<div class="tbranch" style="--d:${node.depth}">
      <button class="trow" data-toggle="${esc(node.key)}">
        <span class="caret ${isOpen ? "open" : ""}">▸</span>
        <span class="tlabel">${node.raw ? esc(node.label) : `<span class="muted">${NOT_SET}</span>`}</span>
        <span class="tmeta">${treeMeta(node.totals, node.field)}</span>
      </button>
      ${canRename ? `<button class="tmenu" title="Rename everywhere" data-rename-field="${node.field}" data-rename-value="${esc(node.raw)}">✎</button>` : ""}
    </div>
    <div class="tkids" ${isOpen ? "" : "hidden"} data-kids="${esc(node.key)}">${inner}</div>`;
}

function renderTree(items, box) {
  const L = state.list;
  const levels = treeLevels();
  // Coins in a set show inside the set unless switched off (always off for metal groupings).
  const byMetal = levels.includes("metal");
  // With the Sets filter on, coins always stay inside their sets (they're only here because of them).
  const setsOnly = L.category === "set";
  const nestSets = !byMetal && (setsOnly || L.treeNest !== false);
  const byId = treePrepare(items);
  const { root, kidsOf } = buildTree(items, levels, nestSets, byId);
  const open = loadOpen();
  const filtering = !!(L.q || L.strike);
  if (!open.size && root.branches.length === 1) open.add(root.branches[0].key);
  const custom = L.treeCustom || !TREE_PRESETS.some(([v]) => v === levels.join(","));
  const fieldOpts = sel => Object.entries(TREE_FIELDS).map(([k, f]) =>
    `<option value="${k}" ${k === sel ? "selected" : ""}>${f.label}</option>`).join("");
  const slot = $("#treeslot");
  slot.innerHTML = `
    <div class="treebar">
      <select id="grouping" aria-label="Group by">
        ${TREE_PRESETS.map(([v, l]) => `<option value="${v}" ${!custom && v === levels.join(",") ? "selected" : ""}>${l}</option>`).join("")}
        <option value="custom" ${custom ? "selected" : ""}>Custom…</option>
      </select>
      <button class="btn small" id="expandall">Expand all</button>
      <button class="btn small" id="collapseall">Collapse</button>
      ${byMetal || setsOnly ? "" : `<label class="tcheck"><input type="checkbox" id="nestsets" ${nestSets ? "checked" : ""}> Show coins inside their sets</label>`}
    </div>
    ${custom ? `<div class="treebar custom">
      ${[0, 1, 2].map(n => `<select data-level="${n}" aria-label="Level ${n + 1}">
        ${n ? `<option value="">— none —</option>` : ""}${fieldOpts(levels[n])}</select>`).join(`<span class="muted">›</span>`)}
    </div>` : ""}`;
  box.innerHTML = `
    ${byMetal ? `<p class="muted tnote">Grouped by metal, so coins in sets are shown with their metal rather than inside their set.</p>`
      : !nestSets ? `<p class="muted tnote">Coins from sets are grouped with your other coins; sets are listed under Sets.</p>` : ""}
    <div class="tree">${root.branches.map(b => branchHtml(b, kidsOf, open, filtering)).join("")}</div>`;

  setNav($$(".tleaf-link", box).map(a => +a.getAttribute("href").split("/").pop()));

  $("#grouping").addEventListener("change", e => {
    L.treeCustom = e.target.value === "custom";   // custom starts from the current levels
    if (!L.treeCustom) L.treeLevels = e.target.value;
    localStorage.setItem("listPrefs", JSON.stringify(L));
    renderTree(items, box);
  });
  $$("[data-level]", slot).forEach(s => s.addEventListener("change", () => {
    const picked = $$("[data-level]", slot).map(x => x.value).filter(Boolean);
    L.treeLevels = [...new Set(picked)].join(",");
    localStorage.setItem("listPrefs", JSON.stringify(L));
    renderTree(items, box);
  }));
  $("#nestsets")?.addEventListener("change", e => {
    L.treeNest = e.target.checked;
    localStorage.setItem("listPrefs", JSON.stringify(L));
    renderTree(items, box);
  });
  $("#expandall").addEventListener("click", () => {
    $$("[data-toggle]", box).forEach(b => open.add(b.dataset.toggle));
    saveOpen(open); renderTree(items, box);
  });
  $("#collapseall").addEventListener("click", () => { open.clear(); saveOpen(open); renderTree(items, box); });
  $$("[data-toggle]", box).forEach(b => b.addEventListener("click", e => {
    e.preventDefault();
    const key = b.dataset.toggle;
    const kids = box.querySelector(`[data-kids="${CSS.escape(key)}"]`);
    const nowOpen = kids.hidden;
    kids.hidden = !nowOpen;
    (b.classList.contains("caret") ? b : $(".caret", b)).classList.toggle("open", nowOpen);
    nowOpen ? open.add(key) : open.delete(key);
    saveOpen(open);
  }));
  $$("[data-rename-field]", box).forEach(b => b.addEventListener("click", async () => {
    const field = b.dataset.renameField, old = b.dataset.renameValue;
    const label = TREE_FIELDS[field].label.toLowerCase();
    const nv = prompt(`Change ${label} "${old}" to what?\n\nThis updates every item in your collection that has "${old}" (not just the ones shown). Use an existing name to merge them.`, old);
    if (nv === null || nv.trim() === old) return;
    try {
      const r = await api("/api/rename", { method: "POST", json: { field, old, new: nv.trim() } });
      state.options = null;
      toast(`Updated ${r.changed} item${r.changed === 1 ? "" : "s"}`);
      loadResults();
    } catch (err) { toast(err.message); }
  }));
}

/* ---------------- previous / next ---------------- */
// The Collection page remembers the order it showed; item pages step through it.
function setNav(ids) {
  try { sessionStorage.setItem("navIds", JSON.stringify([...new Set(ids)])); } catch {}
}
async function navIds(id) {
  let ids = [];
  try { ids = JSON.parse(sessionStorage.getItem("navIds") || "[]"); } catch {}
  if (ids.includes(id)) return ids;
  // Opened directly (bookmark, new tab…): use the Collection's current filters and sort.
  const L = state.list, p = new URLSearchParams();
  for (const k of ["q", "category", "status", "strike", "sort", "dir"]) if (L[k]) p.set(k, L[k]);
  try {
    ids = (await api("/api/items?" + p)).map(i => i.id);
    if (!ids.includes(id)) ids = (await api("/api/items?sort=" + (L.sort || "updated_at") + "&dir=" + (L.dir || "desc"))).map(i => i.id);
  } catch { return []; }
  setNav(ids);
  return ids;
}
function goItem(id) { location.replace(`#/item/${id}`); }   // replace: Back still returns to the list
document.addEventListener("keydown", e => {
  if (!location.hash.startsWith("#/item/") || e.altKey || e.ctrlKey || e.metaKey) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
  if (document.querySelector(".lightbox")) return;
  const btn = e.key === "ArrowLeft" ? $("#navprev") : e.key === "ArrowRight" ? $("#navnext") : null;
  if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
});

/* ---------------- detail ---------------- */
const FACTS = [
  ["category", "Type", v => CAT_ONE[v]], ["status", "Status", v => STATUS_LABEL[v]],
  ["country", "Country"], ["denomination", "Denomination"], ["year", "Year"], ["mint_mark", "Mint mark"],
  ["series", "Series / type"], ["variety", "Variety / error"], ["catalog_number", "Catalog #"],
  ["district", "Federal Reserve district"], ["serial_number", "Serial #"], ["signatures", "Signatures"],
  ["composition", "Composition"], ["weight_g", "Weight", v => weightText(v)],
  ["strike", "Strike / finish"], ["grade", "Grade"], ["grading_service", "Grading service"], ["cert_number", "Cert #"],
  ["quantity", "Quantity"], ["purchase_date", "Purchased"], ["purchase_source", "Bought from"],
  ["value_date", "Value as of"], ["sold_price", "Sold for", v => money(v)], ["sold_date", "Sold on"],
  ["storage_location", "Stored in"], ["tags", "Tags"],
  ["created_at", "Added", v => v.slice(0, 10)], ["updated_at", "Last changed", v => v.slice(0, 10)],
];

async function renderDetail(id) {
  view.innerHTML = `<div class="loading">Loading…</div>`;
  const it = await api(`/api/items/${id}`);
  const qty = it.quantity || 1;
  const cost = it.purchase_price != null ? it.purchase_price * qty : null;
  const val = it.current_value != null ? it.current_value * qty : null;
  const gain = cost != null && val != null ? val - cost : null;
  const pct = gain != null && cost ? (gain / cost) * 100 : null;
  const melt = it.melt_value != null ? it.melt_value * qty : null;
  const metalFacts = [];
  for (const b of it.breakdown || []) {
    const parts = [`${+b.pct.toFixed(4)}%${b.balance ? " (balance)" : ""}`];
    if (b.grams != null) parts.push(`${b.grams.toFixed(3)} g`);
    if (b.grams != null && b.unit !== "g") parts.push(`${b.units.toFixed(b.unit === "lb" ? 5 : 4)} ${b.unit}`);
    if (b.melt != null) parts.push(`melt ${money(b.melt)}`);
    metalFacts.push([b.metal + (b.grams != null && qty > 1 ? " (each)" : ""), parts.join(" · ")]);
  }
  if (it.value_source === "melt") metalFacts.push(["Value set by",
    `Spot price${it.melt_premium_pct ? ` + ${it.melt_premium_pct}% premium` : ""} (updates automatically)`]);

  view.innerHTML = `
    <div class="itemnav">
      ${it.set_id ? `<a class="crumb" href="#/item/${it.set_id}">← Part of ${esc(it.set_title || "set")}</a>` : `<a class="crumb" href="#/">← Collection</a>`}
      <span class="spacer"></span>
      <span class="navpos muted" id="navpos"></span>
      <button class="btn small" id="navprev" disabled title="Previous (← key)">‹ Previous</button>
      <button class="btn small" id="navnext" disabled title="Next (→ key)">Next ›</button>
    </div>
    <h1><span class="idtag">#${it.id}</span> ${esc(it.title)}</h1>
    <div class="detail">
      <div class="gallery">
        <div class="main" id="mainphoto"></div>
        <div class="strip" id="strip"></div>
        <div class="photo-tools">
          <label class="btn small">📷 Take photo<input type="file" accept="image/*" capture="environment" id="cam"></label>
          <label class="btn small">🖼 Add photos<input type="file" accept="image/*" multiple id="pick"></label>
          <button class="btn small" id="cover" hidden>Make cover</button>
          <button class="btn small" id="relabel" hidden>Label</button>
          <button class="btn small danger" id="delphoto" hidden>Delete photo</button>
        </div>
      </div>
      <div>
        <div class="money ${melt != null ? "four" : ""}">
          <div><small>Cost${qty > 1 ? " (total)" : ""}</small><b>${money(cost)}</b></div>
          <div><small>Value${qty > 1 ? " (total)" : ""}</small><b>${money(val)}</b></div>
          <div><small>Gain</small><b class="${gain > 0 ? "up" : gain < 0 ? "down" : ""}">${gain != null ? money(gain) : "—"}${pct != null ? ` <small style="display:inline">${pct.toFixed(0)}%</small>` : ""}</b></div>
          ${melt != null ? `<div title="Metal content at today's spot price"><small>Melt${qty > 1 ? " (total)" : ""}</small><b>${money(melt)}</b></div>` : ""}
        </div>
        <div class="facts"><dl>${FACTS.filter(([k]) => it[k] !== null && it[k] !== "" && it[k] !== undefined)
          .map(([k, l, f]) => `<dt>${l}</dt><dd>${esc(f ? f(it[k]) : it[k])}</dd>`).join("")}
          ${metalFacts.map(([l, v]) => `<dt>${esc(l)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></div>
        ${it.notes ? `<h2>Notes</h2><div class="notes">${esc(it.notes)}</div>` : ""}
        ${it.category === "set" ? `
          <h2>Pieces in this set (${it.pieces.length})</h2>
          <div class="facts pieces">${it.pieces.map(p => `<a href="#/item/${p.id}">
            <span><span class="idtag">#${p.id}</span> ${esc(p.title)}${p.grade ? ` <span class="badge">${esc(p.grade)}</span>` : ""}</span>
            <span class="value">${p.current_value != null ? money(p.current_value * (p.quantity || 1)) : ""}</span></a>`).join("")
            || `<div style="padding:12px 14px;color:var(--muted)">No pieces listed yet. Add them if you want to track each one.</div>`}</div>
          <div style="margin-top:10px"><a class="btn small" href="#/new?set=${it.id}">+ Add piece to this set</a></div>` : ""}
        <div class="row" style="margin-top:18px">
          <a class="btn primary" href="#/edit/${it.id}">Edit</a>
          <button class="btn" id="dup">Duplicate</button>
          <span class="spacer"></span>
          <button class="btn danger" id="del">Delete</button>
        </div>
      </div>
    </div>`;

  navIds(id).then(ids => {
    const n = ids.indexOf(id);
    if (n < 0 || !$("#navprev")) return;
    $("#navpos").textContent = `${n + 1} of ${ids.length}`;
    const prev = $("#navprev"), next = $("#navnext");
    prev.disabled = n === 0; next.disabled = n === ids.length - 1;
    prev.onclick = () => goItem(ids[n - 1]);
    next.onclick = () => goItem(ids[n + 1]);
  });

  let photos = it.photos, current = 0;
  function drawPhotos() {
    const main = $("#mainphoto");
    if (!photos.length) {
      main.innerHTML = placeholder;
      $("#strip").innerHTML = "";
    } else {
      current = Math.min(current, photos.length - 1);
      main.innerHTML = `<img src="${esc(photos[current].url)}" alt="${esc(photos[current].label)}">`;
      $("img", main).addEventListener("click", () => {
        const lb = document.createElement("div");
        lb.className = "lightbox";
        lb.innerHTML = `<img src="${esc(photos[current].url)}" alt="">`;
        lb.addEventListener("click", () => lb.remove());
        document.body.append(lb);
      });
      $("#strip").innerHTML = photos.length > 1 || photos[0].label ? photos.map((p, i) =>
        `<button class="${i === current ? "on" : ""}" data-i="${i}"><img src="${esc(p.thumb)}" alt="">${p.label ? `<span class="lbl">${esc(p.label)}</span>` : ""}</button>`).join("") : "";
      $$("#strip button").forEach(b => b.addEventListener("click", () => { current = +b.dataset.i; drawPhotos(); }));
    }
    $("#delphoto").hidden = !photos.length;
    $("#relabel").hidden = !photos.length;
    $("#cover").hidden = photos.length < 2 || current === 0;
  }
  drawPhotos();

  async function upload(files) {
    if (!files.length) return;
    const label = photos.length === 0 ? (it.category === "banknote" ? "Front" : "Obverse")
      : photos.length === 1 ? (it.category === "banknote" ? "Back" : "Reverse") : "";
    const fd = new FormData();
    for (const f of files) fd.append("photo", f);
    if (files.length === 1) fd.append("label", label);
    toast("Uploading…");
    photos = await api(`/api/items/${id}/photos`, { method: "POST", body: fd });
    current = photos.length - 1;
    drawPhotos();
    toast("Photo added");
  }
  $("#cam").addEventListener("change", e => upload([...e.target.files]).catch(err => toast(err.message)));
  $("#pick").addEventListener("change", e => upload([...e.target.files]).catch(err => toast(err.message)));
  $("#delphoto").addEventListener("click", async () => {
    if (!confirm("Delete this photo?")) return;
    await api(`/api/photos/${photos[current].id}`, { method: "DELETE" });
    photos.splice(current, 1); current = 0; drawPhotos();
  });
  $("#relabel").addEventListener("click", async () => {
    const l = prompt("Photo label (e.g. Obverse, Reverse, Slab, Edge):", photos[current].label || "");
    if (l === null) return;
    photos = await api(`/api/photos/${photos[current].id}`, { method: "PUT", json: { label: l } });
    drawPhotos();
  });
  $("#cover").addEventListener("click", async () => {
    photos = await api(`/api/photos/${photos[current].id}`, { method: "PUT", json: { make_cover: true } });
    current = 0; drawPhotos(); toast("Cover photo set");
  });
  $("#dup").addEventListener("click", async () => {
    const copy = await api(`/api/items/${id}/duplicate`, { method: "POST" });
    toast("Duplicated – edit the copy");
    location.hash = `#/edit/${copy.id}`;
  });
  $("#del").addEventListener("click", async () => {
    const extra = it.category === "set" && it.pieces.length ? `\n\nThe ${it.pieces.length} pieces in it will be kept, just no longer linked to the set.` : "";
    if (!confirm(`Delete "${it.title}" and its photos?${extra}`)) return;
    await api(`/api/items/${id}`, { method: "DELETE" });
    state.options = null;
    toast("Deleted");
    location.hash = it.set_id ? `#/item/${it.set_id}` : "#/";
  });
}

/* ---------------- add / edit form ---------------- */
// [field, label, type, opts] – opts.cats limits a field to some categories.
const FORM = [
  ["What is it", [
    ["title", "Name (leave blank to build it from year, mint, series…)", "text", { wide: 1 }],
    ["country", "Country", "list"],
    ["denomination", "Denomination", "list", { ph: "e.g. 1 Dollar, 25 Cents, $20" }],
    ["year", "Year", "text", { ph: "e.g. 1921, ND, 1957-A", mode: "text" }],
    ["mint_mark", "Mint mark", "list", { ph: "P, D, S, CC, W…", noteLabel: "Block / district letter" }],
    ["series", "Series / type", "list", { ph: "e.g. Morgan Dollar", noteLabel: "Series / note type", notePh: "e.g. 1957 Silver Certificate" }],
    ["variety", "Variety / error", "text", { ph: "e.g. VAM-1, DDO, Star note" }],
    ["catalog_number", "Catalog #", "text", { ph: "KM#, Red Book #…", notePh: "Pick #, Friedberg #…" }],
  ]],
  ["Paper money", [
    ["district", "Federal Reserve district", "district", { cats: ["banknote"] }],
    ["serial_number", "Serial number", "text", { cats: ["banknote"], ph: "e.g. B12345678C" }],
    ["signatures", "Signatures", "text", { cats: ["banknote"] }],
  ], ["banknote"]],
  ["Material", [
    ["preset", "Quick fill from a common coin or bar", "preset", { wide: 1, cats: ["coin", "bullion", "token", "medal", "set", "other"] }],
    ["weight_g", "Weight (whole coin)", "weight", { wide: 1, cats: ["coin", "bullion", "token", "medal", "set", "other"] }],
    ["metals", "Metal content", "metals", { wide: 1, cats: ["coin", "bullion", "token", "medal", "set", "other"] }],
    ["composition", "Composition (filled in from metal content)", "list", { wide: 1, notLabel: "Paper / polymer" }],
  ]],
  ["Grade", [
    ["strike", "Strike / finish", "strike", { cats: ["coin", "token", "medal", "bullion", "set", "other"] }],
    ["grade", "Grade", "list", { ph: "e.g. MS-65, PR-69 DCAM, VF-30" }],
    ["grading_service", "Grading service", "list"],
    ["cert_number", "Cert #", "text"],
  ]],
  ["Money", [
    ["quantity", "Quantity", "number", { step: "1", min: "1" }],
    ["purchase_price", "Cost (each)", "number", { step: "0.01" }],
    ["purchase_date", "Purchase date", "date"],
    ["purchase_source", "Bought from", "list", { ph: "Dealer, show, eBay, inherited…" }],
    ["value_source", "How is value set?", "valuesource"],
    ["melt_premium_pct", "Premium over melt (%)", "number", { step: "any", ph: "e.g. 5, or blank for 0", vs: "melt" }],
    ["current_value", "Value (each)", "number", { step: "0.01" }],
    ["meltpreview", "", "meltpreview", { wide: 1 }],
    ["value_date", "Value as of", "date"],
    ["sold_price", "Sold for (each)", "number", { step: "0.01", status: "sold" }],
    ["sold_date", "Sold on", "date", { status: "sold" }],
  ]],
  ["Organize", [
    ["set_id", "Part of set", "set"],
    ["storage_location", "Stored in", "list", { ph: "Album 2, Safe box A…" }],
    ["tags", "Tags (comma separated)", "text", { ph: "e.g. silver, key date, gift" }],
    ["notes", "Notes", "textarea", { wide: 1 }],
  ]],
];

async function renderForm(id, params = new URLSearchParams()) {
  view.innerHTML = `<div class="loading">Loading…</div>`;
  const [opts, metalsResp, it] = await Promise.all([
    loadOptions(true),
    api("/api/metals").catch(() => ({ prices: [] })),
    id ? api(`/api/items/${id}`) : Promise.resolve({
      category: params.get("cat") || (params.get("set") ? "coin" : (state.list.category || "coin")),
      status: state.list.status === "wishlist" ? "wishlist" : "owned",
      quantity: 1, set_id: params.get("set") ? +params.get("set") : null,
    }),
  ]);
  const dl = (f) => `<datalist id="dl-${f}">${(opts[f] || []).map(v => `<option value="${esc(v)}">`).join("")}</datalist>`;
  const input = ([f, label, type, o = {}]) => {
    const v = it[f] ?? "";
    let ctl;
    if (type === "textarea") ctl = `<textarea name="${f}" id="f-${f}">${esc(v)}</textarea>`;
    else if (type === "weight") ctl = `<div class="weightrow">
        <input id="f-weight_val" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 8.1, 1, 1/10">
        <select id="f-weight_unit" aria-label="Weight unit">${WEIGHT_UNITS.map(([u, l]) => `<option value="${u}">${l}</option>`).join("")}</select>
      </div><input type="hidden" name="weight_g" id="f-weight_g" value="${esc(v)}"><small id="weighthint" class="muted weighthint"></small>`;
    else if (type === "metals") ctl = `<div id="metalrows" class="metalrows"></div>
        <div class="row metalfoot"><button type="button" class="btn small" id="addmetal">+ Add metal</button>
        <span id="metaltotal" class="muted"></span></div>
        <input type="hidden" name="metals" id="f-metals">`;
    else if (type === "preset") ctl = `<select id="f-preset"><option value="">Choose to fill weight and metal content…</option>
        ${PRESETS.map(([g, list], gi) => `<optgroup label="${esc(g)}">${list.map((p, pi) =>
          `<option value="${gi}:${pi}">${esc(p[0])}</option>`).join("")}</optgroup>`).join("")}</select>`;
    else if (type === "district") {
      const list = [...state.config.districts];
      if (v && !list.includes(v)) list.push(v);
      ctl = `<select name="district" id="f-district"><option value="">— none (not a Federal Reserve Note) —</option>
        ${list.map(x => `<option ${x === v ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
    }
    else if (type === "strike") {
      const list = [...state.config.strikes];
      if (v && !list.includes(v)) list.push(v);
      ctl = `<select name="strike" id="f-strike"><option value="">— not set —</option>
        ${list.map(x => `<option ${x === v ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
    }
    else if (type === "valuesource") ctl = `<select name="value_source" id="f-value_source">
        <option value="manual" ${v !== "melt" ? "selected" : ""}>I'll enter it</option>
        <option value="melt" ${v === "melt" ? "selected" : ""}>Follow spot price (melt + premium)</option></select>`;
    else if (type === "meltpreview") return `<div class="field wide melt-preview" id="meltpreview"></div>`;
    else if (type === "set") ctl = `<select name="set_id" id="f-set_id"><option value="">— none —</option>
        ${opts.sets.filter(s => s.id !== id).map(s => `<option value="${s.id}" ${+v === s.id ? "selected" : ""}>#${s.id} ${esc(s.title)}</option>`).join("")}</select>`;
    else ctl = `<input name="${f}" id="f-${f}" type="${type === "list" ? "text" : type}" value="${esc(v)}"
        ${type === "list" ? `list="dl-${f}" autocomplete="off"` : ""}
        ${o.ph ? `placeholder="${esc(o.ph)}"` : ""} ${o.step ? `step="${o.step}"` : ""} ${o.min ? `min="${o.min}"` : ""}
        ${type === "number" ? `inputmode="decimal"` : ""}>`;
    return `<div class="field ${o.wide ? "wide" : ""}" data-field="${f}" ${o.cats ? `data-cats="${o.cats.join(" ")}"` : ""} ${o.vs ? `data-vs="${o.vs}"` : ""} ${o.status ? `data-status="${o.status}"` : ""}>
      <label for="f-${f === "weight_g" ? "weight_val" : f}">${esc(label)}</label>${ctl}${type === "list" ? dl(f) : ""}</div>`;
  };

  view.innerHTML = `
    <a class="crumb" href="${id ? `#/item/${id}` : "#/"}">← ${id ? "Back to item" : "Collection"}</a>
    <h1>${id ? `Edit <span class="idtag">#${id}</span> ` + esc(it.title) : "Add to collection"}</h1>
    <form class="form" id="form" autocomplete="off">
      <div class="seg" role="radiogroup" aria-label="Type">
        ${state.config.categories.map(c => `<label><input type="radio" name="category" value="${c}" ${it.category === c ? "checked" : ""}><span>${CAT_ONE[c]}</span></label>`).join("")}
      </div>
      <div class="seg" role="radiogroup" aria-label="Status">
        ${state.config.statuses.map(s => `<label><input type="radio" name="status" value="${s}" ${it.status === s ? "checked" : ""}><span>${STATUS_LABEL[s]}</span></label>`).join("")}
      </div>
      ${FORM.map(([legend, fields, cats]) => `
        <fieldset ${cats ? `data-cats="${cats.join(" ")}"` : ""}><legend>${legend}</legend>
          <div class="fields">${fields.map(input).join("")}</div>
        </fieldset>`).join("")}
      ${!id ? `<fieldset><legend>Photos</legend>
        <p style="margin:0 0 10px;color:var(--muted);font-size:.9rem">Optional. The first photo is the obverse/front, the second the reverse/back.</p>
        <div class="row" style="margin-bottom:10px">
          <label class="btn small">📷 Take photo<input type="file" accept="image/*" capture="environment" id="newcam" hidden></label>
          <label class="btn small">🖼 Choose photos<input type="file" accept="image/*" multiple id="newpick" hidden></label>
          <span id="queued" style="color:var(--muted);font-size:.9rem"></span>
        </div></fieldset>` : ""}
      <div class="sticky-actions">
        <button class="btn primary" type="submit" style="flex:1;max-width:260px">${id ? "Save changes" : "Add item"}</button>
        ${!id ? `<button class="btn" type="button" id="saveadd">Save & add another</button>` : ""}
        <a class="btn desktop-only" href="${id ? `#/item/${id}` : "#/"}">Cancel</a>
      </div>
    </form>`;

  const form = $("#form");
  const queued = [];
  function syncCategory() {
    const cat = form.category.value, status = form.status.value;
    $$("[data-cats]", form).forEach(el => { el.style.display = el.dataset.cats.split(" ").includes(cat) ? "" : "none"; });
    $$("[data-status]", form).forEach(el => { el.style.display = el.dataset.status === status ? "" : "none"; });
    $('[data-field="set_id"]', form).style.display = cat === "set" ? "none" : "";
    const isNote = cat === "banknote";
    const setLabel = (f, a, b) => { $(`[data-field="${f}"] label`, form).textContent = isNote ? b : a; };
    setLabel("mint_mark", "Mint mark", "Block letters (optional)");
    setLabel("series", "Series / type", "Series / note type");
    setLabel("composition", "Composition", "Paper / polymer");
    $("#f-catalog_number").placeholder = isNote ? "Pick #, Friedberg #…" : "KM#, Red Book #…";
    $("#f-series").placeholder = isNote ? "e.g. 1957 Silver Certificate" : cat === "set" ? "e.g. 1964 Proof Set" : "e.g. Morgan Dollar";
  }
  form.addEventListener("change", e => { if (["category", "status"].includes(e.target.name)) syncCategory(); });
  syncCategory();

  const prices = priceMap(metalsResp);

  // ----- metal content editor -----
  let mrows = parseMetals(it.metals).map(r => ({ metal: r.metal, pct: r.pct }));
  if (!mrows.length && it.composition) mrows = rowsFromComposition(it.composition, normFine(it.fineness));
  let compAuto = !form.composition.value || (mrows.length && form.composition.value === compositionText(mrows));
  form.composition.addEventListener("input", () => { compAuto = !form.composition.value; });
  const metalOpts = sel => `<option value="">Metal…</option>` + state.config.metal_names.map(m =>
    `<option ${m === sel ? "selected" : ""}>${esc(m)}</option>`).join("");
  function drawMetalRows() {
    const box = $("#metalrows");
    box.innerHTML = mrows.length ? mrows.map((r, n) => `<div class="mrow" data-n="${n}">
        <select class="m-metal" aria-label="Metal">${metalOpts(r.metal)}</select>
        <span class="m-pctwrap"><input class="m-pct" type="number" inputmode="decimal" step="any" min="0" max="100"
          placeholder="balance" value="${r.pct ?? ""}" aria-label="Percent"><span>%</span></span>
        <span class="m-info muted"></span>
        <button type="button" class="m-del" aria-label="Remove ${esc(r.metal || "metal")}">×</button></div>`).join("")
      : `<p class="muted m-empty">e.g. Silver 90%, Copper balance. Use Quick fill above for common coins.</p>`;
    $$(".mrow", box).forEach(row => {
      const n = +row.dataset.n;
      $(".m-metal", row).addEventListener("change", e => { mrows[n].metal = e.target.value; syncMetals(); });
      $(".m-pct", row).addEventListener("input", e => { mrows[n].pct = e.target.value === "" ? null : +e.target.value; syncMetals(); });
      $(".m-del", row).addEventListener("click", () => { mrows.splice(n, 1); drawMetalRows(); });
    });
    syncMetals();
  }
  $("#addmetal").addEventListener("click", () => {
    // A new row is the balance, unless another row already is.
    mrows.push({ metal: "", pct: mrows.some(r => r.pct == null) ? 0 : null });
    drawMetalRows();
    $$(".mrow .m-metal").pop().focus();
  });
  function syncMetals() {
    const valid = mrows.filter(r => r.metal);
    const blanks = valid.filter(r => r.pct == null).length;
    const given = valid.reduce((a, r) => a + (r.pct || 0), 0);
    const m = meltRows(valid, form.weight_g.value, prices);
    $$(".mrow").forEach(row => {
      const r = mrows[+row.dataset.n];
      const line = m.lines.find(l => l.metal === r.metal && (l.balance === (r.pct == null)));
      const info = [];
      if (r.metal && line) {
        if (line.balance) info.push(`= ${+line.pct.toFixed(4)}%`);
        if (line.grams != null) info.push(`${line.grams.toFixed(3)} g`);
        if (line.melt != null) info.push(money(line.melt));
      }
      $(".m-info", row).textContent = info.join(" · ");
    });
    const tot = $("#metaltotal");
    tot.className = "muted";
    if (!valid.length) tot.textContent = "";
    else if (blanks > 1) { tot.textContent = "Only one metal can be the balance"; tot.className = "warn"; }
    else if (given > 100.01) { tot.textContent = `Adds up to ${+given.toFixed(4)}%, more than 100%`; tot.className = "warn"; }
    else if (blanks === 1 || Math.abs(given - 100) < 0.01) tot.textContent = "Total 100% ✓";
    else tot.textContent = `Total ${+given.toFixed(4)}% · ${+(100 - given).toFixed(4)}% not listed`;
    $("#f-metals").value = valid.length ? JSON.stringify(valid) : "";
    if (compAuto && valid.length && blanks <= 1 && given <= 100.01) form.composition.value = compositionText(valid);
    syncMelt();
  }

  function syncMelt() {
    const followSpot = form.value_source.value === "melt";
    $$("[data-vs]", form).forEach(el => { el.style.display = followSpot ? "" : "none"; });
    const cv = $("#f-current_value");
    cv.readOnly = followSpot;
    const valid = mrows.filter(r => r.metal);
    const rows = valid.length ? valid : rowsFromComposition(form.composition.value, null);
    const mr = meltRows(rows, form.weight_g.value, prices);
    const priced = mr.lines.filter(l => l.sym && l.pct > 0);
    const m = mr.total == null ? null : { value: mr.total };
    const box = $("#meltpreview");
    const prem = parseFloat(form.melt_premium_pct.value) || 0;
    if (!priced.length || !parseFloat(form.weight_g.value)) {
      box.innerHTML = followSpot ? `<span class="warn">To follow spot price, fill in the weight and metal content (gold, silver, platinum, palladium or copper), or use Quick fill above.</span>` : "";
    } else if (!m) {
      box.innerHTML = `No spot price yet for ${priced.map(l => l.metal.toLowerCase()).join(" / ")}. Open Summary and press Refresh, or enter one there.`;
    } else {
      const each = Math.round(m.value * (1 + prem / 100) * 100) / 100;
      box.innerHTML = `Melt value: <b>${money(m.value)}</b> each (${priced.map(l => `${l.grams.toFixed(3)} g ${l.metal.toLowerCase()}`).join(" + ")})` +
        (followSpot ? ` → value <b>${money(each)}</b>${prem ? ` with ${prem}% premium` : ""}` : "") +
        (!followSpot ? ` <button type="button" class="btn small" id="usemelt">Use as value</button>` : "");
      if (followSpot) { cv.value = each.toFixed(2); form.value_date.value = new Date().toISOString().slice(0, 10); }
      $("#usemelt")?.addEventListener("click", () => { cv.value = m.value.toFixed(2); form.value_date.value = new Date().toISOString().slice(0, 10); });
    }
  }
  // A proof grade (PR-69, PF-70…) fills in Strike if it's still empty.
  form.grade.addEventListener("input", () => {
    if (!form.strike.value && /^\s*(PR|PF)\s*-?\s*\d/i.test(form.grade.value)) form.strike.value = "Proof";
  });
  ["melt_premium_pct", "value_source"].forEach(n =>
    form[n].addEventListener(n === "value_source" ? "change" : "input", syncMelt));
  // ----- weight with units (stored as grams in the hidden weight_g) -----
  const wVal = $("#f-weight_val"), wUnit = $("#f-weight_unit"), wHint = $("#weighthint");
  let unit = localStorage.getItem("weightUnit") || "g";
  wUnit.value = unit;
  function showWeight() {   // grams → the visible box, in the chosen unit
    const g = form.weight_g.value;
    wVal.value = g === "" ? "" : fmtNum(+g / unitFactor(unit), unit === "g" ? 4 : 5);
    hintWeight();
  }
  function hintWeight() {
    const g = form.weight_g.value;
    wHint.className = "muted weighthint";
    wHint.textContent = g === "" ? "" : unit === "g" ? `= ${fmtNum(+g / 31.1034768, 4)} troy oz` : `= ${fmtNum(+g, 3)} g`;
  }
  wVal.addEventListener("input", () => {
    const p = parseWeight(wVal.value);
    wVal.classList.toggle("invalid", !p);
    if (!p) { wHint.className = "warn weighthint"; wHint.textContent = "Type a number, e.g. 8.1, 1 or 1/10"; return; }
    if (p.unit && p.unit !== unit) { unit = p.unit; wUnit.value = unit; localStorage.setItem("weightUnit", unit); }
    form.weight_g.value = p.value == null ? "" : +(p.value * unitFactor(unit)).toFixed(6);
    hintWeight();
    syncMetals();
  });
  wVal.addEventListener("blur", () => { if (!wVal.classList.contains("invalid")) showWeight(); });
  wUnit.addEventListener("change", () => {
    unit = wUnit.value; localStorage.setItem("weightUnit", unit);
    showWeight();   // same weight, shown in the new unit
  });
  showWeight();
  form.composition.addEventListener("input", () => { if (!mrows.some(r => r.metal)) syncMelt(); });
  $("#f-preset").addEventListener("change", e => {
    if (!e.target.value) return;
    const [gi, pi] = e.target.value.split(":").map(Number);
    const [, w, rows] = PRESETS[gi][1][pi];
    form.weight_g.value = w;
    showWeight();
    mrows = rows.map(([metal, pct]) => ({ metal, pct }));
    compAuto = true;
    drawMetalRows();
    toast("Filled in weight and metal content");
  });
  drawMetalRows();

  const addQueued = e => {
    queued.push(...e.target.files);
    $("#queued").textContent = `${queued.length} photo${queued.length === 1 ? "" : "s"} ready`;
    e.target.value = "";
  };
  if (!id) { $("#newcam").addEventListener("change", addQueued); $("#newpick").addEventListener("change", addQueued); }

  async function save(addAnother) {
    if ($("#f-weight_val")?.classList.contains("invalid")) { toast("Check the weight, it couldn't be read"); $("#f-weight_val").focus(); return; }
    const data = {};
    for (const el of form.elements) {
      if (!el.name || (el.type === "radio" && !el.checked) || el.type === "file") continue;
      data[el.name] = el.value;
    }
    const btns = $$("button", form); btns.forEach(b => b.disabled = true);
    try {
      const saved = id ? await api(`/api/items/${id}`, { method: "PUT", json: data })
                       : await api("/api/items", { method: "POST", json: data });
      if (queued.length) {
        toast("Uploading photos…");
        for (let i = 0; i < queued.length; i++) {
          const fd = new FormData();
          fd.append("photo", queued[i]);
          const isNote = saved.category === "banknote";
          fd.append("label", i === 0 ? (isNote ? "Front" : "Obverse") : i === 1 ? (isNote ? "Back" : "Reverse") : "");
          await api(`/api/items/${saved.id}/photos`, { method: "POST", body: fd });
        }
      }
      state.options = null;
      toast(id ? "Saved" : "Added " + saved.title);
      if (addAnother) {
        const keep = new URLSearchParams();
        if (saved.set_id) keep.set("set", saved.set_id);
        keep.set("cat", saved.category);  // keep the type for the next entry
        location.hash = "#/new?" + keep + "&t=" + Date.now();
      } else {
        location.hash = `#/item/${saved.id}`;
      }
    } catch (e) {
      toast(e.message);
      btns.forEach(b => b.disabled = false);
    }
  }
  form.addEventListener("submit", e => { e.preventDefault(); save(false); });
  $("#saveadd")?.addEventListener("click", () => save(true));
  if (!id) $("#f-country").focus({ preventScroll: true });
}

/* ---------------- stats ---------------- */
async function renderStats() {
  view.innerHTML = `<div class="loading">Loading…</div>`;
  const [s, metalsResp] = await Promise.all([api("/api/stats"), api("/api/metals")]);
  const t = s.total;
  const gain = t.value - t.cost;
  const maxCat = Math.max(1, ...s.by_category.map(c => c.value));
  const maxCountry = Math.max(1, ...s.by_country.map(c => c.pieces));
  view.innerHTML = `
    <h1>Collection summary</h1>
    <div class="kpis">
      <div class="kpi"><small>Pieces owned</small><b>${num(t.pieces)}</b></div>
      ${t.sets ? `<div class="kpi"><small>Sets</small><b>${num(t.sets)}</b></div>` : ""}
      <div class="kpi"><small>Entries</small><b>${num(t.entries)}</b></div>
      <div class="kpi"><small>Total cost</small><b>${money(t.cost, { whole: true })}</b></div>
      <div class="kpi"><small>Est. value</small><b>${money(t.value, { whole: true })}</b></div>
      <div class="kpi"><small>Unrealized gain</small><b class="${gain >= 0 ? "up" : "down"}">${money(gain, { whole: true })}</b></div>
      ${s.other.sold ? `<div class="kpi"><small>Realized gain (sold)</small><b class="${s.other.realized >= 0 ? "up" : "down"}">${money(s.other.realized, { whole: true })}</b></div>` : ""}
      ${s.other.wishlist ? `<div class="kpi"><small>Wishlist</small><b>${num(s.other.wishlist)}</b></div>` : ""}
      ${s.melt_total ? `<div class="kpi"><small>Melt value (metal)</small><b>${money(s.melt_total, { whole: true })}</b></div>` : ""}
    </div>
    <p style="color:var(--muted);font-size:.85rem">Totals cover items marked Owned, and value is only counted where you've entered one.
      A set with its coins listed counts as those coins, not as an extra piece. If a set has its own cost or value, that is used instead of its coins' amounts.</p>

    <h2>By type</h2>
    <table class="t"><thead><tr><th>Type</th><th class="n">Count</th><th class="n">Cost</th><th class="n">Value</th><th style="width:25%" class="desktop-only"></th></tr></thead>
      <tbody>${s.by_category.map(c => `<tr><td><a href="#/" data-gocat="${c.category}">${CAT_LABEL[c.category]}</a></td><td class="n">${num(c.pieces)}</td>
        <td class="n">${money(c.cost, { whole: true })}</td><td class="n">${money(c.value, { whole: true })}</td>
        <td class="desktop-only"><div class="bar" style="width:${(c.value / maxCat) * 100}%"></div></td></tr>`).join("")
        || `<tr><td colspan="5">No items yet</td></tr>`}</tbody></table>

    <h2>By country</h2>
    <table class="t"><thead><tr><th>Country</th><th class="n">Pieces</th><th class="n">Value</th><th style="width:25%" class="desktop-only"></th></tr></thead>
      <tbody>${s.by_country.map(c => `<tr><td>${esc(c.country)}</td><td class="n">${num(c.pieces)}</td><td class="n">${money(c.value, { whole: true })}</td>
        <td class="desktop-only"><div class="bar" style="width:${(c.pieces / maxCountry) * 100}%"></div></td></tr>`).join("")}</tbody></table>

    ${s.by_strike.some(x => x.strike !== "Not set") ? `<h2>By strike</h2>
    <table class="t"><thead><tr><th>Strike / finish</th><th class="n">Pieces</th><th class="n">Value</th></tr></thead>
      <tbody>${s.by_strike.map(x => `<tr><td>${x.strike === "Not set" ? `<span class="muted">Not set</span>`
        : `<a href="#/" data-gostrike="${esc(x.strike)}">${esc(x.strike)}</a>`}</td>
        <td class="n">${num(x.pieces)}</td><td class="n">${money(x.value, { whole: true })}</td></tr>`).join("")}</tbody></table>` : ""}

    ${s.top.length ? `<h2>Most valuable</h2>
    <table class="t"><tbody>${s.top.map(x => `<tr><td><a href="#/item/${x.id}">${esc(x.title)}</a>${x.quantity > 1 ? ` ×${x.quantity}` : ""}</td>
      <td class="n">${money(x.total)}</td></tr>`).join("")}</tbody></table>` : ""}

    <h2>Metals</h2>
    <div id="spotbox"></div>
    ${s.metal.length ? `
    <table class="t" style="margin-top:12px"><thead><tr><th>Your metal</th><th class="n">Pieces</th><th class="n">Weight</th><th class="n">Melt value</th></tr></thead>
      <tbody>${s.metal.map(m => `<tr><td>${esc(m.metal)}</td><td class="n">${num(m.pieces)}</td>
        <td class="n">${m.unit === "g" ? `${num(m.pure_g.toFixed(1))} g` : `${m.units.toFixed(m.unit === "lb" ? 2 : 3)} ${m.unit}<br><small class="muted">${num(m.pure_g.toFixed(1))} g</small>`}</td>
        <td class="n">${m.symbol ? (m.price ? money(m.melt_value) : "—") : `<span class="muted">no price</span>`}</td></tr>`).join("")}</tbody></table>
    <p class="muted" style="font-size:.85rem">Every metal in each owned piece: weight × percent × quantity. Melt value is the raw metal at spot, not what a dealer pays; zinc, nickel and other base metals have no price here.</p>`
    : `<p class="muted" style="font-size:.9rem">Add a weight and metal content to items, or use <i>Quick fill</i> on the edit form, to see their metal here.</p>`}`;
  drawSpot(metalsResp);
  $$("[data-gostrike]").forEach(a => a.addEventListener("click", () => {
    Object.assign(state.list, { category: "", status: "owned", strike: "", q: "" });
    if (/proof$/i.test(a.dataset.gostrike)) state.list.strike = "proofs"; else state.list.q = a.dataset.gostrike;
    localStorage.setItem("listPrefs", JSON.stringify(state.list));
  }));
  $$("[data-gocat]").forEach(a => a.addEventListener("click", () => {
    state.list.category = a.dataset.gocat; state.list.status = "owned";
    localStorage.setItem("listPrefs", JSON.stringify(state.list));
  }));
}

function drawSpot(m) {
  const box = $("#spotbox");
  if (!box) return;
  const newest = m.prices.map(p => p.fetched_at).filter(Boolean).sort().pop();
  box.innerHTML = `
    <table class="t spot"><thead><tr><th>Spot (${esc(m.currency)})</th><th class="n">Price</th><th class="n desktop-only">Per gram</th><th class="n">Updated</th><th></th></tr></thead>
      <tbody>${m.prices.map(p => `<tr><td>${esc(p.name)}</td><td class="n"><b>${spotPrice(p)}</b></td>
        <td class="n desktop-only">${p.per_gram ? money(p.per_gram) : "—"}</td>
        <td class="n muted">${p.source === "manual" ? "entered by you, " : ""}${ago(p.fetched_at)}</td>
        <td class="n"><button class="btn small" data-setprice="${p.symbol}" title="Type in a price yourself">Set</button></td></tr>`).join("")}</tbody></table>
    <div class="row" style="margin-top:10px">
      <button class="btn small" id="refreshspot">↻ Refresh prices</button>
      <span class="muted" style="font-size:.85rem">From gold-api.com${m.refresh_minutes > 0 ? `, updated every ${m.refresh_minutes} min while the app runs` : ""}.
        ${newest ? "" : "No prices yet."}</span>
    </div>
    ${m.errors && m.errors.length ? `<p class="warn">Couldn't update: ${m.errors.map(esc).join("; ")}. The last known prices are still used.</p>` : ""}`;
  $("#refreshspot").addEventListener("click", async e => {
    e.target.disabled = true; e.target.textContent = "Refreshing…";
    try {
      const r = await api("/api/metals/refresh", { method: "POST" });
      if (r.errors.length === r.prices.length) { drawSpot(r); toast("Couldn't reach the price service"); return; }
      toast("Prices updated");
      renderStats();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  });
  $$("[data-setprice]", box).forEach(b => b.addEventListener("click", async () => {
    const p = m.prices.find(x => x.symbol === b.dataset.setprice);
    const v = prompt(`${p.name} price in ${m.currency} per ${p.unit === "lb" ? "pound" : "troy ounce"}:`, p.price ?? "");
    if (v === null || v.trim() === "") return;
    try { await api(`/api/metals/${p.symbol}`, { method: "PUT", json: { price: v } }); toast(`${p.name} price set`); renderStats(); }
    catch (err) { toast(err.message); }
  }));
}

/* ---------------- settings / data ---------------- */
async function renderSettings() {
  const info = await api("/api/info");
  view.innerHTML = `
    <h1>Your data</h1>
    <div class="panel">
      <b>Where it's stored</b>
      <p>Database and photos live in <code>${esc(info.data_dir)}</code>. A copy of the database is saved to the <code>backups</code> folder there once a day (last 30 kept).</p>
      ${info.backups.length ? `<p>Latest automatic backup: <code>${esc(info.backups[info.backups.length - 1])}</code></p>` : ""}
    </div>
    <div class="panel">
      <b>Download a full backup</b>
      <p>A zip of the database and all photos. Keep one somewhere other than OneDrive now and then.</p>
      <a class="btn" href="/api/backup.zip">Download backup (.zip)</a>
    </div>
    <div class="panel">
      <b>Spreadsheet</b>
      <p>Export everything to CSV (opens in Excel), or import a CSV. Imported rows are always added as new items. Column names that match the export work best; common names like Name, Type, Qty, Cost, Value, Metal, Location also work.</p>
      <div class="row">
        <a class="btn" href="/api/export.csv">Export CSV</a>
        <label class="btn">Import CSV<input type="file" accept=".csv,text/csv" id="imp" hidden></label>
      </div>
      <p id="impres"></p>
    </div>
    <div class="panel">
      <b>Open on your phone</b>
      <p>While the server is running on your computer and your phone is on the same Wi-Fi, open <code>${esc(location.origin)}</code> on the phone${location.hostname === "localhost" || location.hostname === "127.0.0.1" ? " (use the Phone address the server printed when it started, not localhost)" : ""}. Then use <i>Share → Add to Home Screen</i> (iPhone) or <i>⋮ → Add to Home screen / Install app</i> (Android) to get an app icon.</p>
      <p>Password protection is <b>${info.password ? "on" : "off"}</b>. ${info.password ? "" : "Set <code>COIN_PASSWORD</code> in the <code>.env</code> file to turn it on."}</p>
    </div>`;
  $("#imp").addEventListener("change", async e => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData(); fd.append("file", f);
    $("#impres").textContent = "Importing…";
    try {
      const r = await api("/api/import", { method: "POST", body: fd });
      $("#impres").innerHTML = `Added <b>${r.added}</b> items.` + (r.errors.length ? `<br>Problems:<br>${r.errors.map(esc).join("<br>")}` : "");
      state.options = null;
    } catch (err) { $("#impres").textContent = err.message; }
    e.target.value = "";
  });
}

/* ---------------- start ---------------- */
(async function start() {
  try { state.config = await api("/api/config"); }
  catch (e) { view.innerHTML = `<div class="empty">Can't reach the server: ${esc(e.message)}</div>`; return; }
  syncTopbar();
  route();
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
})();
