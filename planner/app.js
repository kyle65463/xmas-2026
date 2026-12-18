// trip planner：一趟旅行的網站。東西和流程照 ../model.md；每趟只給資料（guide.md 的 Data format）：
//   <body data-trip="assets/"> 底下 trip-data.json（研究、地點、城市介紹）、editorial.json（這趟的站點和文案）、walk-legs.json（走路路線）、media/
// 畫面（網址的 hash）：#/ 整趟、#/city/<城市> 這裡有什麼、#/day/<日期> 一天。任何畫面後面加 /p/<地點>，就在面板旁邊開那個地點的卡，
// 主畫面不換（像 Google Maps）。頂列一直看得到：城市和每一天。
// 旅途中（今天在這趟的日期裡）打開沒有指定畫面時，直接到今天。
import { createMap, arc } from "./map.js?v=684ead2f";
import { icon } from "./icons.js?v=684ead2f";
import { createSheet } from "./sheet.js?v=684ead2f";
import { buildSchedule, showAt, hm, tzOf, offsetOf } from "./schedule.js?v=684ead2f";

const base = document.body.dataset.trip || "assets/";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const CAT_ICON = { market: "candy-cane", sight: "landmark", german: "beer", austrian: "beer", asian: "soup", cafe: "coffee", dining: "utensils" };
const WEATHER_ICON = { cloud: "cloud", "cloud-fog": "cloud-fog", "cloud-rain": "cloud-rain", snowflake: "cloud-snow", sun: "sun" };
// 使用紀錄（usage-and-feedback 的頁面工具）：自動記錄看不出來的事才在這裡記；頁面工具沒載入時（檢查用的網址）不做事
const track = (name, data) => { try { window.artifact?.track?.(name, data); } catch {} };
// 說明文字：數字和它的單位（「1 小時 46 分」「€5.5」「18:57」）包成不斷行的一段
const nb = (s) => esc(s).replace(/(?:€\s?)?\d[\d.,:/]*(?:[–-]\d[\d.,:/]*)?(?:\s?(?:小時\s?\d+\s?分鐘?|小時|分鐘|分|次|晚|天|公里|km|°C|人|歲))?/g, (x) => x.length <= 14 && /\s|€|分|次|晚|天|里|km|°C|人|歲|:|\//.test(x) ? `<span class="tp-nb">${x}</span>` : x).replace(/\b[SU]-Bahn\b/g, (x) => `<span class="tp-nb">${x}</span>`);

let T, E, L, map, mapReady;
const P = {};
const app = document.querySelector(".tp-app");
const panel = document.querySelector(".tp-panel");
const mapEl = document.querySelector(".tp-map");
const top = document.querySelector(".tp-top") || app.insertBefore(Object.assign(document.createElement("header"), { className: "tp-top" }), app.firstChild);
const cardEl = document.querySelector(".tp-card") || app.appendChild(Object.assign(document.createElement("aside"), { className: "tp-card", hidden: true }));
mapEl.setAttribute("data-check-ignore", "frame:dup-label,frame:overlap,shift:stable 地圖上的名字就是清單裡的地點；舊城裡靠很近的地點本來就會疊，放大就分開；每一頁框的範圍不同，地圖上的東西跟著移");
top.setAttribute("data-check-ignore", "block-gap 頂列和地圖是 app 的框，本來就貼著（像 Google Maps）");
const dock = app.appendChild(Object.assign(document.createElement("div"), { className: "tp-dock", hidden: true })); // 手機：導覽、標記頁下面固定的一列
panel.setAttribute("data-check-ignore", "shift:step,shift:stable 手機上面板是可以拉的卡片：升降、地點卡打開時讓開，都是刻意的動畫");
const narrow = matchMedia("(max-width: 860px)");
const phone = () => narrow.matches;
// 「今天」照看的那台裝置的時區：出發前是倫敦，到了德國、奧地利手機自己換成當地時間
const today = new Date().toLocaleDateString("sv-SE");

// ---------- 資料 ----------
const photoUrl = (file, w = 1600) => (file ? `${base}media/w${w}/${file}` : null);
// 每張照片有兩種小圖（tools/thumbs.py）：給 srcset，瀏覽器照顯示的寬度和螢幕密度自己挑
function photo(file, cat, { sizes = "520px", alt = "", eager = false, lazy = true } = {}) {
  if (!file) return `<div class="tp-noimg" data-cat="${esc(cat)}">${icon(CAT_ICON[cat] || "map-pin")}</div>`;
  return `<img src="${photoUrl(file, 1600)}" srcset="${photoUrl(file, 480)} 480w, ${photoUrl(file, 1600)} 1600w" sizes="${sizes}" alt="${esc(alt)}" ${eager ? 'fetchpriority="high"' : lazy === false ? "" : 'loading="lazy"'} decoding="async">`;
}
const zhName = (p) => String(p.name).replace(/（.*?）|\(.*?\)/g, "").trim();
const deName = (p) => (String(p.name).match(/（([^）]*[A-Za-zÄÖÜäöüß][^）]*)）/) || [])[1] || "";
const isTrap = (p) => String(p.id).includes("trap");
const stopOf = (id) => E.stops.find((s) => s.id === id);
const stopForDate = (date) => E.stops.find((s) => s.days.includes(date));
const cityStops = (city) => E.stops.filter((s) => s.city === city);
const dayOf = (date) => T.days.find((d) => d.date === date);
const hotelOf = (id) => T.skeleton.hotels.find((h) => h.id === id);
const decisionOf = (date) => T.decisions.find((d) => d.date === date);
const cityName = (city) => E.cities?.[city] || { zh: city, de: city };
const md = (date) => { const [, m, d] = date.split("-"); return `${+m}/${+d}`; };
const toMin = (hhmm) => { const m = /(\d{1,2}):(\d{2})/.exec(hhmm || ""); return m ? +m[1] * 60 + +m[2] : null; };
// 營業時間只留時間；括號裡的票價、備註不放進「幾點開」那格
const hoursOn = (p, date) => ((date && p.hoursByDate?.[date]) || p.hoursSummary || "").replace(/\s*[（(][^）)]*[）)]/g, "").trim();
const closeOn = (p, date) => { const h = hoursOn(p, date); const m = /[–-]\s*(\d{1,2}:\d{2})/.exec(h); return m ? m[1] : null; };
const legMin = (a, b) => L[`${a}>${b}`]?.min ?? null;
// 兩點的直線距離（公尺）；附近的地點用它估走路的分鐘（直線乘 1.3、每分鐘 80 公尺）
const meters = (a, b) => { const R = 6371000, r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r; return Math.hypot(x, y) * R; };
const walkGuess = (a, b) => Math.max(1, Math.round((meters(a, b) * 1.3) / 80));
const byRating = (a, b) => (b.googleMaps?.rating || 0) - (a.googleMaps?.rating || 0) || (b.googleMaps?.reviewCount || 0) - (a.googleMaps?.reviewCount || 0);

// Kyle 的標記：存在 artifact.db 的 trip_state/current，Mac 和 iPhone 看到的一樣（model.md 的 Interest、Choice、Done）
//   interest：{ 地點: "want" | "like" | "maybe" | "skip" }、notes：{ 地點: 寫給 agent 的一句話 }、scenarioChoices：{ 決定: 選項 }、urgentDone：{ 待辦: true }
//   routes：{ "day:<日期>" 或 "opt:<選項>": [地點…] }（Edited route，model.md：Planner 改過的順序）
let state = { urgentDone: {}, scenarioChoices: {}, interest: {}, notes: {}, routes: {} };
const justDone = new Set(); // 這次打開才勾掉的待辦：留在原地
const db = window.artifact?.db;
const save = async () => { state.updatedAt = new Date().toISOString(); try { await db?.doc("trip_state/current").set(state); } catch {} };
const chosenOf = (dec) => state.scenarioChoices?.[dec.id] || null;
const interestOf = (id) => state.interest?.[id] || null;
const optionFor = (date) => { const dec = decisionOf(date); return dec ? dec.options.find((o) => o.id === (chosenOf(dec) || dec.defaultOptionId)) || dec.options[0] : null; };
const planKey = (date) => { const o = optionFor(date); return o ? `opt:${o.id}` : `day:${date}`; };
const suggestedRoute = (date) => (optionFor(date)?.route || dayOf(date)?.defaultRoute || []);
const editedOf = (date) => state.routes?.[planKey(date)] || null;
const routeFor = (date) => editedOf(date) || suggestedRoute(date);
// 存 Edited route：和建議的一樣就刪掉
function setRoute(date, ids) {
  // 改了之後，正在看的那一塊（行程表或調整順序的清單）停在畫面上原本的位置，上面的主角卡變高變矮不會把它推走
  const anchor = () => panel.querySelector(".tp-reorder, .tp-sched")?.getBoundingClientRect().top;
  const y0 = anchor();
  const key = planKey(date), same = ids.join() === suggestedRoute(date).join();
  const next = { ...(state.routes || {}) };
  if (same) delete next[key]; else next[key] = ids;
  state.routes = next;
  track("route-edit", { date, key, n: ids.length, reset: same });
  render();
  const y1 = anchor();
  if (y0 != null && y1 != null && Math.abs(y1 - y0) > 1) panel.scrollTop += y1 - y0;
  save();
}

// 一天：在哪座城市（和住的不一樣就是一日遊）、主角、為什麼這樣排
function dayInfo(date) {
  const day = dayOf(date), stop = stopForDate(date) || E.stops[0], e = E.days[date] || {}, opt = optionFor(date);
  const route = routeFor(date).map((id) => P[id]).filter(Boolean);
  const count = {};
  for (const p of route) count[p.city] = (count[p.city] || 0) + 1;
  const where = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || stop.city;
  const ids = opt ? opt.anchors || (opt.anchor ? [opt.anchor] : []) : day.anchors || (day.anchor ? [day.anchor] : []);
  let anchors = ids.map((id) => P[id]).filter(Boolean);
  if (!anchors.length) anchors = [P[e.pick] || route.find((p) => p.category === "sight") || route[0]].filter(Boolean);
  return { day, stop, e, opt, route, where, dayTrip: where !== stop.city, anchors, anchor: anchors[0], why: opt?.why || day.why || "" };
}
// 這座城市是怎樣的地方：Antigravity 寫的 cityGuides；還沒寫的城市先用評價最高的景點和市集頂著（provisional）
function guideOf(city) {
  const g = T.cityGuides?.[city] || {};
  const stop = cityStops(city)[0];
  let hl = (g.highlights || []).map((id) => P[id]).filter(Boolean);
  const provisional = !hl.length;
  if (provisional) hl = T.places.filter((p) => p.city === city && ["sight", "market"].includes(p.category) && !isTrap(p)).sort(byRating).slice(0, 8);
  return { intro: g.intro || stop?.intro || "", special: g.special || [], highlights: hl, hero: g.heroPhoto || (T.cityHeroes?.[city] || [])[0]?.file || stop?.hero || hl.find((p) => p.photo)?.photo, provisional,
    areas: g.areas || [], tour: g.tour?.chapters?.length ? g.tour : null, around: g.gettingAround || null };
}
// ---------- 行程表的資料（model.md：Station、Ride、Leg、行程表） ----------
const MODE = { walk: ["footprints", "走路"], subway: ["train-front-tunnel", "地鐵"], sbahn: ["train-front", "S-Bahn"], tram: ["tram-front", "電車"], bus: ["bus", "公車"], coach: ["bus", "巴士"], train: ["train-front", "火車"], taxi: ["car-taxi-front", "計程車"], ferry: ["ship", "渡輪"], cablecar: ["cable-car", "纜車"], transit: ["train-front", "搭車"], flight: ["plane", "飛機"] };
// agent 舊的 transitLegs 寫中文的方式（「地鐵 U1」「高空纜車」），新的寫英文代號
const modeOf = (s = "") => (MODE[s] ? s : /纜車/.test(s) ? "cablecar" : /渡輪|船/.test(s) ? "ferry" : /S-?Bahn/i.test(s) ? "sbahn" : /地鐵|U-?Bahn|U\d/i.test(s) ? "subway" : /電車|tram/i.test(s) ? "tram" : /公車|巴士|bus/i.test(s) ? "bus" : /計程車|taxi/i.test(s) ? "taxi" : /火車|train|RJ|ICE/i.test(s) ? "train" : "transit");
const LIVE = {}; // 網站自己問到的走路路線（Edited route 多出來的兩站），也存進資料庫的 walk_legs
const stationOf = (id) => (T.skeleton.stations || []).find((s) => s.id === id);
function spot(id) {
  if (!id) return null;
  if (P[id]) return P[id];
  const h = hotelOf(id);
  if (h) return { ...h, kind: "hotel", name: h.shortName };
  const s = stationOf(id);
  if (s) return { ...s, kind: id === "home" ? "home" : "station", name: s.zh || s.name };
  return null;
}
const isPlace = (x) => !!(x && P[x.id] === x);
// 兩個相鄰的地方之間怎麼去（Leg）：agent 寫的搭車段先，再來走路路線，最後網站自己估
function legOf(a, b) {
  const t = T.transitLegs?.[`${a.id}->${b.id}`];
  if (t) return { mode: modeOf(t.mode), min: t.durationMin, text: t.text };
  const w = L[`${a.id}>${b.id}`] || LIVE[`${a.id}>${b.id}`];
  // 走路超過 30 分鐘、agent 又沒寫怎麼搭車：當成要搭車，時間照走路的三分之一多一點估
  if (w && w.min > 30 && !w.ferry) return { mode: "transit", min: Math.round(w.min / 2.5) + 8, text: `搭車（走路要 ${w.min} 分）`, approx: true, coords: w.coords };
  if (w) return { mode: w.ferry ? "ferry" : "walk", min: Math.max(1, w.min), coords: w.coords };
  const km = meters(a, b) / 1000, m = walkGuess(a, b);
  if (km > 8) return { mode: "train", min: Math.round(km * 0.9 + 25), text: `搭車，直線約 ${Math.round(km)} 公里`, approx: true };
  if (m > 25) return { mode: "transit", min: Math.round(m / 2.5) + 8, text: `搭車，直線約 ${km.toFixed(1)} 公里`, approx: true, ask: true };
  return { mode: "walk", min: m, approx: true, ask: true };
}
// 這天的營業時間：[[開, 關], …]（分鐘）；休息是 []；看不懂是 null
function hoursList(p, date) {
  const h = hoursOn(p, date);
  if (!h) return null;
  if (/^(休|公休|休息|關)/.test(h)) return [];
  const out = [...h.matchAll(/(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/g)].map((m) => { const a = toMin(m[1]), b = toMin(m[2]); return [a, b <= a ? b + 1440 : b]; });
  return out.length ? out : null;
}
// 這天要搭的 Ride：訂好的（Flight、Transfer）和現在的 Plan 的 Day-trip ride
const ridesOn = (date) => [...(T.skeleton.rides || []).filter((x) => x.date === date), ...(optionFor(date)?.rides || (decisionOf(date) ? [] : dayOf(date)?.rides) || [])];
function scheduleOf(date, routeOverride) {
  const { day, stop, route: r0, opt } = dayInfo(date), route = routeOverride || r0;
  return buildSchedule({ date, route, startAt: opt?.startTime || day.defaultStartTime, base: spot(stop.hotelId), rides: ridesOn(date), spot, legOf, hours: (p) => hoursList(p, date) });
}
// 加進這天：放在多走最少路的位置
function insertCheapest(date, id) {
  const ids = routeFor(date), p = P[id], hotel = spot(dayInfo(date).stop.hotelId);
  let best = { i: ids.length, cost: Infinity };
  for (let i = 0; i <= ids.length; i++) {
    const a = i ? P[ids[i - 1]] : hotel, b = P[ids[i]];
    if ((a && a.city && a.city !== p.city) && (b && b.city !== p.city)) continue;
    const cost = (a ? meters(a, p) : 0) + (b ? meters(p, b) : 0) - (a && b ? meters(a, b) : 0);
    // 先避開會讓這天多出問題的位置（訂位遲到、到了已經關門、趕不上車），再比多走的路
    const route = [...ids.slice(0, i), id, ...ids.slice(i)];
    let warns = 0;
    try { warns = (scheduleOf(date, route.map((x) => P[x]).filter(Boolean)) || []).reduce((n, y) => n + (y.notes || []).filter((z) => z.type === "warn").length, 0); } catch { warns = 0; }
    if (warns < (best.warns ?? Infinity) || (warns === best.warns && cost < best.cost)) best = { i, cost, warns };
  }
  return [...ids.slice(0, best.i), id, ...ids.slice(best.i)];
}
// Edited route 多出來的兩站：問走路路線服務，存起來，問到就重畫
const asking = new Set();
function askWalks(rows) {
  for (const x of rows) {
    if (x.kind !== "leg" || !x.ask || !x.a || !x.b) continue;
    const key = `${x.a.id}>${x.b.id}`;
    if (asking.has(key) || LIVE[key]) continue;
    asking.add(key);
    const q = { locations: [{ lat: x.a.lat, lon: x.a.lon }, { lat: x.b.lat, lon: x.b.lon }], costing: "pedestrian", directions_options: { units: "kilometers" } };
    fetch(`https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(JSON.stringify(q))}`).then((res) => res.json()).then((j) => {
      const leg = j.trip?.legs?.[0];
      if (!leg) return;
      const coords = decodePolyline(leg.shape);
      const ferry = (leg.maneuvers || []).some((m) => m.travel_type === "ferry");
      LIVE[key] = { min: Math.round(j.trip.summary.time / 60), km: j.trip.summary.length, coords, ferry };
      db?.doc(`walk_legs/${key.replace(">", "__")}`).set(LIVE[key]).catch(() => {});
      if (current?.kind === "day") render();
    }).catch(() => {});
  }
}
// Valhalla 的 polyline6
function decodePolyline(s) {
  const out = []; let i = 0, lat = 0, lon = 0;
  while (i < s.length) {
    for (const k of [0, 1]) {
      let r = 0, sh = 0, b;
      do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
      const d = r & 1 ? ~(r >> 1) : r >> 1;
      if (k === 0) lat += d; else lon += d;
    }
    out.push([lon / 1e6, lat / 1e6]);
  }
  return out;
}

// 拖曳的共用設定：拖著的那張浮在手指下（fallback 放在 body，樣式見 .tp-s-drag），原位留一個空位；拖到捲動區的邊緣自動捲
// fallbackTolerance：按下之後移動超過 6px 才算開始拖；沒有它，點小卡時手滑 1px 就變成拖曳，打不開地點卡
const DRAG = { animation: 160, forceFallback: true, fallbackOnBody: true, fallbackTolerance: 6, fallbackClass: "tp-s-drag", ghostClass: "is-ghost", chosenClass: "is-chosen",
  scroll: true, bubbleScroll: true, scrollSensitivity: 90, scrollSpeed: 16 };
// 畫面下方的一行提示（加進這天之後）：幾秒後自己消失；可以帶一個按鈕
let toastTimer = 0;
function toast(text, { label, go } = {}) {
  let el = document.querySelector(".tp-toast");
  if (!el) { el = document.createElement("div"); el.className = "tp-toast"; el.setAttribute("role", "status"); el.dataset.checkIgnore = "shift:step 提示從下面滑出來，是刻意的"; document.body.append(el); }
  el.innerHTML = `<span>${esc(text)}</span>${label ? `<button type="button">${esc(label)}</button>` : ""}`;
  el.querySelector("button")?.addEventListener("click", () => { el.classList.remove("is-shown"); go?.(); });
  el.classList.add("is-shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-shown"), 5000);
}

// 一個地點排在哪幾天（第幾站）
const daysWith = (id) => T.days.map((d) => ({ date: d.date, n: routeFor(d.date).indexOf(id) + 1 })).filter((x) => x.n > 0);
// 一座城市出現在哪幾天（住在那裡或一日遊去）
const daysIn = (city) => T.days.map((d) => d.date).filter((date) => { const x = dayInfo(date); return x.where === city || x.stop.city === city; });

