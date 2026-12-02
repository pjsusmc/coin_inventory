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
const METAL_RULES = [["palladium", "XPD", 1], ["platinum", "XPT", 1], ["gold", "XAU", 1], ["silver", "XAG", 1],
  ["copper-nickel", "HG", .75], ["copper nickel", "HG", .75], ["cupronickel", "HG", .75], ["cupro-nickel", "HG", .75],
  ["bronze", "HG", .95], ["brass", "HG", .7], ["copper", "HG", 1]];
const METAL_GRAMS = { XAU: 31.1034768, XAG: 31.1034768, XPT: 31.1034768, XPD: 31.1034768, HG: 453.59237 };
const METAL_ABBR = { XAU: "Au", XAG: "Ag", XPT: "Pt", XPD: "Pd", HG: "Cu" };
function metalFor(comp) {
  const c = String(comp || "").toLowerCase();
  if (!c) return null;
  const r = METAL_RULES.find(([w]) => c.includes(w));
  return r ? { symbol: r[1], fine: r[2] } : null;
}
function meltEach(comp, weight, fineness, priceMap) {
  const m = metalFor(comp), w = parseFloat(weight);
  if (!m || !w) return null;
  let f = fineness === "" || fineness == null ? m.fine : parseFloat(fineness);
  if (isNaN(f)) f = m.fine;
  if (f > 1) f = f > 100 ? f / 1000 : f / 100;
  const p = priceMap[m.symbol];
  if (!p) return { symbol: m.symbol, pure: w * f, value: null };
  return { symbol: m.symbol, pure: w * f, value: Math.round(w * f / METAL_GRAMS[m.symbol] * p * 100) / 100 };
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
// Standard weights & fineness. Fills composition, weight (g) and fineness.
const PRESETS = [
  ["US silver (90%)", [
    ["Dime 1892–1964 (Barber, Mercury, Roosevelt)", "Silver", 2.5, 0.9],
    ["Quarter 1892–1964 (Barber, Standing Liberty, Washington)", "Silver", 6.25, 0.9],
    ["Half dollar 1892–1964 (Barber, Walking Liberty, Franklin, 1964 Kennedy)", "Silver", 12.5, 0.9],
    ["Morgan / Peace dollar", "Silver", 26.73, 0.9],
  ]],
  ["US silver (40% / 35%)", [
    ["Kennedy half 1965–1970 (40%)", "Silver", 11.5, 0.4],
    ["Eisenhower dollar, silver (40%)", "Silver", 24.59, 0.4],
    ["War nickel 1942–1945 (35%)", "Silver", 5.0, 0.35],
  ]],
  ["Silver bullion", [
    ["American Silver Eagle 1 oz", "Silver", 31.103, 0.999],
    ["Canadian Maple Leaf 1 oz silver", "Silver", 31.11, 0.9999],
    ["Generic 1 oz round / bar (.999)", "Silver", 31.1035, 0.999],
    ["10 oz bar (.999)", "Silver", 311.035, 0.999],
    ["1 kg bar (.999)", "Silver", 1000, 0.999],
  ]],
  ["Gold", [
    ["American Gold Eagle 1 oz", "Gold", 33.931, 0.9167],
    ["American Gold Eagle 1/2 oz", "Gold", 16.966, 0.9167],
    ["American Gold Eagle 1/4 oz", "Gold", 8.483, 0.9167],
    ["American Gold Eagle 1/10 oz", "Gold", 3.393, 0.9167],
    ["American Gold Buffalo 1 oz", "Gold", 31.108, 0.9999],
    ["Canadian Maple Leaf 1 oz gold", "Gold", 31.11, 0.9999],
    ["Krugerrand 1 oz", "Gold", 33.93, 0.9167],
    ["$20 Double Eagle (pre-1933)", "Gold", 33.436, 0.9],
    ["$10 Eagle (pre-1933)", "Gold", 16.718, 0.9],
    ["$5 Half Eagle (pre-1933)", "Gold", 8.359, 0.9],
    ["$2.50 Quarter Eagle (pre-1933)", "Gold", 4.18, 0.9],
    ["Generic 1 oz gold bar (.9999)", "Gold", 31.1035, 0.9999],
  ]],
  ["Platinum / palladium", [
    ["American Platinum Eagle 1 oz", "Platinum", 31.12, 0.9995],
    ["Generic 1 oz platinum (.9995)", "Platinum", 31.1035, 0.9995],
    ["Generic 1 oz palladium (.9995)", "Palladium", 31.1035, 0.9995],
  ]],
  ["Copper / nickel", [
    ["Lincoln cent 1909–1982 (95% copper)", "Copper", 3.11, 0.95],
    ["Jefferson nickel (non-war, 75% copper)", "Copper-Nickel", 5.0, 0.75],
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

/* ---------------- list ---------------- */
async function renderList() {
  const L = state.list;
  const cats = state.config.categories;
  view.innerHTML = `
    <div class="toolbar">
      <div class="search"><input id="q" type="search" placeholder="Search year, country, variety, cert #, notes…" value="${esc(L.q)}"></div>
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
      <button class="chip ${L.grid?"on":""}" id="gridtoggle" title="Photo grid">▦ Grid</button>
    </div>
    <div class="summary-line" id="sumline"></div>
    <a class="spotline" id="spotline" href="#/stats"></a>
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
  $("#gridtoggle").addEventListener("click", () => { L.grid = !L.grid; save(); renderList(); });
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
  const items = await api("/api/items?" + p);
  const box = $("#results");
  if (!box) return;
  // Same rules as the Summary page: a set with pieces listed counts as its
  // pieces, and a set's own value replaces its pieces' values.
  const byId = Object.fromEntries(items.map(i => [i.id, i]));
  let pieces = 0, value = 0;
  for (const i of items) {
    const qty = i.quantity || 1, parent = byId[i.set_id];
    if (!(i.category === "set" && i.piece_count > 0)) pieces += qty;
    if (i.current_value != null && !(parent && parent.current_value != null)) value += qty * i.current_value;
  }
  $("#sumline").textContent = `${num(items.length)} entries · ${num(pieces)} pieces · ${money(value, { whole: true })} est. value`;
  if (!items.length) {
    box.innerHTML = `<div class="empty"><img src="/icon.svg" alt="">
      ${L.q || L.category || L.strike ? "Nothing matches those filters." : "Your collection is empty. Add your first coin, note or set."}
      <div style="margin-top:14px"><a class="btn primary" href="#/new">+ Add item</a></div></div>`;
    return;
  }
  box.innerHTML = `<div class="grid ${L.grid ? "force-grid" : ""}">${items.map(card).join("")}</div>`;
}

function card(it) {
  const g = gradeText(it);
  const total = it.current_value != null ? it.current_value * (it.quantity || 1) : null;
  return `<a class="card" href="#/item/${it.id}">
    <div class="thumb">${it.cover ? `<img loading="lazy" src="${esc(it.cover)}" alt="">` : placeholder}</div>
    <div class="body">
      <div class="title">${esc(it.title)}</div>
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

/* ---------------- detail ---------------- */
const FACTS = [
  ["category", "Type", v => CAT_ONE[v]], ["status", "Status", v => STATUS_LABEL[v]],
  ["country", "Country"], ["denomination", "Denomination"], ["year", "Year"], ["mint_mark", "Mint mark"],
  ["series", "Series / type"], ["variety", "Variety / error"], ["catalog_number", "Catalog #"],
  ["serial_number", "Serial #"], ["signatures", "Signatures"],
  ["composition", "Composition"], ["weight_g", "Weight", v => v + " g"], ["fineness", "Fineness"],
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
  if (it.pure_g != null) {
    const unit = it.metal_symbol === "HG" ? ["lb", 453.59237, 4] : ["oz t", 31.1034768, 4];
    metalFacts.push([`Pure ${it.metal.toLowerCase()} (each)`,
      `${it.pure_g.toFixed(3)} g · ${(it.pure_g / unit[1]).toFixed(unit[2])} ${unit[0]}`]);
  }
  if (it.value_source === "melt") metalFacts.push(["Value set by",
    `Spot price${it.melt_premium_pct ? ` + ${it.melt_premium_pct}% premium` : ""} (updates automatically)`]);

  view.innerHTML = `
    ${it.set_id ? `<a class="crumb" href="#/item/${it.set_id}">← Part of ${esc(it.set_title || "set")}</a>` : `<a class="crumb" href="#/">← Collection</a>`}
    <h1>${esc(it.title)}</h1>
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
            <span>${esc(p.title)}${p.grade ? ` <span class="badge">${esc(p.grade)}</span>` : ""}</span>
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
    ["serial_number", "Serial number", "text", { cats: ["banknote"] }],
    ["signatures", "Signatures", "text", { cats: ["banknote"] }],
  ], ["banknote"]],
  ["Material", [
    ["preset", "Quick fill from a common coin or bar", "preset", { wide: 1, cats: ["coin", "bullion", "token", "medal", "set", "other"] }],
    ["composition", "Composition", "list", { notLabel: "Paper / polymer" }],
    ["weight_g", "Weight (grams)", "number", { step: "any", cats: ["coin", "bullion", "token", "medal", "other"] }],
    ["fineness", "Fineness", "number", { step: "any", ph: "e.g. 0.900, 0.999", cats: ["coin", "bullion", "token", "medal", "other"] }],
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
    else if (type === "preset") ctl = `<select id="f-preset"><option value="">Choose to fill composition, weight and fineness…</option>
        ${PRESETS.map(([g, list], gi) => `<optgroup label="${esc(g)}">${list.map((p, pi) =>
          `<option value="${gi}:${pi}">${esc(p[0])}</option>`).join("")}</optgroup>`).join("")}</select>`;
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
        ${opts.sets.filter(s => s.id !== id).map(s => `<option value="${s.id}" ${+v === s.id ? "selected" : ""}>${esc(s.title)}</option>`).join("")}</select>`;
    else ctl = `<input name="${f}" id="f-${f}" type="${type === "list" ? "text" : type}" value="${esc(v)}"
        ${type === "list" ? `list="dl-${f}" autocomplete="off"` : ""}
        ${o.ph ? `placeholder="${esc(o.ph)}"` : ""} ${o.step ? `step="${o.step}"` : ""} ${o.min ? `min="${o.min}"` : ""}
        ${type === "number" ? `inputmode="decimal"` : ""}>`;
    return `<div class="field ${o.wide ? "wide" : ""}" data-field="${f}" ${o.cats ? `data-cats="${o.cats.join(" ")}"` : ""} ${o.vs ? `data-vs="${o.vs}"` : ""} ${o.status ? `data-status="${o.status}"` : ""}>
      <label for="f-${f}">${esc(label)}</label>${ctl}${type === "list" ? dl(f) : ""}</div>`;
  };

  view.innerHTML = `
    <a class="crumb" href="${id ? `#/item/${id}` : "#/"}">← ${id ? "Back to item" : "Collection"}</a>
    <h1>${id ? "Edit " + esc(it.title) : "Add to collection"}</h1>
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
    setLabel("mint_mark", "Mint mark", "Block / district letter");
    setLabel("series", "Series / type", "Series / note type");
    setLabel("composition", "Composition", "Paper / polymer");
    $("#f-catalog_number").placeholder = isNote ? "Pick #, Friedberg #…" : "KM#, Red Book #…";
    $("#f-series").placeholder = isNote ? "e.g. 1957 Silver Certificate" : cat === "set" ? "e.g. 1964 Proof Set" : "e.g. Morgan Dollar";
  }
  form.addEventListener("change", e => { if (["category", "status"].includes(e.target.name)) syncCategory(); });
  syncCategory();

  const prices = priceMap(metalsResp);
  function syncMelt() {
    const followSpot = form.value_source.value === "melt";
    $$("[data-vs]", form).forEach(el => { el.style.display = followSpot ? "" : "none"; });
    const cv = $("#f-current_value");
    cv.readOnly = followSpot;
    const m = meltEach(form.composition.value, form.weight_g.value, form.fineness.value, prices);
    const box = $("#meltpreview");
    const prem = parseFloat(form.melt_premium_pct.value) || 0;
    if (!m) {
      box.innerHTML = followSpot ? `<span class="warn">To follow spot price, fill in composition (e.g. Silver), weight and fineness, or use Quick fill above.</span>` : "";
    } else if (m.value == null) {
      box.innerHTML = `No ${METAL_ABBR[m.symbol]} spot price yet. Open Summary and press Refresh, or enter one there.`;
    } else {
      const each = Math.round(m.value * (1 + prem / 100) * 100) / 100;
      box.innerHTML = `Melt value: <b>${money(m.value)}</b> each (${m.pure.toFixed(3)} g pure at ${money(prices[m.symbol])}${m.symbol === "HG" ? "/lb" : "/oz"})` +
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
  ["composition", "weight_g", "fineness", "melt_premium_pct", "value_source"].forEach(n =>
    form[n].addEventListener(n === "value_source" ? "change" : "input", syncMelt));
  $("#f-preset").addEventListener("change", e => {
    if (!e.target.value) return;
    const [gi, pi] = e.target.value.split(":").map(Number);
    const [, comp, w, f] = PRESETS[gi][1][pi];
    form.composition.value = comp; form.weight_g.value = w; form.fineness.value = f;
    syncMelt();
    toast("Filled in composition, weight and fineness");
  });
  syncMelt();

  const addQueued = e => {
    queued.push(...e.target.files);
    $("#queued").textContent = `${queued.length} photo${queued.length === 1 ? "" : "s"} ready`;
    e.target.value = "";
  };
  if (!id) { $("#newcam").addEventListener("change", addQueued); $("#newpick").addEventListener("change", addQueued); }

  async function save(addAnother) {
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
    <table class="t" style="margin-top:12px"><thead><tr><th>Your metal</th><th class="n">Pieces</th><th class="n">Pure weight</th><th class="n">Melt value</th></tr></thead>
      <tbody>${s.metal.map(m => `<tr><td>${esc(m.metal)}</td><td class="n">${num(m.pieces)}</td>
        <td class="n">${m.units.toFixed(m.unit === "lb" ? 2 : 3)} ${m.unit}<br><small class="muted">${num(m.pure_g.toFixed(1))} g</small></td>
        <td class="n">${m.price ? money(m.melt_value) : "—"}</td></tr>`).join("")}</tbody></table>
    <p class="muted" style="font-size:.85rem">Weight × fineness × quantity for owned items with a weight and a metal in Composition. Melt value is the raw metal at spot, not what a dealer pays.</p>`
    : `<p class="muted" style="font-size:.9rem">Add a composition (e.g. Silver), weight and fineness to items, or use <i>Quick fill</i> on the edit form, to see their melt value here.</p>`}`;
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
  route();
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
})();