// ---------- 路由 ----------
function parse() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  let card = null;
  const pi = parts.indexOf("p");
  if (pi >= 0) { card = P[parts[pi + 1]] || null; parts.splice(pi); }
  const [kind, a, b, c, d] = parts;
  if (kind === "day" && dayOf(a)) return { kind: "day", date: a, card };
  if (kind === "city") {
    if (stopOf(a) && b && dayOf(b)) return { kind: "day", date: b, card }; // 舊的網址 #/city/<站點>/<日期>
    const city = stopOf(a)?.city || a;
    const tour = T.cityGuides?.[city]?.tour;
    if ((b === "tour" || b === "read") && tour?.chapters?.length) { // read：舊的讀本網址
      const ch = tour.chapters.find((x) => x.id === c);
      return { kind: "tour", city, ch: ch ? ch.id : null, n: ch ? Math.min(Math.max(1, +d || 1), ch.slides.length) : 0, card };
    }
    if (b === "mark") return { kind: "mark", city, place: c === "done" || P[c]?.city === city ? c : null, card };
    if (E.cities?.[city] || cityStops(city).length) return { kind: "city", city, card };
  }
  if (kind === "place" && P[a]) return dayOf(b) ? { kind: "day", date: b, card: P[a] } : { kind: "city", city: P[a].city, card: P[a] }; // 舊的網址
  return { kind: "trip", card };
}
const baseHash = (r) => (r.kind === "day" ? `#/day/${r.date}` : r.kind === "city" ? `#/city/${r.city}` : r.kind === "tour" ? `#/city/${r.city}/tour${r.ch ? `/${r.ch}/${r.n}` : ""}` : r.kind === "mark" ? `#/city/${r.city}/mark${r.place ? `/${r.place}` : ""}` : "#/");
const cardHash = (r, id) => `${baseHash(r).replace(/\/$/, "")}/p/${id}`;

let current = null, lastBase = "", fitFor = "", hadCard = null;
let moreOn = null; // 手機上「附近也可以去」按了看全部的那一天（平常只列最近的 6 個）
let reorderOn = null; // 在「調整順序」的那一天（不存；換頁就回到一般的行程表）
// cardOnly：網址只換了地點卡（同一頁開、關、換卡）：面板不重畫，只換卡和地圖上選中的那個，開卡才快
function render({ cardOnly = false } = {}) {
  const r = parse();
  // 標記頁沒指定地點：換成第一個還沒標的（網址要寫出是哪一個，標了之後才不會跳到別張）
  if (r.kind === "mark" && !r.place) { location.replace(`#/city/${r.city}/mark/${firstUnmarked(r.city) || "done"}`); return; }
  const b = baseHash(r);
  const same = b === lastBase;
  if (cardOnly && same && current) {
    renderCard(r);
    current = r;
    drawMap(r, { refit: false });
    for (const el of panel.querySelectorAll(".is-selected[data-place]")) el.classList.remove("is-selected");
    if (r.card) panel.querySelector(`[data-place="${r.card.id}"]`)?.classList.add("is-selected");
    return;
  }
  if (!same) reorderOn = null;
  const keep = same ? panel.scrollTop : 0;
  document.body.dataset.screen = r.kind;
  panel.innerHTML = sheetHead(r) + (r.kind === "day" ? dayScreen(r) : r.kind === "city" ? cityScreen(r) : r.kind === "tour" ? tourScreen(r) : r.kind === "mark" ? markScreen(r) : tripScreen());
  bind(panel, r);
  // 手機：導覽的上一張、下一張和標記的按鈕固定在畫面最下面，不跟著卡片上下
  const nav = phone() ? panel.querySelector(".tp-slide-nav") : null;
  dock.replaceChildren(...(nav ? [nav] : []));
  dock.hidden = !nav;
  document.documentElement.style.setProperty("--dock-h", `${dock.offsetHeight}px`);
  panel.scrollTop = keep;
  if (!same) {
    panelSheet.reset();
    // 換頁：收到最低的留在最低（邊看地圖邊換天），拉到頂的降到一半，看得到地圖換了地方；導覽和標記一張一張翻的時候不動
    if (panelSheet.at === "full" && !(r.kind === current?.kind && ["tour", "mark"].includes(r.kind))) panelSheet.show("half");
    else panelSheet.refresh();
  }
  renderTop(r);
  renderCard(r);
  hangBrackets(panel);
  setTimeout(() => hangBrackets(panel), 400); // 照片、捲軸出現後行寬可能變了：再對一次行首的括號
  current = r;
  drawMap(r, { refit: !same });
  lastBase = b;
}

// ---------- 頂列：整趟、每座城市、每一天，一直看得到 ----------
function renderTop(r) {
  const groups = E.stops.map((s) => {
    const days = s.days.map((d) => {
      const dd = dayOf(d), cur = r.kind === "day" && r.date === d;
      return `<a class="tp-nav-day${cur ? " is-current" : ""}${d === today ? " is-today" : ""}${decisionOf(d) && !chosenOf(decisionOf(d)) ? " is-open" : ""}" href="#/day/${d}"${cur ? ' aria-current="page"' : ""} title="${esc(md(d))} ${esc((E.days[d] || {}).title || dd.headline)}${decisionOf(d) && !chosenOf(decisionOf(d)) ? "（紅點：這天還沒選走法）" : ""}"><b>${+d.slice(8)}</b><small>${d === today ? "今天" : `週${esc(dd.weekday)}`}</small></a>`;
    }).join("");
    const curCity = ["city", "tour", "mark"].includes(r.kind) && r.city === s.city;
    return `<div class="tp-nav-stop" style="--stop:${s.color}"><a class="tp-nav-city${curCity ? " is-current" : ""}" href="#/city/${s.city}"${curCity ? ' aria-current="page"' : ""}>${esc(s.zh)}</a><div class="tp-nav-days">${days}</div></div>`;
  }).join("");
  top.innerHTML = `<a class="tp-nav-home${r.kind === "trip" ? " is-current" : ""}" href="#/"${r.kind === "trip" ? ' aria-current="page"' : ""}><span class="tp-nav-mark">${icon("map")}</span><span class="tp-nav-title">${esc(E.title)}</span></a>
    <nav class="tp-nav" aria-label="城市和日子" data-check-ignore="frame:dup-label,shift:stable 頂列是整趟的目錄，手機上會捲到現在看的那一天">${groups}</nav>`;
  // 捲到這一站的開頭（城市名在最左邊），現在這一天放不下時才再往右捲到剛好看得到
  const nav = top.querySelector(".tp-nav"), cur = nav?.querySelector(".is-current");
  if (nav && cur) {
    const group = cur.closest(".tp-nav-stop") || cur;
    const left = group.offsetLeft - nav.offsetLeft - 8;
    const need = cur.offsetLeft - nav.offsetLeft + cur.offsetWidth - nav.clientWidth + 16;
    nav.scrollLeft = Math.max(left, need);
  }
}

// ---------- 地點卡：開在面板旁邊，主畫面不換 ----------
function renderCard(r) {
  const p = r.card, first = cardEl.hidden || cardSheet.at === "hidden";
  document.body.classList.toggle("has-card", !!p);
  if (!p) { closeCard(); return; }
  cardEl.hidden = false;
  cardEl.setAttribute("data-check-ignore", "frame:dup-label,shift:step,shift:stable 地點卡是疊在畫面上的另一層，名字和下面的清單一樣；手機上從底下滑上來");
  cardEl.innerHTML = cardHead(p, r, r.date || daysWith(p.id)[0]?.date || null) + placeCard(p, r);
  cardEl.scrollTop = 0;
  bind(cardEl, r);
  hangBrackets(cardEl);
  for (const b of cardEl.querySelectorAll(".tp-card-close, .tp-sheet-close")) b.addEventListener("click", () => { location.hash = baseHash(r); });
  // 手機：從地圖點開的先露一小段（看得到地圖），從清單點開的到一半；已經開著就留在原本的高度
  if (phone()) {
    cardSheet.reset();
    if (first) { cardSheet.show("hidden", { animate: false }); cardEl.getBoundingClientRect(); cardSheet.show(fromMap ? "peek" : "half"); }
    else cardSheet.refresh();
    if (panelSheet.at !== "hidden") { panelWas = panelSheet.at; panelSheet.show("hidden"); }
  }
  if (toDeep === p.id) {
    if (phone()) cardSheet.show("full");
    const deep = cardEl.querySelector(".tp-deep"), head = phone() ? cardEl.querySelector(".tp-sheet-head")?.offsetHeight || 0 : 0;
    if (deep) cardEl.scrollTop += deep.getBoundingClientRect().top - cardEl.getBoundingClientRect().top - head - 12;
  }
  toDeep = null;
  fromMap = false;
}
function closeCard() {
  if (!phone() || cardEl.hidden) { cardEl.hidden = true; cardEl.innerHTML = ""; }
  else cardSheet.show("hidden"); // 滑下去之後才清掉（onSettle）
  if (panelSheet.at === "hidden") panelSheet.show(panelWas);
}

// ---------- 手機的 Sheet（model.md）：面板和地點卡各一張，蓋在鋪滿的地圖上 ----------
let toDeep = null; // 從導覽入口點了哪個地點：地點卡開到「深入」那一段
let fromMap = false, panelWas = "half";
const safe = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-px")) || 0;
const part = (el, sel) => el.querySelector(sel)?.offsetHeight || 0;
const halfway = (k) => Math.round(innerHeight * k);
const activeSheet = () => (cardEl.hidden || cardSheet.at === "hidden" ? panelSheet : cardSheet);
// 地圖被蓋住多少（px）：拉到頂時看不到地圖，照一半算
const cover = () => { if (!phone()) return 0; const s = activeSheet(); return s.height(s.at === "full" || s.at === "hidden" ? "half" : s.at); };
const follow = (h, animate) => {
  const half = activeSheet().height("half");
  for (const c of mapEl.querySelectorAll(".maplibregl-ctrl-bottom-left, .maplibregl-ctrl-bottom-right")) { c.style.transition = animate ? "transform 0.32s cubic-bezier(0.32, 0.72, 0, 1)" : "none"; c.style.transform = phone() ? `translateY(${-Math.min(h, half)}px)` : ""; }
};
const settle = (s) => (d, was, by) => {
  toggleBtn?.classList.toggle("is-shown", phone() && activeSheet().at === "full");
  if (s === cardSheet && d === "hidden") { if (!current?.card) { cardEl.hidden = true; cardEl.innerHTML = ""; } return; }
  if (s !== activeSheet() || !map) return;
  mapCover();
  // 地點卡拉高之後蓋到了那個地點：把它移回看得到的地方
  if (s === cardSheet && d === "half" && current?.card) map.reveal([current.card.lon, current.card.lat], { padding: phonePad() });
  // 面板自己升降、地圖沒被拖過：照露出來的大小重新框這一頁的範圍
  if (s === panelSheet && by === "user" && lastFit && d !== "full" && was !== "full" && !mapEl.classList.contains("is-moved")) map.fit(lastFit.pts, { ...lastFit, padding: phonePad(), animate: true });
};
const mapCover = () => {
  mapEl.style.setProperty("--map-cover", phone() ? `${cover()}px` : "");
  if (!map) return;
  follow(activeSheet().height(), false);
  if (map.geo) map.geo.options.fitBoundsOptions.padding = { top: 40, bottom: cover() + 40, left: 40, right: 40 };
  map.layoutPins();
  map.declutter();
};
const phonePad = (side = 36) => ({ top: 64, bottom: cover() + 28, left: side, right: side });
let lastFit = null; // 這一頁框的範圍，給 Sheet 升降之後重框
const panelSheet = createSheet(panel, {
  heights: () => ({ peek: part(panel, ".tp-sheet-head") + part(panel, ".tp-sheet-next") + dock.offsetHeight + (dock.offsetHeight ? 0 : safe() + 8), half: halfway(0.5) + dock.offsetHeight / 2 }),
  onMove: (h, animate) => { if (cardEl.hidden || cardSheet.at === "hidden") follow(h, animate); },
  onSettle: (...x) => settle(panelSheet)(...x),
});
const cardSheet = createSheet(cardEl, {
  heights: () => ({ peek: part(cardEl, ".tp-sheet-head") + 112 + safe(), half: halfway(0.56) }),
  onMove: (h, animate) => follow(Math.max(h, cardSheet?.at === "hidden" ? panelSheet.height(panelWas) : 0), animate),
  onSettle: (...x) => settle(cardSheet)(...x),
  canClose: true,
  onClose: () => { if (current) location.hash = baseHash(current); },
});
// 地圖要給人看的時候：拉到頂的降到一半，其他不動。keep：剛按的那一列，降下來之後還看得到
function showMap(keep) {
  if (!phone()) return;
  const s = activeSheet();
  if (s.at === "full") s.show("half");
  if (keep && s === panelSheet && s.at === "half") { const y = keep.getBoundingClientRect().top - panel.getBoundingClientRect().top - part(panel, ".tp-sheet-head") - 16; if (y > panelSheet.height("half") - 200 || y < 0) panel.scrollBy({ top: y, behavior: "smooth" }); }
}
// 手機上每一頁最上面固定的標題列：把手、這一頁是什麼，一天頁左右換天；收到最低時露出來的就是它
function sheetHead(r) {
  const bar = (k, title, { prev, next, more = "" } = {}) => `<div class="tp-sheet-head${prev || next ? " has-steps" : ""}" data-check-ignore="frame:dup-label,shift:stable 手機的標題列：每一頁的名字長短不同">
    <button type="button" class="tp-sheet-grip" aria-label="展開或收起"></button>
    ${prev || next ? (prev || `<span></span>`) : ""}<div class="tp-sheet-title"><p class="tp-sheet-k">${k}</p><p class="tp-sheet-h" role="heading" aria-level="1">${title}</p></div>${prev || next ? (next || `<span></span>`) : ""}
  </div>${more}`;
  if (r.kind === "day") {
    const { day, e, opt, where, dayTrip } = dayInfo(r.date), i = T.days.findIndex((d) => d.date === r.date);
    const step = (d, ic, label) => `<a class="tp-daynav" href="${d ? `#/day/${d.date}` : "#/"}" aria-label="${d ? `${label} ${md(d.date)}` : "整趟"}">${icon(ic)}</a>`;
    const dec = decisionOf(r.date);
    const title = dec && chosenOf(dec) ? `${E.decisions?.[dec.id]?.options?.[opt.id]?.name || opt.shortTitle}${dayTrip ? "一日遊" : ""}` : e.title || day.headline;
    // 下一站：今天照現在的時間，其他天是第一站
    const stops = scheduleOf(r.date).filter((x) => x.kind === "place"), now = new Date().getHours() * 60 + new Date().getMinutes();
    const isToday = r.date === today, x = isToday ? stops.find((y) => y.until > now) : stops[0];
    const more = x ? `<a class="tp-sheet-next" href="${cardHash(r, x.p.id)}" data-place="${x.p.id}" data-check-ignore="frame:dup-label 這天的第一站或下一站，下面的行程表裡也有它"><span>${!isToday ? "第一站" : x.at <= now ? "現在" : "下一站"}</span><b>${esc(zhName(x.p))}</b><time>${fixedAt(x) ? hm(x.at) : `約 ${half(x.at)}`}</time></a>` : "";
    return bar(`${md(r.date)} ${isToday ? "今天" : `週${esc(day.weekday)}`}・<a href="#/city/${where}">${esc(cityName(where).zh)}</a>${dayTrip && !/一日遊/.test(title) ? "・一日遊" : ""}`, esc(title), { prev: step(T.days[i - 1], "chevron-left", "前一天"), next: step(T.days[i + 1], "chevron-right", "後一天"), more });
  }
  if (r.kind === "trip") return bar(`${esc(E.travellers)}・${esc(E.dates)}`, esc(E.title));
  const name = cityName(r.city);
  if (r.kind === "city") {
    const stops = cityStops(r.city), dates = daysIn(r.city);
    return bar(stops.length ? stops.map((s) => `${esc(s.dates)}・${s.nights} 晚`).join("，") : dates.length ? `一日遊・${dates.map(md).join("、")}` : "還沒排進哪一天", `${esc(name.zh)}<small>${esc(name.de)}</small>`);
  }
  if (r.kind === "tour") {
    const chs = guideOf(r.city).tour.chapters, ch = chs.find((c) => c.id === r.ch);
    if (!ch) return bar(`${chs.length} 章・約 ${tourMin(chs)} 分鐘`, `${esc(name.zh)}導覽`);
    const g = GROUPS[ch.group]?.[0];
    return bar(`${g && g !== ch.title ? `${g}・` : ""}${esc(ch.title)}・${r.n} / ${ch.slides.length}`, esc(ch.slides[r.n - 1].title));
  }
  const deck = deckOf(r.city), n = markCounts(r.city), p = P[r.place], k = deck.indexOf(p);
  if (!p) return bar(esc(name.zh), n.left ? `標了 ${deck.length - n.left} 個，還有 ${n.left} 個沒標` : `${deck.length} 個地點都標好了`);
  return bar(`${esc(name.zh)}・第 ${k + 1} 個，共 ${deck.length} 個・${n.left ? `還沒標 ${n.left}` : "都標了"}`, esc(zhName(p)));
}
// 地點卡的標題列：名字、評分、類別、這天開到幾點，和導航、關掉
function cardHead(p, r, date) {
  const g = p.googleMaps || {}, hs = date ? hoursList(p, date) : null, end = hs?.length ? hs.at(-1)[1] % 1440 : null;
  const day = r.kind === "day" ? "" : `${md(date || today)} `; // 一天頁打開的就是那一天，不再寫日期
  const facts = [
    g.rating ? `<span class="tp-star">${icon("star")}${Number(g.rating).toFixed(1)}</span>${g.reviewCount ? ` (${esc(g.reviewCount)})` : ""}` : "",
    esc(E.categories[p.category] || ""),
    hs && !hs.length ? `${day}沒開` : end != null ? `${day}開到 ${hm(end)}` : "",
  ].filter(Boolean).map((x) => `<span class="tp-nb">${x}</span>`).join("・");
  const near = cityStops(p.city).some((s) => { const h = hotelOf(s.hotelId); return h && meters(h, p) < 2500; });
  return `<div class="tp-sheet-head is-card" data-check-ignore="frame:dup-label 地點卡的標題列"><button type="button" class="tp-sheet-grip" aria-label="展開或收起"></button>
    <p class="tp-sheet-h" role="heading" aria-level="1">${esc(zhName(p))}</p>
    <a class="tp-sheet-btn is-go" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}&travelmode=${near ? "walking" : "transit"}" target="_blank" rel="noopener" aria-label="用 Google Maps 導航過去">${icon("navigation")}導航</a>
    <button type="button" class="tp-sheet-btn tp-sheet-close" aria-label="關掉">${icon("x")}</button>
    <p class="tp-sheet-k">${facts}</p></div>`;
}

// Interest 的四種（model.md）：一定要去（排成那天的重點）、還不錯（順路、合適就排）、沒意見（沒有更好的才排）、沒興趣（不排）；icons：放不下字的小卡片只畫圖示（字在 aria-label 和 title）；big：標記頁，帶鍵盤的數字
const MARKS = [["want", "heart", "一定要去"], ["like", "thumbs-up", "還不錯"], ["maybe", "meh", "沒意見"], ["skip", "ban", "沒興趣"]];
const MARK_NAME = Object.fromEntries(MARKS.map(([v, , n]) => [v, n]));
function markButtons(p, { small = false, icons = false, big = false } = {}) {
  const v = interestOf(p.id);
  return `<div class="tp-marks${small ? " is-small" : ""}${icons ? " is-icons" : ""}${big ? " is-big" : ""}" role="group" aria-label="${esc(zhName(p))}">${MARKS.map(([val, ic, label], k) =>
    `<button type="button" class="tp-mark is-${val}" data-mark="${p.id}" data-val="${val}" aria-pressed="${v === val}"${icons ? ` aria-label="${label}" title="${label}"` : big ? ` title="鍵盤 ${k + 1}"` : ""}>${icon(ic)}${icons ? "" : `<span>${label}</span>`}</button>`).join("")}</div>`;
}
const byText = (x) => (Array.isArray(x) ? x.join("、") : x || "");

const KIND = { dish: "餐點", inside: "店裡", outside: "外觀", menu: "菜單" };
function gallery(p) {
  const list = p.photos?.length > 1 ? p.photos : null;
  if (!list) return `<div class="tp-card-photo tp-photo">${photo(p.photo, p.category, { eager: true, alt: zhName(p), sizes: "420px" })}</div>`;
  return `<div class="tp-card-photo tp-gallery" data-check-ignore="frame:clip 照片一張一張橫著滑，右邊的是下一張">
    <div class="tp-gallery-track">${list.map((x, i) => `<figure class="tp-photo">${photo(x.file, p.category, { eager: i === 0, lazy: false, alt: `${zhName(p)}：${KIND[x.kind] || ""}`, sizes: "420px" })}<figcaption>${esc(KIND[x.kind] || "")}</figcaption></figure>`).join("")}</div>
    <button type="button" class="tp-gallery-btn is-prev" aria-label="上一張" hidden>${icon("chevron-left")}</button>
    <button type="button" class="tp-gallery-btn is-next" aria-label="下一張">${icon("chevron-right")}</button>
    <div class="tp-gallery-dots">${list.map((_, i) => `<i${i ? "" : ' class="is-on"'}></i>`).join("")}</div>
  </div>`;
}
// 一句話和上面已經寫的（為什麼去、介紹）重複一半以上，就不再放進小提醒
const bigrams = (s) => { const t = (s || "").replace(/[\s，。、；：！？「」（）()]/g, ""); return new Set([...t].slice(1).map((c, i) => t[i] + c)); };
// 店家的 Google Maps 網址是用中文名字搜尋的（搜不到）：改用德文名字加城市
function gmapsUrl(p) {
  const u = p.googleMaps?.url || "";
  let q = "";
  try { q = decodeURIComponent(u.split("?")[1] || ""); } catch {}
  if (u && !/[\u3400-\u9fff]/.test(q)) return u;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${deName(p) || p.name || zhName(p)} ${cityName(p.city).de}`)}`;
}
function tipNew(p) {
  if (!p.oneLiner) return false;
  const a = bigrams(p.oneLiner);
  if (!a.size) return false;
  for (const s of [p.whyGo, p.intro]) { const b = bigrams(s); if ([...a].filter((x) => b.has(x)).length / a.size > 0.5) return false; }
  return true;
}
function placeCard(p, r) {
  const date = r.date || daysWith(p.id)[0]?.date || cityStops(p.city)[0]?.days[0] || null;
  const g = p.googleMaps || {};
  const rating = g.rating ? Number(g.rating).toFixed(1) : "";
  const hours = hoursOn(p, date);
  const close = closeOn(p, date);
  const walk = p.walkFromHotelMin != null ? `走 ${p.walkFromHotelMin} 分` : (p.hotelDistText || "").replace(/^飯店/, "");
  const facts = [
    ["clock", date ? `${md(date)} 開` : "開放時間", hours || "沒有資料", close && toMin(close) <= 17 * 60],
    ["footprints", "從飯店", walk || "—"],
    ["banknote", "花費", (p.priceText || "—").replace(/\s*[·，]\s*/g, "\n")],
    ["ticket", "訂位、付款", p.cashOnly ? "只收現金" : p.needsBooking ? "要先訂位" : "不用訂位", p.cashOnly || p.needsBooking],
  ].map(([ic, k, v, warn]) => `<div class="tp-fact"><span class="tp-fact-k">${icon(ic)}${esc(k)}</span><span class="tp-fact-v${warn ? " is-warn" : ""}">${esc(v)}</span></div>`).join("");
  const order = [["Doris", p.dorisOrder, "heart"], ["Kyle", p.kyleOrder, "utensils"]].filter(([, t]) => t)
    .map(([who, t, ic]) => `<div class="tp-order-card"><span class="tp-order-who">${icon(ic)}${who} 可以點</span><p>${esc(t)}</p></div>`).join("");
  const quotes = (p.quotes || []).map((q) => {
    const src = /小紅書/.test(q.platform || q.source) ? ["xhs", "紅"] : /YouTube/i.test(q.platform || q.source) ? ["yt", "YT"] : ["other", "…"];
    return `<div class="tp-quote"><span class="tp-quote-src ${src[0]}" aria-label="${esc(q.platform || q.source)}">${src[1]}</span><div><p class="tp-quote-text">「${esc(q.text)}」</p><p class="tp-quote-by">${esc(q.platform || q.source)}・${esc(q.author)}・${esc(q.date)}${q.url ? `・<a href="${esc(q.url)}" target="_blank" rel="noopener">原文</a>` : ""}</p></div></div>`;
  }).join("");
  const review = g.goodReviews?.length || g.badReviews?.length ? `<div class="tp-review">
    ${g.goodReviews?.length ? `<div class="is-good"><h3>說好的</h3><ul>${g.goodReviews.map((x) => `<li>${icon("check")}<span>${esc(x)}</span></li>`).join("")}</ul></div>` : ""}
    ${g.badReviews?.length ? `<div class="is-bad"><h3>要小心的</h3><ul>${g.badReviews.map((x) => `<li>${icon("circle-alert")}<span>${esc(x)}</span></li>`).join("")}</ul></div>` : ""}</div>` : "";
  const menu = !order && g.menuHighlights?.length ? `<section class="tp-card-sec"><h2 class="tp-h3">有什麼</h2><div class="tp-menu">${g.menuHighlights.map((m) => `<span>${esc(m)}</span>`).join("")}</div></section>` : "";
  const on = daysWith(p.id);
  const de = deName(p);
  return `<div class="tp-card-in" data-feedback-label="地點卡：${esc(zhName(p))}">
    <button type="button" class="tp-card-close" aria-label="關掉">${icon("x")}</button>
    ${gallery(p)}
    <div class="tp-card-body">
      <header class="tp-card-head">
        <span class="tp-cat" data-cat="${p.category}">${esc(E.categories[p.category] || "")}${p.city !== (r.city || (r.date && dayInfo(r.date).where)) ? `・${esc(cityName(p.city).zh)}` : ""}</span>
        <h1 class="tp-card-name"><a href="${esc(gmapsUrl(p))}" target="_blank" rel="noopener" title="在 Google Maps 打開">${esc(zhName(p))}${icon("external-link")}</a></h1>
        ${de ? `<p class="tp-card-de">${esc(de)}</p>` : ""}
        ${rating ? `<p class="tp-card-rating"><span class="tp-star">${icon("star")}${rating}</span><span>Google ${esc(g.reviewCount)} 則評論</span></p>` : ""}
      </header>
      ${markButtons(p)}
      ${r.kind === "day" ? (routeFor(r.date).includes(p.id) ? `<button type="button" class="tp-card-route" data-route-remove="${p.id}">${icon("x")}從 ${md(r.date)} 的行程表拿掉</button>` : `<button type="button" class="tp-card-route is-add" data-route-add="${p.id}">${icon("plus")}加進 ${md(r.date)} 的行程表</button>`) : ""}
      ${on.length ? `<p class="tp-card-on">${icon("calendar-clock")}排在 ${on.map((x) => `<a href="#/day/${x.date}/p/${p.id}">${md(x.date)} 第 ${x.n} 站</a>`).join("、")}${interestOf(p.id) === "skip" ? "；你們標了沒興趣，重排時拿掉" : ""}</p>` : `<p class="tp-card-on is-free">${icon("calendar-clock")}還沒排進哪一天</p>`}
      <p class="tp-card-intro">${nb(p.whyGo || p.intro || p.oneLiner)}</p>
      ${p.deep ? deepSection(p.deep) : ""}
      ${p.whyGo && p.intro ? `<p class="tp-card-more">${esc(p.intro)}</p>` : ""}
      ${p.howLong || p.bestTime || byText(p.recommendedBy) ? `<ul class="tp-card-meta">${p.howLong ? `<li>${icon("clock")}<span>待 ${esc(p.howLong)}</span></li>` : ""}${p.bestTime ? `<li>${icon("sun")}<span>${esc(p.bestTime)}</span></li>` : ""}${byText(p.recommendedBy) ? `<li>${icon("sparkles")}<span>${esc(byText(p.recommendedBy))}</span></li>` : ""}</ul>` : ""}
      <div class="tp-facts">${facts}</div>
      ${order ? `<section class="tp-card-sec"><h2 class="tp-h3">兩個人點什麼</h2><div class="tp-order">${order}</div></section>` : menu}
      ${tipNew(p) || p.avoidDish ? `<section class="tp-card-sec"><h2 class="tp-h3">小提醒</h2><div class="tp-tips">${tipNew(p) ? `<p>${esc(p.oneLiner)}</p>` : ""}${p.avoidDish ? `<p><b>不要點：</b>${esc(p.avoidDish)}</p>` : ""}</div></section>` : ""}
      ${quotes ? `<section class="tp-card-sec"><h2 class="tp-h3">去過的人怎麼說</h2><div class="tp-quotes">${quotes}</div></section>` : ""}
      ${review ? `<section class="tp-card-sec"><h2 class="tp-h3">Google 評論</h2>${review}</section>` : ""}
      ${p.menuUrl && !/google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/.test(p.menuUrl) ? `<a class="tp-card-gmaps" href="${esc(p.menuUrl)}" target="_blank" rel="noopener">${icon("utensils")}看菜單</a>` : ""}
      <a class="tp-card-gmaps" href="${esc(gmapsUrl(p))}" target="_blank" rel="noopener">${icon("map-pin")}在 Google Maps 打開</a>
      <p class="tp-credit">${credit(p.photo, p.photoCredit)}</p>
    </div></div>`;
}

// ---------- 整趟頁（model.md 的「頁面」：規劃走到哪、等你們的事、處理完了、每一站、一定要記得） ----------
const STAGES = [
  ["想法", "挑方向"], ["機票", "買機票"], ["城市", "選城市和晚數"], ["住宿", "訂飯店"],
  ["行程", "每座城市標每個地方想不想去、選還沒決定的日子；標完跟我說，我照著重排每天的主角"],
  ["細節", "看每天的路線，想拿掉或加的地方標一下"], ["旅途中", "看今天、臨時換點"],
];
// 期限存日期；畫面上照今天算
const daysUntil = (date) => Math.round((Date.parse(date) - Date.parse(today)) / 864e5);
function dueLabel(date) {
  if (!date) return "";
  const n = daysUntil(date);
  return n < 0 ? `${md(date)} 就該做了` : n === 0 ? "今天" : n === 1 ? "明天" : `${md(date)} 前`;
}
// Todo：Antigravity 的研究（urgentItems）加上這趟的說法（editorial 的 todo）；「現場」的是 Reminder，不是 Todo
function todos() {
  const firstDay = T.days[0].date;
  const fallbackDue = (u) => { const m = /(\d{1,2})\/(\d{1,2})/.exec(u.deadlineLabel || ""); return m ? `2026-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : u.urgency === "now" ? today : new Date(Date.parse(firstDay) - 864e5).toISOString().slice(0, 10); };
  return T.urgentItems.filter((u) => u.urgency !== "info" && !(E.reminders || []).some((x) => x.id === u.id)).map((u) => {
    const e = E.todo.find((t) => t.id === u.id) || {};
    return { ...u, ...e, title: e.title || u.title, line: e.line || u.what || u.summary, due: e.due || u.due || fallbackDue(u), action: e.action ?? (u.url ? "去訂" : "") };
  }).filter((x) => {
    if (!x.option) return true;
    const dec = T.decisions.find((d) => d.options.some((o) => o.id === x.option));
    return !dec || optionFor(dec.date)?.id === x.option;
  });
}
function reminders(date) {
  const mine = (E.reminders || []).filter((x) => x.day === date);
  const own = mine.filter((x) => !x.place || routeFor(date).includes(x.place)); // 跟著某個地點的：那個地點不在這天的行程表就不提醒
  const more = T.urgentItems.filter((u) => u.urgency === "info" && u.linkedDay === date && !mine.some((x) => x.id === u.id)).map((u) => ({ title: u.title, line: u.summary }));
  return [...own, ...more];
}
function todoRow(t) {
  const done = !!state.urgentDone?.[t.id];
  const n = daysUntil(t.due);
  const go = t.action && t.url && !done ? `<a class="tp-todo-go" href="${esc(t.url)}" target="_blank" rel="noopener" data-todo-go="${esc(t.id)}">${esc(t.action)}${icon("external-link")}</a>` : "";
  const why = t.why || t.summary || "";
  const options = (t.options || []).map((o) => `<li><p><b>${esc(o.name)}</b>${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">訂${icon("external-link")}</a>` : ""}</p>${o.note ? `<span>${nb(o.note)}</span>` : ""}</li>`).join("");
  const opt = t.option ? T.decisions.flatMap((d) => d.options.map((o) => ({ d, o }))).find((x) => x.o.id === t.option) : null;
  const optName = opt ? E.decisions?.[opt.d.id]?.options?.[opt.o.id]?.name || opt.o.shortTitle : "";
  return `<li class="tp-wait-item is-todo${n <= 0 && !done ? " is-urgent" : ""}${done ? " is-done" : ""}" data-feedback-label="待辦：${esc(t.title)}">
    <span class="tp-wait-kind">${icon("ticket")}</span>
    <details class="tp-wait-body tp-wait-fold">
      <summary><p class="tp-wait-top"><span class="tp-wait-due">${esc(done ? "處理完了" : dueLabel(t.due))}</span>${opt ? `<span class="tp-wait-if">選了${esc(optName)}才要做</span>` : ""}</p>
      <p class="tp-wait-title">${esc(t.title)}${done ? "" : icon("chevron-right")}</p>${done ? "" : `<p class="tp-wait-line">${nb(t.line)}</p>`}</summary>
      ${done ? "" : `
        ${why ? `<div class="tp-todo-why"><b>為什麼現在</b><p>${nb(why)}</p></div>` : ""}
        ${t.ifNot ? `<div class="tp-todo-why"><b>不處理會怎樣</b><p>${nb(t.ifNot)}</p></div>` : ""}
        ${options ? `<ul class="tp-todo-options">${options}</ul>` : ""}
        ${t.liveCheck ? `<p class="tp-todo-check-note">${icon("check")}<span>${nb(t.liveCheck)}</span></p>` : ""}
        ${go}`}
    </details>
    <button class="tp-todo-check" type="button" data-todo="${esc(t.id)}" aria-pressed="${done}" aria-label="${done ? "標回還沒處理" : "標成處理完了"}">${icon("check")}</button>
  </li>`;
}
function decisionRow(dec) {
  const copy = E.decisions?.[dec.id] || {};
  const rec = dec.options.find((o) => o.id === dec.defaultOptionId) || dec.options[0];
  const recName = copy.options?.[rec.id]?.name || rec.shortTitle;
  const due = copy.due || dec.due || new Date(Date.parse(T.days[0].date) - 864e5).toISOString().slice(0, 10);
  return `<li class="tp-wait-item is-decision${daysUntil(due) <= 0 ? " is-urgent" : ""}" data-feedback-label="決定：${esc(copy.question || dec.title)}">
    <span class="tp-wait-kind">${icon("layers")}</span>
    <div class="tp-wait-body">
      <p class="tp-wait-top"><span class="tp-wait-due">${esc(dueLabel(due))}</span></p>
      <p class="tp-wait-title">${esc(copy.question || dec.title)}</p>
      <p class="tp-wait-line">${dec.options.map((o) => esc(copy.options?.[o.id]?.name || o.shortTitle)).join("、")}；我推薦${esc(recName)}，你們沒選的話那天就照它排。</p>
    </div>
    <a class="tp-wait-go" href="#/day/${dec.date}">去選${icon("chevron-right")}</a>
  </li>`;
}

function tripScreen() {
  const start = T.days[0].date, end = T.days[T.days.length - 1].date;
  const dayN = T.days.findIndex((d) => d.date === today);
  const until = daysUntil(start);
  const when = dayN >= 0 ? `第 ${dayN + 1} 天` : until > 0 ? `${until} 天後出發` : today > end ? "玩完了" : "";
  const cities = [...new Set(E.stops.map((s) => s.city))];

  // Stage 那一條
  const cur = Math.max(0, STAGES.findIndex(([n]) => n === (E.stage || "行程")));
  const stageHtml = STAGES.map(([n], i) => `<li class="tp-stage${i < cur ? " is-done" : i === cur ? " is-current" : ""}"${i === cur ? ' aria-current="step"' : ""}><span class="tp-stage-dot">${i < cur ? icon("check") : ""}</span><span class="tp-stage-name">${esc(n)}</span></li>`).join("");

  // 等你們的事：有期限的照期限排，沒有期限的（標地點）放後面
  const all = todos();
  const pending = all.filter((t) => !state.urgentDone?.[t.id] || justDone.has(t.id));
  const closed = all.filter((t) => state.urgentDone?.[t.id] && !justDone.has(t.id));
  const decs = T.decisions.filter((d) => !chosenOf(d));
  const decDue = (d) => E.decisions?.[d.id]?.due || d.due || new Date(Date.parse(start) - 864e5).toISOString().slice(0, 10);
  const dated = [...pending.map((t) => ({ due: t.due, html: todoRow(t) })), ...decs.map((d) => ({ due: decDue(d), html: decisionRow(d) }))].sort((a, b) => a.due.localeCompare(b.due));
  const toMark = cities.filter((c) => T.cityGuides?.[c]?.highlights?.length && deckOf(c).some((p) => !interestOf(p.id)));
  const waiting = dated.length - [...justDone].length;
  const waitHtml = dated.map((x) => x.html).join("");
  // 標想不想去：這一段（Stage「行程」）最主要的事，自己一區；每座城市一張卡
  const markCities = cities.filter((c) => T.cityGuides?.[c]?.highlights?.length);
  const markHtml = markCities.length ? `<section class="tp-section" data-feedback-label="標想不想去">
      <div class="tp-section-head"><h2 class="tp-h2">標想不想去</h2>${toMark.length ? "" : `<span class="tp-h2-note">都標完了，跟我說一聲我就重排</span>`}</div>
      <div class="tp-markcities" data-check-ignore="frame:dup-label 每座城市一張要標的卡，和下面「每一站」是同一批城市：一區是要做的事、一區是行程">${markCities.map((c) => {
        const g = guideOf(c), n = markCounts(c);
        return `<a class="tp-markcity${n.left ? "" : " is-done"}" href="#/city/${c}/mark">
          <span class="tp-photo">${photo(g.hero, "sight", { sizes: "200px", alt: cityName(c).zh })}</span>
          <span class="tp-markcity-text"><b>${esc(cityName(c).zh)}</b><span>${n.left ? `還沒標 ${n.left} 個` : "標完了"}</span>
          <span class="tp-markbar" aria-label="${MARKS.map(([v, , l]) => `${l} ${n[v]}`).join("、")}、還沒標 ${n.left}">${MARKS.map(([v]) => `<i class="is-${v}" style="flex:${n[v]}"></i>`).join("")}<i style="flex:${n.left}"></i></span>
          ${MARKS.some(([v]) => n[v]) ? `<small class="tp-markcounts">${MARKS.filter(([v]) => n[v]).map(([v, , l]) => `<span class="tp-nb">${l} ${n[v]}</span>`).join("")}</small>` : ""}</span>
        </a>`;
      }).join("")}</div>
    </section>` : "";
  const closedHtml = closed.length ? `<section class="tp-section"><details class="tp-todo-done"><summary>處理完了 ${closed.length} 件</summary><ul class="tp-wait">${closed.map(todoRow).join("")}</ul></details></section>` : "";
  const rules = (T.skeleton.hardRules || []).map((x, i) => `<li>${icon(["ban", "banknote", "ticket"][i] || "circle-alert")}<span>${esc(x)}</span></li>`).join("");

  // 去程和回程的 Ride（不在城市之間的）：排在第一站前面、最後一站後面
  const legDates = new Set(E.legs.map((l) => l.date.replace(/^0/, "")));
  const freeRides = (T.skeleton.rides || []).filter((x) => !legDates.has(x.date.slice(5).replace("-", "/").replace(/^0/, "")));
  const first = E.stops[0]?.days?.[0], last = E.stops.at(-1)?.days?.at(-1);
  const outbound = freeRides.filter((x) => x.date <= first).map((x) => rideLeg(x, "is-first")).join("");
  const homebound = freeRides.filter((x) => x.date >= last && x.date > first).map((x) => rideLeg(x, "is-last")).join("");
  const stops = E.stops.map((s, i) => {
    const leg = E.legs.find((l) => l.to === s.id);
    const legRide = leg && (T.skeleton.rides || []).find((x) => x.date.slice(5).replace("-", "/").replace(/^0/, "") === leg.date.replace(/^0/, ""));
    const legHtml = legRide ? rideLeg(legRide) : leg ? `<div class="tp-leg" data-check-ignore="block-gap 連到上下兩站的虛線，本來就要接上"><span class="tp-leg-line"></span><p class="tp-leg-text">${icon("train-front")}<span><b>${esc(leg.date)} ${esc(leg.line)}</b><small>${esc(leg.sub)}</small></span></p></div>` : "";
    const g = guideOf(s.city);
    const trips = [...new Set(s.days.map((d) => dayInfo(d)).filter((x) => x.dayTrip).map((x) => x.where))];
    const again = E.stops.findIndex((x) => x.city === s.city) !== i;
    return `${legHtml}<div class="tp-stop" style="--stop:${s.color}">
      <a class="tp-stop-photo tp-photo" href="#/city/${s.city}">${photo(g.hero, "sight", { sizes: "160px", alt: s.zh })}<span class="tp-stop-n">${i + 1}</span></a>
      <div class="tp-stop-body">
        <p class="tp-stop-head"><a class="tp-stop-name" href="#/city/${s.city}">${esc(s.zh)}</a><span class="tp-stop-de">${esc(s.de)}</span></p>
        <p class="tp-stop-meta">${esc(s.dates)}・${s.nights} 晚${again ? "・回來住最後一晚" : ""}</p>
        ${again ? "" : `<p class="tp-stop-intro">${esc(g.intro)}</p>`}
        ${trips.length ? `<p class="tp-stop-trips">一日遊：${trips.map((c) => `<a href="#/city/${c}">${esc(cityName(c).zh)}</a>`).join("、")}</p>` : ""}
        ${again ? "" : `<a class="tp-stop-go" href="#/city/${s.city}">這裡有什麼${icon("chevron-right")}</a>`}
      </div></div>`;
  }).join("");

  return `<div class="tp-screen">
    <header class="tp-hero">
      <img src="${photoUrl(E.hero.file)}" alt="" fetchpriority="high" style="object-position:${esc(E.hero.focus || "50% 50%")}">
      <div class="tp-hero-text">
        <span class="tp-hero-kicker">${esc(E.travellers)}・${esc(E.dates)}${when ? `・<b>${esc(when)}</b>` : ""}</span>
        <h1 class="tp-hero-title">${cities.length} 座城市、${T.days.length} 天</h1>
      </div>
    </header>
    <section class="tp-section" data-feedback-label="規劃走到哪">
      <div class="tp-section-head"><h2 class="tp-h2">規劃走到哪</h2></div>
      <ol class="tp-stages">${stageHtml}</ol>
      <p class="tp-stage-now"><b>現在在「${esc(STAGES[cur][0])}」：</b>${esc(STAGES[cur][1])}。</p>
    </section>
    ${markHtml}
    <section class="tp-section" id="todo">
      <div class="tp-section-head"><h2 class="tp-h2">等你們的事</h2><span class="tp-h2-note">${waiting > 0 ? `${waiting} 件，最急的在上面` : "都處理完了"}</span></div>
      <ul class="tp-wait">${waitHtml}</ul>
    </section>
    ${closedHtml}
    <section class="tp-section">
      <div class="tp-section-head"><h2 class="tp-h2">每一站</h2><span class="tp-h2-note">三座城市，最後一晚回紐倫堡</span></div>
      <div class="tp-route">${outbound}${stops}${homebound}</div>
    </section>
    ${rules ? `<section class="tp-section"><div class="tp-section-head"><h2 class="tp-h2">${esc(E.rulesTitle || "一定要記得")}</h2></div><ul class="tp-rules">${rules}</ul></section>` : ""}
    <p class="tp-credit">${credit(E.hero.file)}</p>
  </div>`;
}

// ---------- Screen：一座城市，這裡有什麼 ----------
function hlCard(p, i) {
  const v = interestOf(p.id);
  const g = p.googleMaps || {};
  const on = daysWith(p.id);
  const de = deName(p);
  const meta = [
    p.howLong ? `<span>${icon("clock")}<span>${esc(p.howLong)}</span></span>` : "",
    p.bestTime ? `<span>${icon("sun")}<span>${esc(p.bestTime)}</span></span>` : "",
    g.rating ? `<span>${icon("star")}${Number(g.rating).toFixed(1)}<small>・${esc(g.reviewCount)} 則</small></span>` : "",
  ].join("");
  return `<article class="tp-hl${v ? ` is-${v}` : ""}" data-place="${p.id}" data-feedback-label="重要景點：${esc(zhName(p))}">
    <a class="tp-hl-photo tp-photo" href="${cardHash(current || { kind: "city", city: p.city }, p.id)}" aria-label="${esc(zhName(p))}">${photo(p.photo, p.category, { sizes: "200px", alt: zhName(p) })}<span class="tp-hl-n">${i + 1}</span></a>
    <div class="tp-hl-body">
      <p class="tp-hl-top"><span class="tp-cat" data-cat="${p.category}">${esc(E.categories[p.category] || "")}</span>${on.length ? `<a class="tp-hl-on" href="#/day/${on[0].date}">排在 ${on.map((x) => md(x.date)).join("、")}${v === "skip" ? "・重排時拿掉" : ""}</a>` : v === "want" ? `<span class="tp-hl-on">還沒排・重排時放進去</span>` : ""}</p>
      <h3 class="tp-hl-name"><a href="${cardHash(current || { kind: "city", city: p.city }, p.id)}">${esc(zhName(p))}</a>${de ? `<small>${esc(de)}</small>` : ""}</h3>
      <p class="tp-hl-why">${nb(p.whyGo || p.intro || p.oneLiner)}</p>
      ${meta ? `<p class="tp-hl-meta">${meta}</p>` : ""}
      ${state.notes?.[p.id] ? `<p class="tp-note-mine">${icon("message-circle")}<span>你們寫的：${esc(state.notes[p.id])}</span></p>` : ""}
      ${markButtons(p, { small: true })}
    </div></article>`;
}

// ---------- 導覽（model.md：Tour、Chapter、Slide、Mark、Map feature） ----------
const AREA_COLORS = ["#b3261e", "#3b5878", "#c08326", "#56663a", "#7a3b4c", "#23776b"];
const lastSlide = {}; // 每座城市的導覽看到哪一張（回目錄時接著看）
const GROUPS = { worth: ["值不值得", "scale"], history: ["歷史", "landmark"], area: ["各區", "map"], food: ["吃什麼", "utensils"] };
let FEATURES = {}; // 每座城市的 Map feature（map-features.json）
const featuresOf = (city) => FEATURES[city] || [];
const MARK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const markIds = (s) => [...new Set([...`${s?.text || ""} ${(s?.table?.rows || []).flat().join(" ")}`.matchAll(MARK_RE)].map((m) => m[2]))];
const plainText = (x) => String(x || "").replace(MARK_RE, "$1");
const slideChars = (s) => plainText(s.text).length + (s.table ? s.table.rows.flat().join("").length : 0);
const tourMin = (chs) => Math.max(1, Math.round(chs.reduce((a, c) => a + c.slides.reduce((x, s) => x + slideChars(s), 0), 0) / 350));
const slideCount = (chs) => chs.reduce((a, c) => a + c.slides.length, 0);
// 一個 Mark 指到什麼
function markTarget(city, id) {
  if (P[id]) return { kind: "place", p: P[id] };
  const areas = guideOf(city).areas, i = areas.findIndex((x) => x.id === id);
  if (i >= 0) return { kind: "area", a: areas[i], color: AREA_COLORS[i % AREA_COLORS.length] };
  const f = featuresOf(city).find((x) => x.id === id);
  return f ? { kind: "feature", f, color: f.kind === "river" ? "#3d7fbf" : "#7a5236" } : null;
}
const markColor = (t) => (t.kind === "place" ? `var(--cat-${t.p.category})` : t.color);
// 字裡的 Mark 畫成可以點的字（顏色是它在地圖上的顏色）；對不到的照常寫
function markText(city, text) {
  let out = "", last = 0;
  for (const m of String(text || "").matchAll(MARK_RE)) {
    out += nb(text.slice(last, m.index));
    const tg = markTarget(city, m[2]);
    out += tg ? `<a class="tp-mk" role="button" tabindex="0" data-mk="${esc(m[2])}" style="--mk:${markColor(tg)}">${nb(m[1])}</a>` : nb(m[1]);
    last = m.index + m[0].length;
  }
  return out + nb(String(text || "").slice(last));
}
// 地圖要框的點：Place 的座標、Area 的範圍、Map feature 的線
// 河很長：只取 within（這張其他 Mark 的範圍）附近那一段；沒有就取這座城市的 Area 附近
const bboxOf = (pts) => { const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]); return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]; };
function markPts(city, id, within) {
  const t = markTarget(city, id);
  if (!t) return [];
  if (t.kind === "place") return [[t.p.lon, t.p.lat]];
  if (t.kind === "area") return t.a.polygon;
  const g = t.f.geometry, pts = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : g.coordinates.flat();
  if (t.f.kind !== "river") return pts;
  const ref = within?.length ? within : guideOf(city).areas.flatMap((a) => a.polygon);
  if (!ref.length) return pts;
  const [x0, x1, y0, y1] = bboxOf(ref), dx = Math.max((x1 - x0) * 0.2, 0.004), dy = Math.max((y1 - y0) * 0.2, 0.003);
  const near = pts.filter(([x, y]) => x > x0 - dx && x < x1 + dx && y > y0 - dy && y < y1 + dy);
  return near.length ? near : pts;
}
// 導覽的入口：一天頁的標題下面和城市頁的照片下面都放。date：那一天排到、有「深入」的地點各一顆，點了直接開到地點卡的那一段
function tourEntry(city, g, date) {
  const chs = g.tour.chapters;
  const deep = date ? routeFor(date).map((id) => P[id]).filter((p) => p?.deep) : g.highlights.filter((p) => p.deep);
  const base = date ? { kind: "day", date } : { kind: "city", city };
  return `<nav class="tp-guide-go" aria-label="${esc(cityName(city).zh)}導覽" data-feedback-label="導覽入口">
    <a class="tp-read-entry" href="#/city/${city}/tour">${icon("book-open")}<span class="tp-read-entry-text"><b>${esc(cityName(city).zh)}導覽</b><span>${slideCount(chs)} 張・約 ${tourMin(chs)} 分鐘，在路上先看</span></span>${icon("chevron-right")}</a>
    ${deep.length ? `<p class="tp-guide-go-k">到了現場，站在前面看</p><div class="tp-guide-go-on">${deep.map((p) => `<a class="tp-chip" href="${cardHash(base, p.id)}" data-deep="${p.id}" data-check-ignore="frame:dup-label 地點的名字，下面的行程表也有">${icon("map-pin")}${esc(deepName(p))}</a>`).join("")}</div>` : ""}</nav>`;
}
const deepName = (p) => p.deep.name || zhName(p);
// 地點卡的「深入」：故事、到了現場看什麼（一條可以只有字，也可以有標題和那個細節的照片）、小提醒
function deepSection(d) {
  const look = (x) => (typeof x === "string" ? `<li>${nb(x)}</li>` : `<li class="tp-look">${x.photo ? `<span class="tp-photo" style="aspect-ratio:${x.ratio || 1.5}">${photo(x.photo, "sight", { sizes: "480px", alt: x.title })}</span>` : ""}<b>${esc(x.title)}</b><p>${nb(x.text)}</p></li>`);
  return `<section class="tp-card-sec tp-deep"><h2 class="tp-h3">${icon("book-open")}深入</h2>${d.story ? `<p>${nb(d.story)}</p>` : ""}${d.look?.length ? `<h3 class="tp-deep-k">到了現場看什麼</h3><ol>${d.look.map(look).join("")}</ol>` : ""}${d.tip ? `<p class="tp-deep-tip">${icon("circle-alert")}<span>${nb(d.tip)}</span></p>` : ""}</section>`;
}
function aroundSection(a) {
  const rows = [
    a.walk ? `<li>${icon("footprints")}<span>${nb(a.walk)}</span></li>` : "",
    ...(a.lines || []).map((l) => `<li>${icon((MODE[modeOf(l.mode)] || MODE.transit)[0])}<span><b class="tp-line-chip">${esc(l.name)}</b>${nb(l.what)}</span></li>`),
    a.tickets ? `<li>${icon("ticket")}<span>${nb(a.tickets)}${a.sources?.[0] ? ` <a class="tp-around-src" href="${esc(a.sources[0])}" target="_blank" rel="noopener">官網</a>` : ""}</span></li>` : "",
  ].join("");
  return `<section class="tp-section" data-feedback-label="怎麼移動"><div class="tp-section-head"><h2 class="tp-h2">怎麼移動</h2>${a.checked ? `<span class="tp-h2-note">票價 ${md(a.checked)} 查的</span>` : ""}</div><ul class="tp-around">${rows}</ul></section>`;
}
// 導覽頁：沒指定章是目錄；有就是一張
function tourScreen(r) {
  const { city } = r, g = guideOf(city), name = cityName(city), chs = g.tour.chapters;
  const style = `style="--city:${cityStops(city)[0]?.color || "#444"}"`;
  const back = `<a class="tp-read-back" href="#/city/${city}">${icon("chevron-left")}${esc(name.zh)}</a>`;
  const at = (id, n) => `#/city/${city}/tour/${id}/${n}`;
  if (!r.ch) {
    const groups = Object.entries(GROUPS).map(([k, [label, ic]]) => {
      const list = chs.filter((c) => c.group === k);
      if (!list.length) return "";
      const solo = list.length === 1 && list[0].title === label; // 這組只有一章、名字就是組名：不再印一次組名
      return `<section class="tp-toc-group">${solo ? "" : `<h2 class="tp-toc-k">${icon(ic)}${label}</h2>`}${list.map((c) => {
        const ai = c.area ? g.areas.findIndex((x) => x.id === c.area) : -1;
        return `<a class="tp-toc-ch" href="${at(c.id, 1)}"${ai >= 0 ? ` style="--area:${AREA_COLORS[ai % AREA_COLORS.length]}"` : ""} data-area-id="${esc(c.area || "")}">
          ${ai >= 0 ? `<span class="tp-area-swatch"></span>` : `<span class="tp-toc-ic">${icon(ic)}</span>`}
          <span class="tp-toc-text"><b>${esc(c.title)}</b><small>${c.slides.length} 張・約 ${tourMin([c])} 分鐘</small></span>${icon("chevron-right")}</a>`;
      }).join("")}</section>`;
    }).join("");
    return `<div class="tp-screen tp-tour" ${style}>
      <header class="tp-tour-head">${back}</header>
      <div class="tp-toc-top"><h1>${esc(name.zh)}導覽</h1><p>${chs.length} 章・${slideCount(chs)} 張・約 ${tourMin(chs)} 分鐘。出發前從頭看；到了現場，點你在的那一區。</p>
        <div class="tp-toc-go">${lastSlide[city] && lastSlide[city].join() !== `${chs[0].id},1` ? `<a class="tp-btn-primary" href="${at(...lastSlide[city])}">${icon("play")}繼續看：${esc(chs.find((c) => c.id === lastSlide[city][0])?.title || "")} 第 ${lastSlide[city][1]} 張</a><a class="tp-btn-sm" href="${at(chs[0].id, 1)}">從頭開始</a>` : `<a class="tp-btn-primary" href="${at(chs[0].id, 1)}">${icon("play")}從頭開始</a>`}</div></div>
      ${groups}
    </div>`;
  }
  const ci = chs.findIndex((c) => c.id === r.ch), ch = chs[ci], s = ch.slides[r.n - 1];
  const prev = r.n > 1 ? [ch.id, r.n - 1] : ci > 0 ? [chs[ci - 1].id, chs[ci - 1].slides.length] : null;
  const next = r.n < ch.slides.length ? [ch.id, r.n + 1] : ci < chs.length - 1 ? [chs[ci + 1].id, 1] : null;
  const overall = chs.slice(0, ci).reduce((a, c) => a + c.slides.length, 0) + r.n, total = slideCount(chs);
  lastSlide[city] = [ch.id, r.n];
  // 同一張照片在這份導覽前面已經用過就不再放（同一個地點常被好幾張提到）
  const photoOf = (x) => (x.photo ? P[x.photo]?.photo || x.photo : null);
  const before = chs.flatMap((c, k) => c.slides.filter((x, j) => k < ci || (k === ci && j < r.n - 1))).map(photoOf);
  const ph = photoOf(s) && !before.includes(photoOf(s)) ? photoOf(s) : null;
  const table = s.table ? `<div class="tp-slide-table"><table><thead><tr>${s.table.head.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${s.table.rows.map((row) => `<tr>${row.map((c, k) => (k ? `<td>${markText(city, c)}</td>` : `<th scope="row">${markText(city, c)}</th>`)).join("")}</tr>`).join("")}</tbody></table></div>` : "";
  const bar = chs.map((c, k) => `<a class="tp-tour-seg" href="${at(c.id, 1)}" aria-label="第 ${k + 1} 章：${esc(c.title)}" title="${esc(c.title)}"><i style="width:${k < ci ? 100 : k === ci ? Math.round((r.n / ch.slides.length) * 100) : 0}%"></i></a>`).join("");
  const end = !next ? `<div class="tp-tour-end"><p>${esc(name.zh)}的導覽看完了。</p><a class="tp-btn-primary" href="#/city/${city}/mark">${icon("layers")}一個一個標${esc(name.zh)}的地點</a></div>` : "";
  return `<div class="tp-screen tp-tour is-slide" ${style}>
    <header class="tp-tour-head">${back}<a class="tp-btn-sm" href="#/city/${city}/tour">${icon("list")}目錄</a></header>
    <nav class="tp-tour-bar" aria-label="章">${bar}</nav>
    <article class="tp-slide" data-feedback-label="導覽：${esc(ch.title)} 第 ${r.n} 張">
      <p class="tp-slide-k"><span>${GROUPS[ch.group]?.[0] === ch.title ? esc(ch.title) : `${GROUPS[ch.group]?.[0] || ""}・${esc(ch.title)}`}</span><span class="tp-num">${r.n} / ${ch.slides.length}</span></p>
      <h1 class="tp-slide-title">${esc(s.title)}</h1>
      ${ph ? `<figure class="tp-slide-photo tp-photo">${photo(ph, "sight", { sizes: "520px", eager: true, alt: s.title })}</figure>` : ""}
      ${s.text ? `<p class="tp-slide-text">${markText(city, s.text)}</p>` : ""}
      ${table}
      ${end}
    </article>
    <nav class="tp-slide-nav">
      ${prev ? `<a class="tp-slide-btn" href="${at(...prev)}" data-key="prev">${icon("chevron-left")}上一張</a>` : `<span class="tp-slide-btn is-off">${icon("chevron-left")}上一張</span>`}
      <span class="tp-slide-count tp-num">${overall} / ${total}</span>
      ${next ? `<a class="tp-slide-btn is-next" href="${at(...next)}" data-key="next">${next[0] !== ch.id ? "下一章" : "下一張"}${icon("chevron-right")}</a>` : `<a class="tp-slide-btn is-next" href="#/city/${city}">回${esc(name.zh)}${icon("check")}</a>`}
    </nav>
  </div>`;
}

// ---------- 標記頁（model.md：一次一個 Place，標 Interest） ----------
const deckOf = (city) => { const hl = guideOf(city).highlights; return [...hl, ...T.places.filter((p) => p.city === city && !hl.includes(p) && !isTrap(p)).sort(byRating)]; };
const firstUnmarked = (city, after) => { const d = deckOf(city), i = after ? d.findIndex((p) => p.id === after) : -1; return [...d.slice(i + 1), ...d.slice(0, i + 1)].find((p) => !interestOf(p.id))?.id || null; };
function markCounts(city) {
  const n = { want: 0, like: 0, maybe: 0, skip: 0, left: 0 };
  for (const p of deckOf(city)) n[interestOf(p.id) || "left"]++;
  return n;
}
function markScreen(r) {
  const { city } = r, g = guideOf(city), name = cityName(city), deck = deckOf(city), n = markCounts(city);
  const style = `style="--city:${cityStops(city)[0]?.color || "#444"}"`;
  const pos = deck.findIndex((x) => x.id === r.place);
  const head = `<header class="tp-tour-head"><a class="tp-read-back" href="#/city/${city}">${icon("chevron-left")}${esc(name.zh)}</a><span class="tp-deck-count tp-num">${pos >= 0 ? `第 ${pos + 1} 個，共 ${deck.length} 個・` : ""}${n.left ? `還沒標 ${n.left}` : "都標了"}</span></header>`;
  const bar = `<nav class="tp-deck-bar" aria-label="地點">${deck.map((x) => `<a href="#/city/${city}/mark/${x.id}" class="${interestOf(x.id) ? `is-${interestOf(x.id)}` : ""}${x.id === r.place ? " is-on" : ""}" aria-label="${esc(zhName(x))}${interestOf(x.id) ? `：${MARK_NAME[interestOf(x.id)]}` : ""}"></a>`).join("")}</nav>`;
  if (r.place === "done") {
    const list = (v) => deck.filter((p) => interestOf(p.id) === v).map((p) => `<a href="#/city/${city}/mark/${p.id}">${esc(zhName(p))}</a>`).join("") || "<span>沒有</span>";
    const nextCity = [...new Set(E.stops.map((s) => s.city).concat(E.dayTrips || []))].find((c) => c !== city && T.cityGuides?.[c]?.highlights?.length && firstUnmarked(c));
    return `<div class="tp-screen tp-deck" ${style}>${head}${bar}
      <div class="tp-deck-done"><h1>${n.left ? `${esc(name.zh)}標了 ${deck.length - n.left} 個，還有 ${n.left} 個沒標` : `${esc(name.zh)}的 ${deck.length} 個地點都標好了`}</h1>
        ${MARKS.map(([v, ic, label]) => `<div class="tp-deck-sum is-${v}"><p>${icon(ic)}${label} ${n[v]}</p><div data-check-ignore="frame:wrap 標了的地點是一串會換行的標籤，標得越多排數越多">${list(v)}</div></div>`).join("")}
        <p class="tp-deck-hint">每座城市都標完後跟我說一聲，我照你們標的重排每天。</p>
        <div class="tp-deck-go">${n.left ? `<a class="tp-btn-primary" href="#/city/${city}/mark/${firstUnmarked(city)}">繼續標還沒標的${icon("chevron-right")}</a>` : nextCity ? `<a class="tp-btn-primary" href="#/city/${nextCity}/mark">標下一座：${esc(cityName(nextCity).zh)}${icon("chevron-right")}</a>` : ""}<a class="tp-btn-sm" href="#/city/${city}">回${esc(name.zh)}</a></div>
      </div></div>`;
  }
  const i = deck.findIndex((x) => x.id === r.place), p = deck[i];
  const prev = deck[i - 1], next = deck[i + 1];
  const hi = g.highlights.indexOf(p), on = daysWith(p.id), de = deName(p), gm = p.googleMaps || {};
  const meta = [
    p.howLong ? `<span>${icon("clock")}<span>${esc(p.howLong)}</span></span>` : "",
    p.bestTime ? `<span>${icon("sun")}<span>${esc(p.bestTime)}</span></span>` : "",
    gm.rating ? `<span>${icon("star")}${Number(gm.rating).toFixed(1)}<small>・${esc(gm.reviewCount)} 則</small></span>` : "",
  ].join("");
  return `<div class="tp-screen tp-deck" ${style}>${head}${bar}
    <article class="tp-deck-card" data-place="${p.id}" data-feedback-label="標記：${esc(zhName(p))}">
      ${gallery(p)}
      <p class="tp-deck-k"><span class="tp-cat" data-cat="${p.category}">${hi >= 0 ? `重要景點 ${hi + 1}・` : ""}${esc(E.categories[p.category] || "")}</span>${on.length ? `<span class="tp-deck-on">排在 ${on.map((x) => md(x.date)).join("、")}</span>` : ""}</p>
      <h1 class="tp-deck-name">${esc(zhName(p))}${de ? `<small>${esc(de)}</small>` : ""}</h1>
      <p class="tp-deck-why">${nb(p.whyGo || p.intro || p.oneLiner)}</p>
      ${meta ? `<p class="tp-hl-meta">${meta}</p>` : ""}
      <a class="tp-linkbtn tp-deck-more" href="${cardHash(r, p.id)}">看完整的介紹${p.deep ? "和深入" : ""}</a>
      <label class="tp-deck-note"><span>想跟我說的（可以不寫）</span><textarea rows="1" data-note="${p.id}" placeholder="例如：Doris 一定想去、只想拍照不進去">${esc(state.notes?.[p.id] || "")}</textarea></label>
      <p class="tp-deck-keys">鍵盤：${MARKS.map(([, , l], k) => `${k + 1} ${l}`).join("、")}，← → 換一個</p>
    </article>
    <nav class="tp-slide-nav tp-deck-nav">
      ${prev ? `<a class="tp-deck-step" href="#/city/${city}/mark/${prev.id}" data-key="prev" aria-label="上一個：${esc(zhName(prev))}" title="上一個">${icon("chevron-left")}</a>` : `<span class="tp-deck-step is-off">${icon("chevron-left")}</span>`}
      ${markButtons(p, { big: true })}
      <a class="tp-deck-step" href="#/city/${city}/mark/${next ? next.id : "done"}" data-key="next" aria-label="${next ? (interestOf(p.id) ? "下一個" : "先跳過") : "看結果"}" title="${next ? (interestOf(p.id) ? "下一個" : "先跳過") : "看結果"}">${icon("chevron-right")}</a>
    </nav>
  </div>`;
}
function cityScreen({ city }) {
  const g = guideOf(city);
  const name = cityName(city);
  const stops = cityStops(city);
  const dates = daysIn(city);
  const base = stops[0] || stopForDate(dates[0]);
  const hotels = [...new Set(stops.map((s) => hotelOf(s.hotelId)?.shortName).filter(Boolean))];
  const sub = stops.length ? `${stops.map((s) => `${s.dates}・${s.nights} 晚`).join("，")}` : dates.length ? `從${cityName(base?.city).zh}一日遊・${dates.map(md).join("、")}` : "還沒排進哪一天";
  const marked = g.highlights.filter((p) => interestOf(p.id)).length;
  const others = T.places.filter((p) => p.city === city && !g.highlights.includes(p) && !isTrap(p)).sort(byRating);
  const cats = [...new Set(others.map((p) => p.category))];
  const tiles = others.map((p) => {
    const v = interestOf(p.id);
    return `<div class="tp-tile${v ? ` is-${v}` : ""}" data-place="${p.id}" data-cat="${p.category}" data-feedback-label="地點：${esc(zhName(p))}">
      <a class="tp-photo" href="${cardHash({ kind: "city", city }, p.id)}">${photo(p.photo, p.category, { sizes: "200px", alt: zhName(p) })}</a>
      <div class="tp-tile-text"><span class="tp-cat" data-cat="${p.category}">${esc(E.categories[p.category] || "")}</span><a class="tp-tile-name" href="${cardHash({ kind: "city", city }, p.id)}">${esc(zhName(p))}</a>${markButtons(p, { small: true, icons: true })}</div></div>`;
  }).join("");
  const filters = others.length ? `<button class="tp-chip" type="button" data-filter="" aria-pressed="true">全部 ${others.length}</button>` + cats.map((c) => `<button class="tp-chip" type="button" data-filter="${c}" aria-pressed="false">${esc(E.categories[c])} ${others.filter((p) => p.category === c).length}</button>`).join("") : "";
  const dayLinks = dates.map((d) => {
    const x = dayInfo(d);
    const away = x.where !== city ? `一日遊去${cityName(x.where).zh}` : x.dayTrip ? `從${cityName(x.stop.city).zh}來一日遊` : "";
    const move = ridesOn(d).find((rd) => rd.booked);
    const what = away || (move ? `${esc(move.title || "")}・${x.anchors.length ? `主角：${x.anchors.map((a) => esc(zhName(a))).join("、")}` : ""}` : x.anchors.length ? `主角：${x.anchors.map((a) => esc(zhName(a))).join("、")}` : esc((E.days[d] || {}).title || x.day.headline));
    return `<a class="tp-cityday" href="#/day/${d}"><b>${md(d)} 週${esc(x.day.weekday)}</b><span>${what}</span>${icon("chevron-right")}</a>`;
  }).join("");

  return `<div class="tp-screen" style="--city:${base?.color || "#444"}">
    <header class="tp-guide-hero">
      <span class="tp-photo">${photo(g.hero, "sight", { eager: true, alt: name.zh })}</span>
      <div class="tp-guide-hero-text"><h1>${esc(name.zh)}<small>${esc(name.de)}</small></h1><p><span class="tp-guide-sub">${esc(sub)}</span>${hotels.length ? `<span class="tp-guide-hotel">${icon("bed-double")}${hotels.map(esc).join("、")}</span>` : ""}</p></div>
    </header>
    ${g.tour ? tourEntry(city, g) : ""}
    <section class="tp-section">
      <p class="tp-guide-intro">${esc(g.intro)}</p>
      ${g.special.length ? `<ul class="tp-guide-special">${g.special.map((x) => `<li>${icon("sparkles")}<span>${esc(x)}</span></li>`).join("")}</ul>` : ""}
    </section>
    <section class="tp-section">
      <div class="tp-section-head"><h2 class="tp-h2">重要景點</h2><span class="tp-h2-note">標了 ${marked} / ${g.highlights.length}</span><a class="tp-btn-sm" href="#/city/${city}/mark/${g.highlights.find((p) => !interestOf(p.id))?.id || g.highlights[0]?.id}">${icon("layers")}一個一個標</a></div>
      <p class="tp-guide-ask">${g.provisional ? "完整的介紹還在寫，先放評價最高的。" : ""}號碼是推薦的順序，和地圖上的一樣。每個地方標想不想去，我照著重排行程。</p>
      <div class="tp-hls">${g.highlights.map((p, i) => hlCard(p, i)).join("")}</div>
    </section>
    ${g.around ? aroundSection(g.around) : ""}
    ${dayLinks ? `<section class="tp-section"><div class="tp-section-head"><h2 class="tp-h2">在這裡的日子</h2></div><div class="tp-citydays">${dayLinks}</div></section>` : ""}
    ${others.length ? `<section class="tp-section">
      <div class="tp-section-head"><h2 class="tp-h2">其他地方</h2><span class="tp-h2-note">吃的、咖啡、小景點</span><a class="tp-btn-sm" href="#/city/${city}/mark/${others.find((p) => !interestOf(p.id))?.id || others[0].id}">${icon("layers")}一個一個標</a></div>
      <div class="tp-filters" data-check-ignore="frame:dup-label 篩選的類別和卡片上的類別是同一套標籤">${filters}</div>
      <div class="tp-tiles" data-check-ignore="frame:dup-label 卡片上的類別標籤每張都有">${tiles}</div>
    </section>` : ""}
    <p class="tp-credit">${credit(g.hero)}</p>
  </div>`;
}

// ---------- Screen：一天 ----------
function decisionCard(dec, { inDay = false } = {}) {
  const copy = E.decisions?.[dec.id] || {};
  const picked = chosenOf(dec);
  const cur = picked || dec.defaultOptionId;
  const max = Math.max(...dec.options.map((o) => o.transitMin || 0)) || 1;
  // 取捨（trade）和交通與票（go）是選填的兩列：這個 Decision 有任何一個選項寫了，每個選項都佔這一列，並排時才對齊
  const extra = ["trade", "go"].filter((k) => dec.options.some((o) => copy.options?.[o.id]?.[k]));
  const EXTRA_ICON = { trade: "scale", go: "ticket" };
  const opts = dec.options.map((o) => {
    const c = copy.options?.[o.id] || {};
    const extraRows = extra.map((k) => `<span class="tp-opt-extra">${c[k] ? `${icon(EXTRA_ICON[k])}<span>${nb(c[k])}</span>` : ""}</span>`).join("");
    const metrics = `<span class="tp-opt-metrics">
      <span class="tp-metric">單程車程<span class="tp-metric-bar"><i style="width:${Math.round((o.transitMin || 0) / max * 100)}%"></i></span><b>${o.transitMin} 分</b></span>
      <span class="tp-metric">轉車<span class="tp-metric-bar"><i style="width:${(o.transfers || 0) * 50}%"></i></span><b>${o.transfers || 0} 次</b></span>
      </span>${c.doris || o.dorisFit ? `<span class="tp-opt-doris">${icon("heart")}<span>${esc(c.doris || o.dorisFit)}</span></span>` : ""}`;
    const tag = inDay ? "button" : "a";
    const attrs = inDay ? `type="button" data-opt="${o.id}" aria-pressed="${o.id === picked}"` : `href="#/day/${dec.date}"`;
    return `<${tag} class="tp-opt" ${attrs}>
      <span class="tp-photo">${photo(o.photo, "sight", { sizes: "240px" })}${picked === o.id ? '<span class="tp-rec is-picked">選了這個</span>' : o.recommended ? '<span class="tp-rec">推薦</span>' : ""}</span>
      <span class="tp-opt-name">${esc(c.name || o.shortTitle)}</span>
      <span class="tp-opt-line">${nb(c.line || o.vibeShort)}</span>${extraRows}${metrics}</${tag}>`;
  }).join("");
  const hint = `<p class="tp-decide-hint">${inDay ? (picked ? "已經選好了；按另一個可以換" : "按一個，下面的安排和地圖就換成那一個；按了就算選好") : picked ? "已經選好了" : "按一個進那一天看路線、選一個"}</p>`;
  return `<div class="tp-decide-card" data-check-ignore="frame:dup-label 選項的名字就是地方的名字，選好之後這天在哪也是它" data-feedback-label="決定：${esc(copy.question || dec.title || dec.id)}"><p class="tp-decide-q">${esc(copy.question || dec.title)}</p>${hint}<div class="tp-decide-opts" style="--n:${dec.options.length};--rows:${5 + extra.length}">${opts}</div></div>`;
}
function flightCard(f) {
  return `<div class="tp-flight">${icon("plane")}<div><b>${esc(f.code)}</b><span>${esc(f.label)}</span></div></div>`;
}

// 附近也可以去的小卡最下面一行：決定要不要加進這天用得到的事實（評分、一個人花多少或要待多久、這天開到幾點、要不要訂位）
function placeFacts(p, date) {
  const h = hoursList(p, date), close = h?.length ? h[h.length - 1][1] : null;
  return [
    p.googleMaps?.rating ? `${icon("star")}${Number(p.googleMaps.rating).toFixed(1)}` : "",
    p.priceText && p.priceText.length <= 14 ? esc(p.priceText) : p.howLong ? `待 ${esc(p.howLong)}` : "", // 景點的票價常是一長串（皇宮 €10 / 特展 €8.5…），小卡放不下，完整的在地點卡
    close != null ? `開到 ${String(Math.floor(close / 60) % 24).padStart(2, "0")}:${String(close % 60).padStart(2, "0")}` : "",
    p.needsBooking ? "要訂位" : "",
  ].filter(Boolean);
}
function tileFacts(p, date) {
  const facts = placeFacts(p, date);
  return facts.length ? `<span class="tp-tile-facts">${facts.map((x) => `<span class="tp-nb">${x}</span>`).join("")}</span>` : "";
}
function dayScreen(r) {
  const { date } = r;
  const { day, stop, e, opt, route, where, dayTrip, anchors, why } = dayInfo(date);
  const hotel = hotelOf(stop.hotelId);
  const idx = T.days.findIndex((d) => d.date === date);
  const prev = T.days[idx - 1]?.date, next = T.days[idx + 1]?.date;
  const trainText = e.train || (opt ? `搭火車 ${opt.transitMin} 分鐘${opt.transfers ? `，轉 ${opt.transfers} 次車` : "，直達"}` : "");
  const dec = decisionOf(date);

  const sched = scheduleOf(date);
  askWalks(sched);
  const reordering = reorderOn === date;
  const edited = !!editedOf(date);
  // 一天從車或飛機開始（到之前沒有地點）：日照條標出幾點到
  const firstRide = sched.find((x) => x.kind === "station" && x.role === "arrive");
  const arrival = firstRide && firstRide.ride.booked && !sched.slice(0, sched.indexOf(firstRide)).some((x) => x.kind === "place") ? { at: firstRide.at, label: firstRide.ride.kind === "flight" ? "落地" : "到站" } : null;

  // 附近也可以去：同一座城市、不在路線上的，照離最近的一站多遠排；沒興趣的不放
  const rainy = new Set((day.rainPivot?.route || []).filter((id) => P[id] && !route.includes(P[id])));
  const local = route.filter((p) => p.city === where);
  const openOn = (p) => { const h = hoursList(p, date); return !(h && !h.length) && p.dateRules?.[date]?.status !== "closed"; };
  const pocket = T.places.filter((p) => p.city === where && !route.includes(p) && !isTrap(p) && interestOf(p.id) !== "skip" && openOn(p)).map((p) => {
    let best = null;
    local.forEach((s) => { const m = walkGuess(s, p); if (!best || m < best.m) best = { m, n: route.indexOf(s) + 1 }; });
    return { p, best };
  }).filter((x) => !x.best || x.best.m <= 25).sort((a, b) => (a.best?.m ?? 99) - (b.best?.m ?? 99));
  const cats = [...new Set(pocket.map((x) => x.p.category))];
  const tiles = pocket.map(({ p, best }) => `<div class="tp-tile${rainy.has(p.id) ? " is-rainy" : ""}${interestOf(p.id) ? ` is-${interestOf(p.id)}` : ""}" data-place="${p.id}" data-cat="${p.category}" data-rain="${rainy.has(p.id) ? 1 : 0}" data-feedback-label="地點：${esc(zhName(p))}">
      <a class="tp-photo" href="${cardHash(r, p.id)}">${photo(p.photo, p.category, { sizes: "200px", alt: zhName(p) })}</a>
      <button type="button" class="tp-tile-add" data-route-add="${p.id}" aria-label="把「${esc(zhName(p))}」加進這天">${icon("plus")}</button>
      <div class="tp-tile-text"><span class="tp-cat" data-cat="${p.category}">${esc(E.categories[p.category] || "")}${rainy.has(p.id) ? "・下雨也能去" : ""}</span><a class="tp-tile-name" href="${cardHash(r, p.id)}">${esc(zhName(p))}</a>${p.intro ? `<span class="tp-tile-intro">${esc(p.intro)}</span>` : ""}${tileFacts(p, date)}</div></div>`).join("");
  const filters = `<button class="tp-chip" type="button" data-filter="" aria-pressed="true">全部 ${pocket.length}</button>` +
    (pocket.some((x) => rainy.has(x.p.id)) ? `<button class="tp-chip" type="button" data-filter="rain" aria-pressed="false">${icon("umbrella")}下雨也能去</button>` : "") +
    cats.map((c) => `<button class="tp-chip" type="button" data-filter="${c}" aria-pressed="false">${esc(E.categories[c])}</button>`).join("");
  const onSite = reminders(date);
  // Reminder 可以帶幾個選擇（items）：一列一個，有 Place 的名字點了開地點卡，標籤寫在名字旁
  const remItem = (x) => `<li data-feedback-label="選擇：${esc(x.name)}"><p class="tp-remember-name">${x.place && P[x.place] ? `<a href="${cardHash(r, x.place)}">${esc(x.name)}</a>` : `<span>${esc(x.name)}</span>`}${x.tag ? `<small>${esc(x.tag)}</small>` : ""}</p><p>${nb(x.line)}</p></li>`;
  const remember = onSite.length ? `<div class="tp-remember">${icon("circle-alert")}<div><p class="tp-remember-k">當天在現場記得</p>${onSite.map((t) => `<p><b>${esc(t.title)}</b>${nb(t.line)}</p>${t.items?.length ? `<ul class="tp-remember-list">${t.items.map(remItem).join("")}</ul>` : ""}`).join("")}</div></div>` : "";
  const whereName = cityName(where);
  const dayTitle = dec && chosenOf(dec) ? `${E.decisions?.[dec.id]?.options?.[opt.id]?.name || opt.shortTitle}${dayTrip ? "一日遊" : ""}` : e.title || day.headline;

  return `<div class="tp-screen" style="--city:${stop.color}">
    <header class="tp-dayhead">
      <div class="tp-dayhead-top">
        <a class="tp-daynav" href="${prev ? `#/day/${prev}` : "#/"}" aria-label="${prev ? `前一天 ${md(prev)}` : "整趟"}">${icon("chevron-left")}</a>
        <div class="tp-dayhead-title"><p class="tp-dayhead-date">${md(date)} ${date === today ? "今天" : `週${esc(day.weekday)}`}・<a href="#/city/${where}">${esc(whereName.zh)}</a>${dayTrip && !/一日遊/.test(dayTitle) ? `<span class="tp-pill">一日遊</span>` : ""}</p><h1>${esc(dayTitle)}</h1></div>
        <a class="tp-daynav" href="${next ? `#/day/${next}` : "#/"}" aria-label="${next ? `後一天 ${md(next)}` : "整趟"}">${icon("chevron-right")}</a>
      </div>
      ${guideOf(where)?.tour && !reordering ? tourEntry(where, guideOf(where), date) : ""}
      <div class="tp-dayhead-meta">
        <span>${icon(WEATHER_ICON[day.weatherIcon] || "cloud")}${esc(day.weatherDesc)}，${day.tempMin} 到 ${day.tempMax}°C</span>
        ${day.rainProb >= 30 ? `<span>${icon("umbrella")}下雨機率 ${day.rainProb}%</span>` : ""}
        ${dayTrip && trainText ? `<span>${icon("train-front")}${esc(trainText)}</span>` : ""}
      </div>
      ${lightBar(day, route, date, arrival, sched)}
    </header>
    ${dec ? `<section class="tp-section">${decisionCard(dec, { inDay: true })}</section>` : ""}
    ${anchors.length ? `<section class="tp-section">
      <div class="tp-anchors n${Math.min(anchors.length, 3)}" data-check-ignore="frame:dup-label,shift:stable 主角在下面的行程表裡也要排在它的順序上；主角被拿掉時卡片多一行「不在你們排的行程表裡」">${anchors.map((a, i) => `<a class="tp-anchor${i ? " is-more" : ""}" href="${cardHash(r, a.id)}" data-place="${a.id}" data-feedback-label="主角：${esc(zhName(a))}">
        <span class="tp-photo">${photo(a.photo, a.category, { sizes: i ? "260px" : "520px", alt: zhName(a) })}</span>
        <span class="tp-anchor-text">${i ? "" : `<span class="tp-anchor-k">這天的主角${anchors.length > 1 ? `・${anchors.length} 個` : ""}</span>`}<b>${esc(zhName(a))}</b><span>${nb(a.whyGo || a.intro || a.oneLiner)}</span>${routeFor(r.date).includes(a.id) ? "" : `<span class="tp-anchor-off">不在你們排的行程表裡</span>`}</span>
      </a>`).join("")}</div>
      ${why ? `<p class="tp-why"><b>為什麼這樣排</b>${edited ? `<span class="tp-why-edited">這是建議的順序的理由；你們改過順序了。</span>` : ""}${nb(why)}</p>` : ""}
    </section>` : ""}
    <section class="tp-section">
      <div class="tp-section-head is-sched"><h2 class="tp-h2">這天的行程表</h2><span class="tp-h2-note">${edited ? `你們改過順序・<button type="button" class="tp-linkbtn" data-reset-route>回到建議的</button>` : "時間是我排的，取到半點；訂好的照實寫"}</span>${reordering ? `<button type="button" class="tp-btn-sm is-on" data-reorder-done>${icon("check")}完成</button>` : `<button type="button" class="tp-btn-sm" data-reorder data-check-ignore="shift:stable 拿掉主角之後，上面的主角卡多一行、「為什麼這樣排」多一句，這顆按鈕跟著往下是對的">${icon("arrow-up-down")}調整順序</button>`}</div>
      ${reordering ? reorderHtml(r, sched, pocket) : `${remember}${scheduleHtml(sched, r, anchors)}`}
    </section>
    ${tiles && !reordering ? `<section class="tp-section">
      <div class="tp-section-head"><h2 class="tp-h2">附近也可以去</h2><span class="tp-h2-note">累了、下雨、想換的時候；按 ${icon("plus")} 加進這天</span></div>
      <div class="tp-filters" data-check-ignore="frame:dup-label 篩選的類別和卡片上的類別是同一套標籤">${filters}</div>
      <div class="tp-tiles${moreOn === date ? "" : " is-short"}" data-check-ignore="frame:dup-label 卡片上的類別標籤每張都有">${tiles}</div>
      ${pocket.length > 6 && moreOn !== date ? `<button type="button" class="tp-more" data-more>看全部 ${pocket.length} 個${icon("chevron-right")}</button>` : ""}
    </section>` : ""}
  </div>`;
}

// 整趟頁兩站之間的一段 Ride：日期和同一句話，下面是車程多久、換車、車次、訂好了沒
function rideLeg(rd, cls = "") {
  const w = rideWords(rd, rd.date);
  return `<div class="tp-leg ${cls}" data-check-ignore="block-gap 連到上下兩站的虛線，本來就要接上"><span class="tp-leg-line"></span><p class="tp-leg-text">${icon(w.icon)}<span><b>${md(rd.date)} ${w.kind}・${nb(w.main)}</b><small>${nb(w.meta.join("・"))}</small></span></p></div>`;
}
// ---------- 行程表（model.md：一列一站；推算的時間取到半點，固定的照實寫並標出來） ----------
const r30 = (m) => Math.round(m / 30) * 30;
const half = (m) => hm(r30(m));
const HOME_TZ = "Europe/Berlin"; // 這趟每座城市的時區（行程表、時間條的軸）
const TZ_NAME = { "Europe/London": "倫敦" };
// 一段 Ride 的同一句話（model：整趟頁、時間條、行程表都用它）。rows 給了就用行程表算的時間（沒訂的車是推算的，寫「約」）
function rideWords(rd, date, rows) {
  const segs = rd.segments, a = spot(segs[0].from), b = spot(segs.at(-1).to), plane = rd.kind === "flight";
  const dep = rows?.find((x) => x.kind === "station" && x.ride === rd && x.role === "depart");
  const arr = rows?.find((x) => x.kind === "station" && x.ride === rd && x.role === "arrive");
  const t = (row, raw) => (row ? (row.exact ? hm(row.at) : `約 ${half(row.at)}`) : raw || "");
  const zone = (st) => { const z = tzOf(st); return z !== HOME_TZ ? `（${TZ_NAME[z] || z}時間）` : ""; };
  const d0 = dep ? dep.at : toMin(segs[0].depart), a0 = arr ? arr.at : toMin(segs.at(-1).arrive);
  let min = a0 - d0 - (offsetOf(tzOf(b), date) - offsetOf(tzOf(a), date));
  if (min < 0) min += 1440;
  const changes = segs.slice(1).map((s) => stName(spot(s.from)).replace(/中央車站|車站$/, ""));
  return {
    plane, kind: plane ? "飛機" : "火車", icon: plane ? "plane" : "train-front",
    main: `${t(dep, segs[0].depart)}${zone(a)} ${stName(a)} → ${t(arr, segs.at(-1).arrive)}${zone(b)} ${stName(b)}`,
    meta: [`${plane ? "飛" : "車上"} ${durText(min)}`, changes.length ? `在${changes.join("、")}換車` : plane ? "" : "直達", segs.map((s) => s.code).filter(Boolean).join("、"), rd.booked ? "訂好的" : rd.every || "沒訂，照班次搭"].filter(Boolean),
    // 這段在那天時間軸上的位置（換成這趟城市的時間）
    span: [d0 + (offsetOf(HOME_TZ, date) - offsetOf(tzOf(a), date)), a0 + (offsetOf(HOME_TZ, date) - offsetOf(tzOf(b), date))],
  };
}
const durText = (m) => { const h = Math.floor(m / 60), mm = m % 60; return h ? `${h} 小時${mm ? ` ${mm} 分` : ""}` : `${mm} 分`; };
const isAirport = (st) => /機場|Airport|Flughafen|LGW|STN|NUE/i.test(`${st?.name} ${st?.zh} ${st?.id}`) && !/Hbf|車站/.test(st?.zh || "");
const stName = (st) => st?.zh || st?.name || "";
// 一站的時間：訂位的照實寫、標「訂位」；其他是推算的，取到半點，寫待到幾點
function fixedAt(x) { const p = x.p; return p?.needsBooking && p.minArrivalTime && Math.abs(x.at - toMin(p.minArrivalTime)) < 5; }
function placeTime(x) {
  if (fixedAt(x)) return `${hm(x.at)}<small class="is-fixed">訂位</small>`;
  const a = r30(x.at), b = Math.max(r30(x.until), a + 30);
  return `${hm(a)}<small>待到 ${hm(b)}</small>`;
}
function scheduleHtml(rows, r, anchors) {
  const li = rows.map((x) => {
    if (x.kind === "leg") {
      const [ic, name] = MODE[x.mode] || MODE.transit;
      const text = x.mode === "walk" ? (x.min < 2 ? "就在旁邊" : `走 ${x.min} 分鐘${x.approx ? "左右" : ""}`) : x.text || name;
      const min = x.mode !== "walk" && !/\d+\s*分/.test(x.text || "") ? `<span class="tp-s-min">${x.approx ? "約 " : ""}${x.min} 分${x.wait ? `（含等車 ${x.wait} 分）` : ""}</span>` : "";
      return `<li class="tp-s-leg" data-mode="${x.mode}"><span class="tp-s-legtext">${icon(ic)}<span>${nb(text)}${min ? ` ${min}` : ""}</span></span></li>`;
    }
    if (x.kind === "ride") {
      const plane = x.ride.kind === "flight";
      return `<li class="tp-s-leg is-ride" data-mode="${plane ? "flight" : "train"}"><button type="button" class="tp-s-legtext" data-ride="${x.ride.id}" aria-label="在地圖上看這段車程">${icon(plane ? "plane" : "train-front")}<span>${nb(rideWords(x.ride, r.date, rows).meta.slice(0, 1).concat(x.ride.segments.length > 1 ? [] : x.ride.segments.map((s) => s.code).filter(Boolean)).join("・"))}</span></button></li>`;
    }
    if (x.kind === "out") {
      const home = x.spot?.kind === "home";
      const w = x.ride?.wayTo;
      return `<li class="tp-s is-out${x.by ? " is-hard" : ""}" data-spot="${esc(x.spot?.id || "")}">
        <time>${x.by ? `${hm(x.at)}<small class="is-fixed">最晚</small>` : `${half(x.at)}<small>出門</small>`}</time>
        <span class="tp-s-dot">${icon(home ? "house" : "door-open")}</span>
        <div class="tp-s-body"><b>${x.by ? `最晚 ${hm(x.at)} 從${home ? "家" : "飯店"}出門` : `從${home ? "家" : x.spot?.kind === "hotel" ? "飯店" : stName(x.spot)}出門`}</b>
          <span>${esc(home ? "" : x.spot?.name || "")}</span>
          ${x.backAt != null ? `<span class="tp-s-note">${icon("bed-double")}<span>約 ${half(x.backAt)} 回到飯店拿行李</span></span>` : ""}
          ${x.by && w?.bufferMin ? `<span class="tp-s-note">${icon("clock")}<span>${nb(`留 ${w.bufferMin} 分：${w.bufferWhy || ""}`)}</span></span>` : ""}
          ${x.note ? `<span class="tp-s-note">${icon("luggage")}<span>${nb(x.note)}</span></span>` : ""}</div></li>`;
    }
    if (x.kind === "station") {
      const rd = x.ride, seg = x.seg, plane = rd.kind === "flight";
      const to = spot(seg.to);
      const time = x.exact ? hm(x.at) : half(x.at);
      const tag = rd.booked ? `<span class="tp-s-tag is-booked">${icon("ticket")}訂好的</span>` : `<span class="tp-s-tag">${esc(rd.every || "沒訂，照班次搭")}</span>`;
      const tz = x.tz === "Europe/London" ? "（倫敦時間）" : "";
      let b, sub = "", note = "";
      if (x.role === "depart") { b = stName(x.st); sub = `${esc(seg.code)} 往${esc(stName(to))}`; note = nb([rd.seat, rd.note].filter(Boolean).join("；")); }
      else if (x.role === "change") { b = `${stName(x.st)} 換車`; sub = `${hm(x.arrived)} 到，${esc(seg.code)} ${rd.booked ? hm(x.at) : ""} 往${esc(stName(to))}`; note = nb(seg.change || ""); }
      else {
        b = stName(x.st); sub = plane ? "落地" : "到站";
        // 到了另一座城市、後面還有地點，但地圖框的是這天主要的城市：給一個按鈕把地圖移過去
        const i = rows.indexOf(x), later = rows.slice(i + 1).filter((y) => y.kind === "place").map((y) => y.p);
        const where = dayInfo(r.date).where;
        if (later.length && later.every((p) => p.city !== where)) note = `<button type="button" class="tp-linkbtn" data-fit-places="${later.map((p) => p.id).join(",")}">在地圖上看${esc(cityName(later[0].city).zh)}這段</button>`;
      }
      return `<li class="tp-s is-station${rd.booked ? " is-hard" : ""}" data-ride-row="${rd.id}" data-spot="${esc(x.st?.id || "")}">
        <time>${time}${tz ? `<small>${tz}</small>` : x.exact ? (rd.booked ? `<small class="is-fixed">訂好的</small>` : "") : "<small>大約</small>"}</time>
        <span class="tp-s-dot is-station">${icon(isAirport(x.st) ? "plane" : "train-front")}</span>
        <div class="tp-s-body"><b>${esc(b)}</b><span>${sub}${x.role === "depart" && (!rd.booked || tz) ? tag : ""}</span>${note ? `<span class="tp-s-note"><span>${note}</span></span>` : ""}</div></li>`;
    }
    if (x.kind === "stay") {
      const home = x.spot?.kind === "home";
      return `<li class="tp-s is-stay" data-spot="${esc(x.spot?.id || "")}"><time>${half(x.at)}</time><span class="tp-s-dot">${icon(home ? "house" : "bed-double")}</span>
        <div class="tp-s-body"><b>${home ? "到家" : x.arrive ? "到飯店" : x.luggage ? "回飯店拿行李" : "回到飯店"}</b><span>${esc(home ? "" : x.spot?.name || "")}</span>${x.note ? `<span class="tp-s-note">${icon("luggage")}<span>${nb(x.note)}</span></span>` : ""}</div></li>`;
    }
    const p = x.p, isA = anchors.includes(p), v = interestOf(p.id);
    const flags = [...x.notes, ...(v === "skip" ? [{ type: "info", text: "你們標了沒興趣" }] : [])].map((n) => `<span class="tp-s-flag is-${n.type}">${icon(n.type === "warn" ? "circle-alert" : "clock")}<span>${nb(n.text)}</span></span>`).join("");
    return `<li class="tp-s is-place${isA ? " is-anchor" : ""}${v ? ` is-${v}` : ""}" data-place="${p.id}" data-feedback-label="地點：${esc(zhName(p))}">
      <time>${placeTime(x)}</time>
      <span class="tp-s-dot is-n" data-cat="${p.category}">${x.n}</span>
      <div class="tp-s-main">
        <a class="tp-s-card" href="${cardHash(r, p.id)}">
          <span class="tp-photo" data-cat="${p.category}">${photo(p.photo, p.category, { sizes: "120px", alt: zhName(p) })}</span>
          <span class="tp-s-text"><span class="tp-s-top"><span class="tp-cat" data-cat="${p.category}">${isA ? "主角・" : ""}${esc(E.categories[p.category] || "")}</span></span>
          <span class="tp-row-name">${esc(zhName(p))}</span><span class="tp-row-line">${nb(p.whyGo || p.intro || p.oneLiner)}</span></span>
        </a>
        ${flags ? `<div class="tp-s-flags" data-check-ignore="shift:stable 每一天每一站的提醒不一樣">${flags}</div>` : ""}
      </div>
      <button type="button" class="tp-s-grip" aria-label="拖動「${esc(zhName(p))}」換順序">${icon("grip-vertical")}</button>
    </li>`;
  });
  return `<ol class="tp-sched" data-check-ignore="frame:dup-label 行程表的地點和主角、地圖是同一批">${li.join("")}</ol>`;
}

// 調整順序：只列這天的地點（一個畫面放得下），下面接附近可以加的；拖、拿掉、加進來都當場重算
function reorderHtml(r, sched, pocket) {
  const at = {};
  for (const x of sched) if (x.kind === "place") at[x.p.id] = x;
  const ids = routeFor(r.date);
  const row = (p) => { const x = at[p.id]; return `<li class="tp-ro${interestOf(p.id) === "skip" ? " is-skip" : ""}" data-place="${p.id}" data-feedback-label="地點：${esc(zhName(p))}">
      <span class="tp-ro-n" data-cat="${p.category}">${x?.n ?? ""}</span>
      <span class="tp-photo" data-cat="${p.category}">${photo(p.photo, p.category, { sizes: "80px", alt: zhName(p) })}</span>
      <span class="tp-ro-text"><b>${esc(zhName(p))}</b><small>${x ? (fixedAt(x) ? `${hm(x.at)} 訂位・待 ${durText(x.until - x.at)}` : `約 ${half(x.at)} 到・待 ${durText(x.until - x.at)}`) : esc(E.categories[p.category] || "")}</small></span>
      <button type="button" class="tp-ro-btn" data-route-remove="${p.id}" aria-label="從這天拿掉「${esc(zhName(p))}」">${icon("x")}</button>
      <button type="button" class="tp-s-grip" aria-label="拖動「${esc(zhName(p))}」換順序">${icon("grip-vertical")}</button>
    </li>`; };
  const pool = pocket.slice(0, 12).map(({ p, best }) => `<li class="tp-ro is-pool" data-place="${p.id}" data-feedback-label="地點：${esc(zhName(p))}">
      <span class="tp-ro-n is-add"></span>
      <span class="tp-photo" data-cat="${p.category}">${photo(p.photo, p.category, { sizes: "80px", alt: zhName(p) })}</span>
      <span class="tp-ro-text"><b>${esc(zhName(p))}</b><small>${esc(E.categories[p.category] || "")}${placeFacts(p, r.date).slice(0, 2).map((x) => `・<span class="tp-nb">${x}</span>`).join("")}</small></span>
      <button type="button" class="tp-ro-btn is-add" data-route-add="${p.id}" aria-label="把「${esc(zhName(p))}」加進這天">${icon("plus")}</button>
      <button type="button" class="tp-s-grip" aria-label="拖「${esc(zhName(p))}」進這天">${icon("grip-vertical")}</button>
    </li>`).join("");
  return `<div class="tp-reorder">
    <ol class="tp-ro-list" data-check-ignore="frame:dup-label 地點的名字和地圖上的是同一批">${ids.map((id) => P[id]).filter(Boolean).map(row).join("")}</ol>
    ${pool ? `<p class="tp-ro-k">附近也可以去<span>按 ${icon("plus")} 加進這天，或拖到上面的位置</span></p><ul class="tp-ro-list is-pool" data-check-ignore="frame:dup-label 地點的名字和地圖上的是同一批">${pool}</ul>` : ""}
  </div>`;
}

// 一天的光：07:00 到 22:00 的軸，亮的是日出到日落；底下的線是市集開著的時間，最早關門的景點寫出來
function lightBar(day, route, date, arrival, sched = []) {
  const t0 = 7 * 60, t1 = 22 * 60, pct = (m) => ((Math.min(Math.max(m, t0), t1) - t0) / (t1 - t0)) * 100;
  const rise = toMin(day.sunrise), set = toMin(day.sunset);
  const segs = route.map((p) => {
    const m = /(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/.exec(hoursOn(p, date));
    return m ? { p, a: toMin(m[1]), b: toMin(m[2]) } : null;
  }).filter(Boolean);
  // 一天有好幾個市集時畫主角的那個（平安夜標題說兩點收，條上就要是兩點收的那個）
  const markets = segs.filter((s) => s.p.category === "market"), stars = dayInfo(date).anchors;
  const market = stars.map((a) => markets.find((s) => s.p === a)).find(Boolean) || markets[0];
  const early = segs.filter((s) => s.b <= 17 * 60 && s.p.category === "sight").sort((x, y) => x.b - y.b)[0];
  const land = arrival ? arrival.at : null;
  const axis = [8, 12, 16, 20].map((h) => `<span style="left:${pct(h * 60)}%">${h}:00</span>`).join("");
  // 這天的每段 Ride：條上畫出發到抵達的一段，條下面寫它是什麼（和整趟頁、行程表同一句話）
  const rides = [...new Set(sched.filter((x) => x.kind === "station").map((x) => x.ride))].map((rd) => rideWords(rd, date, sched));
  const rideMarks = rides.map((w) => `<span class="tp-light-trip" style="left:${pct(w.span[0])}%; width:${Math.max(pct(w.span[1]) - pct(w.span[0]), 1.5)}%">${icon(w.icon)}</span>`).join("");
  const rideNotes = rides.map((w) => `<span class="tp-light-item"><span class="tp-light-key is-ride"></span><b>${w.kind}</b> ${nb(w.main)}</span>`).join("");
  return `<div class="tp-light" aria-label="這天的日照：${esc(day.sunrise)} 天亮、${esc(day.sunset)} 天黑">
    <div class="tp-light-track" data-check-ignore="shift:stable 每天的日出日落、到站和開車時間本來就不一樣，有車的天多一個標籤">
      <span class="tp-light-day" style="left:${pct(rise)}%; width:${pct(set) - pct(rise)}%"></span>
      ${arrival ? "" : `<span class="tp-light-now" style="left:${pct(rise)}%">天亮 ${esc(day.sunrise)}</span>`}
      <span class="tp-light-night" style="left:calc(${pct(set)}% + 8px)">天黑 ${esc(day.sunset)}</span>
      ${market ? `<span class="tp-light-seg" style="left:${pct(market.a)}%; width:${pct(market.b) - pct(market.a)}%"></span>` : ""}
      ${land != null ? `<span class="tp-light-before" style="width:${pct(land)}%"></span>` : ""}
      ${rideMarks}
    </div>
    <div class="tp-light-axis">${axis}</div>
    <p class="tp-light-note">${rideNotes}${market ? `<span class="tp-light-item"><span class="tp-light-key"></span><b>${esc(zhName(market.p))}</b> ${esc(hoursOn(market.p, date))}</span>` : ""}${early ? `<span class="tp-light-item"><b>${esc(zhName(early.p))}</b> ${esc(closeOn(early.p, date))} 關，白天先去</span>` : ""}</p>
  </div>`;
}

function credit(file, c) {
  if (!file) return "";
  c ||= Object.values(T.cityHeroes || {}).flat().find((h) => h.file === file)?.photoCredit || T.places.find((p) => p.photo === file)?.photoCredit;
  // 只記來源網址，方便之後找回原圖
  return c?.sourceUrl ? `<a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">照片來源</a>` : "";
}

// ---------- 行首的全形括號 ----------
// 全形的「（『左邊有半個字的空白，換行後落在行首時，那一行看起來往裡縮（WebKit 不支援 text-spacing-trim）。
// 把開括號包成 .tp-ob，排好版後量哪些落在行首，往左拉回去；換寬度時重量一次
const OPEN = /[（「『《〈【〔]/;
function hangBrackets(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (OPEN.test(n.data) && !n.parentElement.closest(".tp-ob, .tp-quote-text, .tp-map") ? 1 : 2) });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const frag = document.createDocumentFragment();
    for (const part of n.data.split(/([（「『《〈【〔])/)) {
      if (!part) continue;
      if (part.length === 1 && OPEN.test(part)) frag.appendChild(Object.assign(document.createElement("span"), { className: "tp-ob", textContent: part }));
      else frag.appendChild(document.createTextNode(part));
    }
    // 在 flex 或 grid 裡直接放的字：包成一段再換，不然拆開的括號會變成自己一格
    if (/flex|grid/.test(getComputedStyle(n.parentElement).display)) {
      const wrap = document.createElement("span");
      wrap.appendChild(frag);
      n.replaceWith(wrap);
    } else n.replaceWith(frag);
  }
  const spans = [...root.querySelectorAll(".tp-ob")];
  for (const s of spans) s.classList.remove("is-start");
  const atStart = (s) => {
    let b = s.parentElement;
    while (b && getComputedStyle(b).display === "inline") b = b.parentElement;
    if (!b) return false;
    const cs = getComputedStyle(b), br = b.getBoundingClientRect(), r = s.getBoundingClientRect();
    if (cs.textAlign === "center" || !r.width) return false;
    return Math.abs(r.left - (br.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft))) < 1.5;
  };
  // 掛出去一個括號，那一行會多出半個字的位置，後面的字可能往上挪，讓下一行換成另一個括號開頭：一直對到沒有新的為止
  for (let pass = 0; pass < 4; pass++) {
    const more = spans.filter((s) => !s.classList.contains("is-start") && atStart(s));
    if (!more.length) break;
    for (const s of more) s.classList.add("is-start");
  }
}
let hangTimer;
// 行寬或字型變了，行首的字就換了：視窗大小、面板寬度、字型載完都重新對一次
const rehang = () => { clearTimeout(hangTimer); hangTimer = setTimeout(() => { hangBrackets(panel); if (!cardEl.hidden) hangBrackets(cardEl); }, 150); };
addEventListener("resize", rehang);
document.fonts?.addEventListener?.("loadingdone", rehang);
let panelW = 0;
new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (w !== panelW) { panelW = w; rehang(); } }).observe(panel);

// ---------- 互動 ----------
function bind(root, r) {
  for (const a of root.querySelectorAll("[data-deep]")) a.addEventListener("click", () => { toDeep = a.dataset.deep; });
  const openMore = () => { if (r.kind !== "day") return; moreOn = r.date; root.querySelector(".tp-tiles.is-short")?.classList.remove("is-short"); root.querySelector("[data-more]")?.remove(); };
  root.querySelector("[data-more]")?.addEventListener("click", openMore);
  for (const b of root.querySelectorAll("[data-filter]")) {
    b.addEventListener("click", () => {
      const f = b.dataset.filter;
      openMore();
      const grid = b.closest(".tp-section")?.querySelector(".tp-tiles");
      if (grid) grid.style.minHeight = `${Math.max(grid.offsetHeight, parseFloat(grid.style.minHeight) || 0)}px`;
      for (const x of root.querySelectorAll("[data-filter]")) x.setAttribute("aria-pressed", String(x === b));
      b.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
      for (const t of root.querySelectorAll(".tp-tile")) t.hidden = !!f && (f === "rain" ? t.dataset.rain !== "1" : t.dataset.cat !== f);
      track("filter", { filter: f || "all", city: r.city || dayInfo(r.date || T.days[0].date).where });
    });
  }
  for (const b of root.querySelectorAll("[data-mark]")) {
    b.addEventListener("click", () => {
      const id = b.dataset.mark, val = b.dataset.val;
      const next = { ...state.interest };
      if (next[id] === val) delete next[id];
      else next[id] = val;
      state.interest = next;
      track("interest", { place: id, value: next[id] || "none" });
      render();
      save();
      if (r.kind === "mark" && next[id]) {
        const to = firstUnmarked(r.city, id) || "done";
        setTimeout(() => { if (current?.kind === "mark" && current.place === id) location.hash = `#/city/${r.city}/mark/${to}`; }, 420);
      }
    });
  }
  for (const b of root.querySelectorAll("[data-opt]")) {
    b.addEventListener("click", () => {
      const dec = decisionOf(r.date);
      state.scenarioChoices = { ...state.scenarioChoices, [dec.id]: b.dataset.opt };
      track("plan-chosen", { decision: dec.id, option: b.dataset.opt, date: r.date });
      render();
      save();
    });
  }
  for (const b of root.querySelectorAll("[data-todo]")) {
    b.addEventListener("click", () => {
      const id = b.dataset.todo;
      const next = { ...state.urgentDone };
      if (next[id]) delete next[id];
      else next[id] = true;
      state.urgentDone = next;
      if (next[id]) justDone.add(id); else justDone.delete(id);
      track(next[id] ? "todo-done" : "todo-undone", { todo: id });
      render();
      save();
    });
  }
  // 篩選放不下一排時標 is-more（右邊淡出）；滑到底就拿掉
  for (const f of root.querySelectorAll(".tp-filters")) {
    const more = () => f.classList.toggle("is-more", f.scrollLeft + f.clientWidth < f.scrollWidth - 4);
    more();
    f.addEventListener("scroll", more, { passive: true });
  }
  for (const a of root.querySelectorAll("[data-todo-go]")) a.addEventListener("click", () => track("todo-go", { todo: a.dataset.todoGo }));
  for (const a of root.querySelectorAll("[data-scroll]")) a.addEventListener("click", (ev) => { ev.preventDefault(); root.querySelector(`#${a.dataset.scroll}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); });
  // 行程表：拖動換順序；附近的地點拖進來（Edited route）
  const ol = root.querySelector(".tp-sched");
  if (ol && window.Sortable && r.kind === "day") {
    const order = () => [...new Set([...ol.querySelectorAll("[data-place]")].map((e) => e.dataset.place))];
    // 拖的時候版面不動（拖著的那站在原位留一個一樣高的空位）；拖到面板上下緣自動捲
    window.Sortable.create(ol, {
      ...DRAG, group: { name: "route", put: ["nearby"] }, draggable: ".is-place", handle: ".tp-s-grip",
      onEnd: (ev) => { if (ev.from === ol && ev.to === ol && ev.oldIndex !== ev.newIndex) setRoute(r.date, order()); },
      onAdd: (ev) => { const ids = order(); ev.item.remove(); setRoute(r.date, ids); },
    });
    const grid = root.querySelector(".tp-tiles");
    if (grid) window.Sortable.create(grid, {
      ...DRAG, group: { name: "nearby", pull: "clone", put: false }, sort: false, draggable: ".tp-tile", filter: ".tp-tile-add", preventOnFilter: false, delay: 220, delayOnTouchOnly: true,
      onStart: () => ol.classList.add("is-receiving"),
      onEnd: () => ol.classList.remove("is-receiving"),
    });
  }
  const ro = root.querySelector(".tp-ro-list:not(.is-pool)");
  if (ro && window.Sortable && r.kind === "day") {
    const order = () => [...ro.querySelectorAll("[data-place]")].map((e) => e.dataset.place);
    window.Sortable.create(ro, {
      ...DRAG, group: { name: "route", put: ["pool"] }, draggable: ".tp-ro", handle: ".tp-s-grip",
      onEnd: (ev) => { if (ev.from === ro && ev.to === ro && ev.oldIndex !== ev.newIndex) setRoute(r.date, order()); },
      onAdd: (ev) => { const ids = order(); ev.item.remove(); setRoute(r.date, ids); },
    });
    const pool = root.querySelector(".tp-ro-list.is-pool");
    if (pool) window.Sortable.create(pool, { ...DRAG, group: { name: "pool", pull: "clone", put: false }, sort: false, draggable: ".tp-ro", handle: ".tp-s-grip" });
  }
  for (const g of root.querySelectorAll(".tp-gallery")) {
    const track = g.querySelector(".tp-gallery-track"), dots = [...g.querySelectorAll(".tp-gallery-dots i")];
    const prev = g.querySelector(".is-prev"), next = g.querySelector(".is-next");
    const sync = () => { const i = Math.round(track.scrollLeft / track.clientWidth); dots.forEach((d, k) => d.classList.toggle("is-on", k === i)); prev.hidden = i === 0; next.hidden = i === dots.length - 1; };
    track.addEventListener("scroll", sync, { passive: true });
    prev.addEventListener("click", () => track.scrollBy({ left: -track.clientWidth, behavior: "smooth" }));
    next.addEventListener("click", () => track.scrollBy({ left: track.clientWidth, behavior: "smooth" }));
  }
  for (const b of root.querySelectorAll("[data-fit-places]")) b.addEventListener("click", () => {
    const ps = b.dataset.fitPlaces.split(",").map((id) => P[id]).filter(Boolean);
    const h = spot(dayInfo(r.date).stop.hotelId);
    if (!ps.length || !map) return;
    showMap(b);
    map.fit([...ps, ...(h && meters(h, ps[0]) < 5000 ? [h] : [])].map((p) => [p.lon, p.lat]), { padding: phone() ? phonePad() : { top: 72, bottom: 72, left: 150, right: 150 }, maxZoom: 15.5, animate: true });
    mapEl.classList.add("is-moved");
  });
  // 導覽：字裡的 Mark，點了地圖標出它
  for (const a of root.querySelectorAll("[data-mk]")) {
    const go = () => showMark(r, a.dataset.mk);
    a.addEventListener("click", go);
    a.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(); } });
  }
  // 導覽和標記頁：左右滑換張（照片在滑的時候不算）
  const swipe = root.querySelector(".tp-slide, .tp-deck-card");
  if (swipe) {
    let x0 = null, y0 = 0;
    swipe.addEventListener("touchstart", (ev) => { x0 = ev.target.closest(".tp-gallery, textarea, .tp-slide-table") ? null : ev.touches[0].clientX; y0 = ev.touches[0].clientY; }, { passive: true });
    swipe.addEventListener("touchend", (ev) => {
      if (x0 == null) return;
      const dx = ev.changedTouches[0].clientX - x0, dy = ev.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dy) < 45) document.querySelector(`[data-key="${dx < 0 ? "next" : "prev"}"]`)?.click();
    }, { passive: true });
  }
  // 標記頁：寫給 agent 的一句話，停手半秒就存（不重畫，游標留在原地）
  for (const ta of root.querySelectorAll("[data-note]")) {
    let timer = 0;
    ta.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const notes = { ...(state.notes || {}) }, v = ta.value.trim();
        if (v) notes[ta.dataset.note] = v; else delete notes[ta.dataset.note];
        state.notes = notes;
        track("interest-note", { place: ta.dataset.note });
        save();
      }, 500);
    });
  }
  root.querySelector("[data-reset-route]")?.addEventListener("click", () => setRoute(r.date, suggestedRoute(r.date)));
  for (const b of root.querySelectorAll("[data-route-remove]")) b.addEventListener("click", () => {
    const was = routeFor(r.date), id = b.dataset.routeRemove;
    setRoute(r.date, was.filter((x) => x !== id));
    toast(`從這天拿掉了「${zhName(P[id])}」`, { label: "復原", go: () => setRoute(r.date, was) });
  });
  // 行程表的飯店、車站那一列：點了地圖移過去
  for (const b of root.querySelectorAll('[data-spot]:not([data-spot=""]) .tp-s-body')) {
    b.tabIndex = 0; b.setAttribute("role", "button");
    b.addEventListener("keydown", (ev) => { if (ev.target === b && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); b.click(); } });
  }
  for (const li of root.querySelectorAll("[data-spot]")) li.addEventListener("click", (ev) => {
    if (ev.target.closest("a, button") || !map) return;
    const s = spot(li.dataset.spot);
    if (s) { showMap(li); map.focus([s.lon, s.lat], { padding: phone() ? phonePad() : { top: 72, bottom: 72, left: 150, right: 150 }, zoom: 16 }); mapEl.classList.add("is-moved"); }
  });
  for (const b of root.querySelectorAll("[data-route-add]")) b.addEventListener("click", (ev) => {
    ev.preventDefault();
    const id = b.dataset.routeAdd, ids = insertCheapest(r.date, id), i = ids.indexOf(id);
    setRoute(r.date, ids);
    // 加進來的那站在畫面外時（從附近或地點卡加），告訴他排在哪、可以跳過去看
    if (!b.closest(".tp-reorder")) toast(`加進這天：排在第 ${i + 1} 站${i ? `，${zhName(P[ids[i - 1]])}之後` : ""}`, { label: "看行程表", go: () => { if (phone()) { if (current.card) location.hash = baseHash(current); panelWas = "full"; panelSheet.show("full"); } const row = panel.querySelector(`.tp-sched [data-place="${id}"]`); row?.scrollIntoView({ behavior: "smooth", block: "center" }); row?.classList.add("is-flash"); setTimeout(() => row?.classList.remove("is-flash"), 1600); } });
  });
  for (const b of root.querySelectorAll("[data-reorder]")) b.addEventListener("click", () => { reorderOn = r.date; track("reorder-open", { date: r.date }); render(); if (phone()) panelSheet.show("full"); panel.querySelector(".tp-reorder")?.closest(".tp-section")?.scrollIntoView({ block: "start" }); });
  for (const b of root.querySelectorAll("[data-reorder-done]")) b.addEventListener("click", () => { reorderOn = null; render(); });
  for (const b of root.querySelectorAll("[data-ride]")) b.addEventListener("click", () => showRide(b.dataset.ride, b));
  for (const el of root.querySelectorAll("[data-place]")) {
    el.addEventListener("mouseenter", () => map?.select(el.dataset.place));
    el.addEventListener("mouseleave", () => map?.select(current?.card?.id || null));
  }
}
addEventListener("keydown", (ev) => {
  if (ev.target.closest?.("input, textarea, select, [contenteditable]") || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const r = current;
  if (!r) return;
  if (ev.key === "Escape" && r.card) { location.hash = baseHash(r); return; }
  if ((r.kind === "tour" || r.kind === "mark") && !r.card) {
    const k = ev.key === "ArrowRight" ? "next" : ev.key === "ArrowLeft" ? "prev" : null;
    if (k) { document.querySelector(`[data-key="${k}"]`)?.click(); ev.preventDefault(); return; }
    if (r.kind === "tour" && ev.key === "Escape" && r.ch) { location.hash = `#/city/${r.city}/tour`; return; }
    if (r.kind === "mark" && ["1", "2", "3", "4"].includes(ev.key)) { document.querySelectorAll(".tp-deck-nav .tp-mark")[+ev.key - 1]?.click(); return; }
  }
  if (r.kind === "day" && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
    const i = T.days.findIndex((d) => d.date === r.date) + (ev.key === "ArrowLeft" ? -1 : 1);
    if (T.days[i]) location.hash = `#/day/${T.days[i].date}`;
  }
});

// 導覽的一個 Mark：地圖移過去、標出它（地點選中、區塊加深、城牆和河描出來）
function showMark(r, id) {
  const t = markTarget(r.city, id);
  if (!t || !map) return;
  for (const x of panel.querySelectorAll("[data-mk]")) x.classList.toggle("is-on", x.dataset.mk === id);
  // 字先亮起來，下一格畫面再動地圖：標城牆要改很多段的樣子，放在同一格會讓按下去的反應慢
  requestAnimationFrame(() => setTimeout(() => moveToMark(r, id, t), 0));
}
function moveToMark(r, id, t) {
  showMap();
  const pad = phone() ? phonePad() : { top: 80, bottom: 80, left: 110, right: 110 };
  if (t.kind === "place") { map.select(id, { lon: t.p.lon, lat: t.p.lat, label: zhName(t.p) }); map.focus([t.p.lon, t.p.lat], { padding: pad, zoom: 16 }); }
  else {
    map.showArea(t.kind === "area" ? id : []);
    map.showFeatures(t.kind === "feature" ? id : []);
    const s = r.kind === "tour" && r.ch ? guideOf(r.city).tour.chapters.find((c) => c.id === r.ch).slides[r.n - 1] : null;
    const within = s ? markIds(s).filter((x) => x !== id && markTarget(r.city, x)?.f?.kind !== "river").flatMap((x) => markPts(r.city, x)) : [];
    map.fit(markPts(r.city, id, within), { padding: pad, maxZoom: 16, animate: true });
  }
  mapEl.classList.add("is-moved");
  track("tour-mark", { city: r.city, id });
}

// ---------- 地圖 ----------
// 地圖只有一份、和頁面分開（model.md 的「地圖」）：底下固定畫整趟的城市、小鎮、飯店和所有地點；
// 每一頁只疊上自己的編號和路線，換頁時移到那一頁的範圍。在地圖上點城市、拖、縮放不換頁；點地點開地點卡。
const placeRank = (() => { let r; return () => (r ||= Object.fromEntries([...new Set(E.stops.map((s) => s.city).concat(E.dayTrips || []))].flatMap((c) => guideOf(c).highlights.map((p, i) => [p.id, i])))); })();
function baseLayer(m) {
  const pins = [];
  for (const city of [...new Set(E.stops.map((s) => s.city))]) {
    const visits = E.stops.map((s, i) => ({ s, n: i + 1 })).filter((x) => x.s.city === city);
    const h = hotelOf(visits[0].s.hotelId);
    const hl = guideOf(city).highlights;
    const lons = hl.map((p) => p.lon).concat(h.lon), lats = hl.map((p) => p.lat).concat(h.lat);
    pins.push({ id: `city-${city}`, lon: h.lon, lat: h.lat, kind: "city", label: visits[0].s.zh, sub: `${visits.reduce((a, x) => a + x.s.nights, 0)} 晚`, nums: visits.map((x) => x.n), color: visits[0].s.color, fly: 14, bounds: [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]] });
  }
  for (const city of E.dayTrips || []) {
    const ps = T.places.filter((x) => x.city === city);
    if (!ps.length) continue;
    const lon = ps.reduce((a, p) => a + p.lon, 0) / ps.length, lat = ps.reduce((a, p) => a + p.lat, 0) / ps.length;
    pins.push({ id: `town-${city}`, lon, lat, kind: "town", label: cityName(city).zh, fly: 14 });
  }
  for (const h of T.skeleton.hotels) pins.push({ id: h.id, lon: h.lon, lat: h.lat, kind: "base", label: h.shortName });
  m.setBase(pins);
  m.hidePlaceNames([...E.stops.map((s) => s.de), ...(E.dayTrips || []).map((c) => cityName(c).de)]); // 這些地方由我們的名牌標，底圖不再寫一次
}
// 火車：每一段一條弧線，都往行進方向的左邊彎，去和回分開不交叉（拉遠才看得到）
const trainLines = () => {
  const rides = (T.skeleton.rides || []).filter((x) => x.kind === "train");
  if (rides.length) return rides.flatMap((x) => x.segments.map((s) => { const a = spot(s.from), b = spot(s.to); return a && b ? { mode: "train", coords: arc([a.lon, a.lat], [b.lon, b.lat], -0.22) } : null; })).filter(Boolean);
  return E.legs.map((l) => { const ll = (id) => { const h = hotelOf(stopOf(id).hotelId); return [h.lon, h.lat]; }; return { mode: "train", coords: arc(ll(l.from), ll(l.to), -0.28) }; });
};
// 一段 Ride 在地圖上：上車前的路、每段車次、下車後的路，和用到的車站
function rideGeo(rd) {
  const lines = [], marks = [], pts = [];
  const add = (st) => { if (st && !marks.some((m) => m.id === `st-${st.id}`)) marks.push({ id: `st-${st.id}`, kind: "station", lon: st.lon, lat: st.lat, label: st.kind === "home" ? "家" : stName(st), glyph: icon(isAirport(st) ? "plane" : st.kind === "home" ? "house" : "train-front") }); };
  const from = spot(rd.wayTo?.from), first = spot(rd.segments[0].from), last = spot(rd.segments.at(-1).to), to = spot(rd.wayFrom?.to);
  const walkOnly = (w) => (w?.steps || []).every((s) => s.mode === "walk");
  if (from && first) lines.push({ mode: walkOnly(rd.wayTo) ? "walk" : "transit", ride: rd.id, coords: [[from.lon, from.lat], [first.lon, first.lat]] });
  for (const s of rd.segments) { const a = spot(s.from), b = spot(s.to); add(a); add(b); if (a && b) { lines.push({ mode: "ride", ride: rd.id, coords: arc([a.lon, a.lat], [b.lon, b.lat], -0.12) }); pts.push([a.lon, a.lat], [b.lon, b.lat]); } }
  if (last && to) lines.push({ mode: walkOnly(rd.wayFrom) ? "walk" : "transit", ride: rd.id, coords: [[last.lon, last.lat], [to.lon, to.lat]] });
  for (const s of [from, to]) if (s) pts.push([s.lon, s.lat]);
  return { lines, marks, pts };
}
// 一座城市的火車站（不含機場）：在它的 Area 附近 3 公里內的 Station
function cityStations(city) {
  const areas = guideOf(city).areas;
  const pts = areas.length ? areas.flatMap((a) => a.polygon).map(([lon, lat]) => ({ lon, lat })) : cityStops(city).map((s) => hotelOf(s.hotelId)).filter(Boolean);
  if (!pts.length) return [];
  const mid = { lon: pts.reduce((a, p) => a + p.lon, 0) / pts.length, lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length };
  return (T.skeleton.stations || []).filter((st) => st.kind !== "home" && !isAirport(st) && meters(st, mid) < 3000);
}
// 這一頁畫哪幾間飯店：一天只畫那晚住的（和搭車到的那間），城市頁畫那座城市住過的；走路 5 分鐘內的兩間畫成一個、寫兩個名字
function hotelGroups(r) {
  let ids = [];
  if (r.kind === "day") {
    const { stop } = dayInfo(r.date);
    ids = [stop.hotelId, ...ridesOn(r.date).flatMap((x) => [x.wayTo?.from, x.wayFrom?.to])].filter((id) => hotelOf(id));
  } else if (["city", "tour", "mark"].includes(r.kind)) ids = cityStops(r.city).map((s) => s.hotelId);
  else return null;
  const groups = [];
  for (const id of [...new Set(ids)]) {
    const h = hotelOf(id), g = groups.find((x) => meters(hotelOf(x.ids[0]), h) < 400);
    if (g) g.ids.push(id); else groups.push({ ids: [id] });
  }
  return groups.map((g) => ({ ids: g.ids, label: g.ids.map((id) => hotelOf(id).shortName).join("\n") })); // 兩間各一行
}
function showRide(id, from) {
  const rd = ridesOn(current?.date).find((x) => x.id === id);
  if (!rd || !map) return;
  showMap(from);
  map.highlightRide(id); // 這段變紅變粗，別段變淡：一眼看得出是哪一段
  map.fit(rideGeo(rd).pts, { padding: phone() ? phonePad() : { top: 72, bottom: 72, left: 96, right: 96 }, maxZoom: 13, animate: true });
  mapEl.classList.add("is-moved");
  for (const x of panel.querySelectorAll("[data-ride]")) x.classList.toggle("is-on", x.dataset.ride === id);
}

// 地圖上固定的兩個控制：自己拖過、縮放過才出現的「回到這一頁的範圍」，和類別顏色的圖例
function mapControls(m) {
  const box = document.createElement("div");
  box.className = "tp-mapctl";
  const cats = ["sight", "market", "german", "cafe", "asian", "dining"].filter((c) => E.categories[c]);
  const catName = (c) => (c === "german" && E.categories.austrian ? `${E.categories.german}、${E.categories.austrian}` : E.categories[c]);
  box.innerHTML = `<button type="button" class="tp-mapbtn" data-refit>${icon("rotate-ccw")}回到這一頁</button>
    <details class="tp-legend"><summary aria-label="圖例">${icon("info")}<span>圖例</span></summary><div class="tp-legend-box">
      <ul class="tp-legend-marks"><li><i class="is-num is-plain">3</i>這一頁的站（重要景點、行程表的第幾站）</li><li><i class="is-num is-anchor">1</i>這天的主角</li><li><i class="is-dot"></i>其他地點</li><li><span class="tp-legend-glyph">${icon("house")}</span>飯店</li><li><span class="tp-legend-glyph">${icon("train-front")}</span>車站、機場</li></ul>
      <ul class="tp-legend-lines"><li><i class="is-route"></i>走路</li><li><i class="is-transit"></i>市區搭車</li><li><i class="is-ride"></i>火車、飛機</li></ul>
      <ul>${cats.map((c) => `<li><i data-cat="${c}"></i>${esc(catName(c))}</li>`).join("")}</ul></div></details>`;
  mapEl.appendChild(box);
  m.map.on("movestart", (e) => {
    if (!e.originalEvent) return;
    mapEl.classList.add("is-moved");
    // 手機：動地圖就是要看地圖，卡片自己收到最低
    if (phone() && ["half", "full"].includes(activeSheet().at)) activeSheet().show("peek");
    box.querySelector(".tp-legend").open = false;
  });
  // 滾輪和觸控板縮放的 movestart 不一定帶 originalEvent：直接聽
  m.map.getContainer().addEventListener("wheel", () => mapEl.classList.add("is-moved"), { passive: true });
  // 手機：圖例很長，打開時卡片讓到最低
  box.querySelector(".tp-legend").addEventListener("toggle", (e) => { if (e.target.open && phone() && activeSheet().at !== "peek") activeSheet().show("peek"); });
  box.querySelector("[data-refit]").addEventListener("click", () => { fitFor = ""; drawMap(current); });
}
async function drawMap(r, { refit = true } = {}) {
  // 地圖只建一次：第一次還在建的時候又換畫面，等同一個，不另建一張
  mapReady ||= createMap(mapEl, { locate: true }).then((m) => {
    m.onSelect = (id) => { if (P[id]) { fromMap = true; location.hash = cardHash(current, id); } };
    m.onEmpty = () => { if (phone() && current?.card) location.hash = baseHash(current); }; // 手機：點地圖空白的地方關掉地點卡
    m.onLocateError = () => toast("拿不到現在的位置，看一下手機的設定有沒有讓這個網站用定位");
    mapEl.tripMap = m; // 給檢查工具用：從外面查地圖上畫了什麼
    baseLayer(m);
    mapControls(m);
    return m;
  });
  map = await mapReady;
  if (r !== current) return; // 等地圖的時候又換了畫面：畫最新的那個就好
  const fitKey = `${baseHash(r)}|${r.date ? planKey(r.date) : ""}`; // 改順序（Edited route）不重框；換頁、換選項才重框
  refit = refit || fitFor !== fitKey; // 關掉地點卡不重框：地圖停在原地
  fitFor = fitKey;
  const newCard = r.card && r.card.id !== hadCard; // 換了一張卡才移地圖；同一張卡重畫（改順序、標記）不動
  hadCard = r.card?.id || null;
  // 框的時候兩邊留得下一個地點的名字（名字寫在圓的左右，地圖邊緣會切掉它）
  // 手機：上面留給圖例，下面加上卡片蓋住的高度
  map.setCalm(phone());
  mapCover();
  const pad = phone() ? phonePad() : { top: 72, bottom: 72, left: 150, right: r.card ? 520 : 150 };
  if (refit) map.highlightRide(null);

  // 這一頁的編號
  let pins = [], lines = [], pts = [], marks = [], maxZoom = 15.5, areasOn = [], featuresOn = [], areaIds = null;
  if (r.kind === "trip") {
    pts = [...E.stops.map((s) => { const h = hotelOf(s.hotelId); return [h.lon, h.lat]; }), ...(E.dayTrips || []).flatMap((c) => { const p = T.places.find((x) => x.city === c); return p ? [[p.lon, p.lat]] : []; })];
    maxZoom = 9;
  } else if (r.kind === "tour" && r.ch) {
    // 一張：框住這張所有的 Mark；沒有 Mark 時框住這章的區
    const g = guideOf(r.city), ch = g.tour.chapters.find((c) => c.id === r.ch), s = ch.slides[r.n - 1], ids = markIds(s);
    const places = ids.map((id) => P[id]).filter(Boolean);
    pins = places.map((p) => ({ id: p.id, lon: p.lon, lat: p.lat, n: "", cat: p.category, label: zhName(p), interest: interestOf(p.id) }));
    // 預設只框住這張講到的範圍、不塗顏色；點了字裡的名字才塗（點了才看得出差別）
    areaIds = [ch.area, ...ids.filter((id) => markTarget(r.city, id)?.kind === "area")].filter(Boolean);
    const others = ids.filter((id) => markTarget(r.city, id)?.f?.kind !== "river").flatMap((id) => markPts(r.city, id));
    pts = [...others, ...ids.filter((id) => markTarget(r.city, id)?.f?.kind === "river").flatMap((id) => markPts(r.city, id, others))];
    if (!pts.length && ch.area) { areasOn = [ch.area]; pts = markPts(r.city, ch.area); }
    if (!pts.length) pts = g.areas.flatMap((a) => a.polygon);
    maxZoom = 16;
  } else if (r.kind === "mark" && r.place !== "done") {
    const p = P[r.place];
    pins = [{ id: p.id, lon: p.lon, lat: p.lat, n: "", cat: p.category, label: zhName(p), anchor: true, interest: interestOf(p.id) }];
    pts = [[p.lon, p.lat]];
    maxZoom = 15; // 看得出它在城裡的哪裡，不只是它自己
  } else if (["city", "tour", "mark"].includes(r.kind)) {
    const g = guideOf(r.city);
    const stop = cityStops(r.city)[0];
    const hotel = stop ? hotelOf(stop.hotelId) : null;
    pins = g.highlights.map((p, i) => ({ id: p.id, lon: p.lon, lat: p.lat, n: i + 1, cat: p.category, label: zhName(p), interest: interestOf(p.id) }));
    pts = [...g.highlights.map((p) => [p.lon, p.lat]), ...(hotel && meters(hotel, g.highlights[0] || hotel) < 6000 ? [[hotel.lon, hotel.lat]] : [])];
  } else {
    const { where, stop, anchors } = dayInfo(r.date);
    const hotel = spot(stop.hotelId);
    const rows = scheduleOf(r.date);
    const places = rows.filter((x) => x.kind === "place");
    pins = places.map(({ p, n }) => ({ id: p.id, lon: p.lon, lat: p.lat, n, cat: p.category, label: zhName(p), anchor: anchors.includes(p), interest: interestOf(p.id) }));
    for (const x of rows) {
      if (x.kind !== "leg" || !x.a || !x.b) continue;
      const c = x.coords || (L[`${x.a.id}>${x.b.id}`] || LIVE[`${x.a.id}>${x.b.id}`])?.coords;
      if (x.mode === "train" && meters(x.a, x.b) > 8000) continue; // 一日遊沒有 Ride 資料時的估計：不畫跨城的直線
      lines.push({ mode: x.mode === "walk" ? "walk" : "transit", coords: c || [[x.a.lon, x.a.lat], [x.b.lon, x.b.lat]] });
    }
    for (const rd of ridesOn(r.date)) { const g = rideGeo(rd); lines.push(...g.lines); for (const m of g.marks) if (!marks.some((x) => x.id === m.id)) marks.push(m); } // 去和回用同一個車站：只放一個
    // 框這天大部分時間待的城市：那裡的地點、飯店，和離它們不遠（15 公里內）的車站
    const local = places.map((x) => x.p).filter((p) => p.city === where);
    const core = local.length ? local : places.map((x) => x.p);
    const mid = core.length ? { lon: core.reduce((a, p) => a + p.lon, 0) / core.length, lat: core.reduce((a, p) => a + p.lat, 0) / core.length } : hotel;
    pts = [...core.map((p) => [p.lon, p.lat]), ...[hotel, ...marks].filter((s) => s && meters(s, mid) < 15000).map((s) => [s.lon, s.lat])];
  }
  if (["city", "tour", "mark"].includes(r.kind)) marks = cityStations(r.city).map((st) => ({ id: `st-${st.id}`, kind: "station", cls: "is-quiet-station", lon: st.lon, lat: st.lat, label: stName(st), glyph: icon("train-front") }));
  map.setMarks(marks);
  map.showHotels(hotelGroups(r));
  // 手機的地圖平常少寫字（Kyle：「地圖上字很花」）：一天頁只寫主角，城市頁寫前三個重點，導覽和標記頁寫這張講的；放大才寫其他的
  for (const p of pins) p.named = r.kind === "day" ? p.anchor : typeof p.n === "number" ? p.n <= 3 : true;
  // 名字前面的城市名拿掉（「紐倫堡皇帝堡」寫「皇帝堡」）：已經在這座城市裡了；點開的地點卡寫全名
  if (phone()) for (const p of pins) { const c = cityName(P[p.id]?.city).zh; if (p.label.startsWith(c) && [...p.label].length - [...c].length >= 3) p.label = p.label.slice(c.length); }
  map.setPins(pins);
  const g = r.city ? guideOf(r.city) : null;
  const inCity = ["city", "tour", "mark"].includes(r.kind);
  // 區塊只在導覽裡畫（Kyle：城市頁有了城牆，區塊看起來很花）：目錄畫全部，一張只畫這章的區和這張講到的區
  const showAreas = r.kind === "tour" ? (areaIds ? g.areas.filter((a) => areaIds.includes(a.id)) : g.areas) : [];
  map.setAreas(g ? showAreas.map((a) => ({ ...a, color: AREA_COLORS[g.areas.indexOf(a) % AREA_COLORS.length] })) : []);
  map.showArea(areasOn);
  map.setFeatures(inCity ? featuresOf(r.city) : []);
  map.showFeatures(featuresOn);
  map.setRoute([...(r.kind === "day" || (phone() && r.kind !== "trip") ? [] : trainLines()), ...lines]); // 一天頁只畫這天要搭的車，別天的火車線不畫；手機的城市頁也不畫
  // 整趟所有的地點；這一頁有編號的不在圖層裡再畫一次
  const pinned = new Set(pins.map((p) => p.id));
  const rank = placeRank();
  map.setPlaces(T.places.filter((p) => !isTrap(p)).map((p) => ({ id: p.id, lon: p.lon, lat: p.lat, name: zhName(p), cat: p.category, interest: interestOf(p.id), rank: rank[p.id] ?? 20 + (5 - (p.googleMaps?.rating || 0)), pinned: pinned.has(p.id) })));
  if (refit) mapEl.classList.remove("is-moved");
  lastFit = r.kind === "trip" || pts.length ? { pts, maxZoom } : null;
  if (refit) map.fit(pts, { padding: r.kind === "trip" && !phone() ? { top: 80, bottom: 80, left: 80, right: 120 } : pad, maxZoom });
  if (refit) map.setCloseZoom(r.kind === "trip" ? 13.5 : Math.min(Math.max(map.map.getZoom() + 0.7, 13), 16));
  // 開著地點卡：選中它，地圖移到它；關掉時不動
  map.select(r.card?.id || null, r.card ? { lon: r.card.lon, lat: r.card.lat, label: zhName(r.card) } : null);
  if (newCard) map.focus([r.card.lon, r.card.lat], { padding: pad });
}

// ---------- 開始 ----------
const get = (f) => fetch(base + f).then((res) => (res.ok ? res.json() : {}));
// 字型載好才畫第一個畫面（最多等 1.2 秒），換字型時版面才不會跳
const fonts = Promise.race([
  Promise.all(["400 15px Inter", "600 15px Inter", "700 15px Inter", "800 15px Inter"].map((f) => document.fonts.load(f))),
  new Promise((ok) => setTimeout(ok, 1200)),
]);
const loadState = db ? db.doc("trip_state/current").get().catch(() => null) : Promise.resolve(null);
let saved;
let PH;
[T, E, L, PH, FEATURES, , saved] = await Promise.all([get("trip-data.json"), get("editorial.json"), get("walk-legs.json"), get("photos.json"), get("map-features.json"), fonts, loadState]);
state = { urgentDone: {}, scenarioChoices: {}, interest: {}, notes: {}, routes: {}, ...(saved || {}) };
for (const p of T.places) P[p.id] = p;
// 照片流程挑好的照片（tools/photos.py 寫的 photos.json）：第一張當主照片
for (const [id, list] of Object.entries(PH || {})) if (P[id] && list.length) { P[id].photos = list; P[id].photo = list[0].file; }
// 網站自己問過的走路路線（Edited route 多出來的兩站）
try { for (const [k, v] of Object.entries((await db?.collection("walk_legs").get()) || {})) LIVE[k.replace("__", ">")] = v; } catch {}
// 旅途中打開、沒有指定畫面：直接到今天
if (!location.hash && T.days.some((d) => d.date === today)) location.replace(`#/day/${today}`);
const toggleBtn = document.querySelector(".tp-maptoggle");
toggleBtn?.setAttribute("data-check-ignore", "shift:step 卡片拉到頂時從下面滑出來，是刻意的動畫");
mapEl.setAttribute("data-check-ignore", "frame:dup-label,frame:clip,shift:step,shift:stable 地圖畫的是面板上同一批城市和地點，名字本來就一樣；地圖範圍外的地名被地圖邊切掉是地圖本來的樣子；地圖每一頁、每次點了地點或 Mark 都移到不同的範圍：上面的飯店、車站圖示跟著縮放換樣子，地圖被移動過時多出「回到這一頁」，圖例往下讓，都是刻意的");
toggleBtn?.addEventListener("click", () => activeSheet().show("peek"));
// 手機和電腦的版面換了（轉向、拉視窗）：Sheet 開或關，整頁重畫
const layout = () => {
  if (phone()) { if (panelSheet.at === "hidden" && !current?.card) panelSheet.show("half", { animate: false }); }
  panelSheet.enable(phone());
  cardSheet.enable(phone());
};
panelSheet.show("half", { animate: false });
layout();
narrow.addEventListener("change", () => { layout(); fitFor = ""; render(); });
db?.collection("trip_state").onChange((docs) => {
  const cur = docs?.current;
  if (!cur || cur.updatedAt === state.updatedAt) return;
  state = { urgentDone: {}, scenarioChoices: {}, interest: {}, notes: {}, routes: {}, ...cur };
  render();
});
addEventListener("hashchange", () => render({ cardOnly: true }));
// 使用紀錄和回報帶上現在在哪個畫面、哪座城市、哪一天、開著哪個地點
try { window.artifact?.context?.(() => ({ screen: current?.kind, city: current?.city, date: current?.date, place: current?.card?.id })); } catch {}
render();
