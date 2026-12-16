// trip planner 的地圖：MapLibre GL 加 OpenFreeMap 的 positron，顏色改成 trip planner 的 Token（trip.css 的 --map-*），
// 標籤只留城市、區和水；pin 是照片圓（主角）或小圓點（附近可以去的），選中的放大並帶名字。
// 地圖只有一份、和頁面分開（life/travel/AGENTS.md）：
//   setBase(pins)    整趟固定的：城市名牌（拉遠才出現，點了飛過去）、一日遊的小鎮、飯店（放大才出現）
//   setPlaces(list)  整趟所有的地點，畫成地圖本身的圖層（圓點和名字，放大才出現；名字互相讓開由 MapLibre 處理）
//   setPins(pins)    這一頁自己的編號（一天的路線、城市的大重點）；這些地點在圖層裡藏起來，不畫兩次
//   setRoute(lines)  火車（拉遠才看得到）和走路路線
// 在地圖上點城市、拖、縮放只動地圖；點地點呼叫 onSelect(id)（app 開地點卡）。
const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// 把 positron 改成我們的顏色：底、公園、水、建築、路；拿掉路名、路牌、機場和其他雜的標籤
function restyle(style) {
  const c = {
    land: css("--map-land", "#f4f2ee"),
    park: css("--map-park", "#e3e8dc"),
    water: css("--map-water", "#c9d6dc"),
    building: css("--map-building", "#ebe7e0"),
    road: css("--map-road", "#ffffff"),
    roadEdge: css("--map-road-edge", "#e2ddd5"),
    rail: css("--map-rail", "#d6d0c6"),
    label: css("--map-label", "#5b5650"),
    labelStrong: css("--map-label-strong", "#2b2825"),
    halo: css("--map-halo", "#f4f2ee"),
    border: css("--map-border", "#a39b90"),
    major: css("--map-major", "#f3e3c4"),
  };
  const hide = new Set([
    "highway-name-path", "highway-name-minor", "highway-shield-non-us", "highway-shield-us-interstate", "road_shield_us",
    "airport", "label_other", "label_state", "waterway_line_label", "aeroway-taxiway", "aeroway-runway-casing", "aeroway-area", "aeroway-runway",
  ]);
  style.layers = style.layers.filter((l) => !hide.has(l.id) && l.source !== "ne2_shaded");
  const latin = ["coalesce", ["get", "name:latin"], ["get", "name"]];
  for (const l of style.layers) {
    const p = (l.paint ||= {});
    const id = l.id;
    if (id === "background") p["background-color"] = c.land;
    else if (id === "park") { p["fill-color"] = c.park; l.minzoom = Math.max(l.minzoom || 0, 10); } // 區域圖上的自然公園是一大塊一大塊的斑點，放大到城市才畫
    else if (id === "landcover_wood") p["fill-color"] = c.land; // 森林在區域圖上變成一塊塊斑點，和底色一樣就好
    else if (id === "water") p["fill-color"] = c.water;
    else if (id === "waterway") p["line-color"] = c.water;
    else if (id === "landuse_residential") { p["fill-color"] = c.land; }
    else if (id === "building") { p["fill-color"] = c.building; p["fill-outline-color"] = c.building; }
    else if (/casing/.test(id)) p["line-color"] = c.roadEdge;
    else if (/^highway_(minor|path)$/.test(id)) p["line-color"] = c.road;
    else if (/inner|subtle/.test(id)) p["line-color"] = /motorway/.test(id) ? c.major : c.road; // 高速公路淡黃，看得出主要的線
    else if (/^railway/.test(id)) p["line-color"] = /dashline/.test(id) ? c.land : c.rail;
    else if (id === "boundary_2") { p["line-color"] = c.border; p["line-width"] = ["interpolate", ["linear"], ["zoom"], 3, 1, 8, 1.6, 12, 2]; } // 國界：德國和奧地利的界線看得出來
    else if (/^boundary/.test(id)) { p["line-color"] = c.rail; }
    if (l.type === "symbol") {
      l.layout ||= {};
      if (l.layout["text-field"]) l.layout["text-field"] = latin;
      l.layout["text-font"] = ["Noto Sans Regular"];
      p["text-color"] = /city|country|town/.test(id) ? c.labelStrong : c.label;
      p["text-halo-color"] = c.halo;
      p["text-halo-width"] = 1.2;
      p["text-halo-blur"] = 0;
      if (/^label_(city|town)/.test(id)) l.layout["text-font"] = ["Noto Sans Bold"];
      // 小地方的名字只在放大後出現：整趟的地圖上只剩大城市，城市裡才看得到區和村子
      if (id === "label_town") l.minzoom = Math.max(l.minzoom || 0, 9);
      if (id === "water_name_point_label") l.maxzoom = 12; // 城市裡的噴泉、池塘名字不要
      if (id === "label_village") l.minzoom = Math.max(l.minzoom || 0, 12);
      if (id === "highway-name-major") { p["text-color"] = c.label; l.minzoom = 15; }
    }
  }
  return style;
}

let stylePromise;
const loadStyle = () => (stylePromise ||= fetch(STYLE_URL).then((r) => r.json()).then(restyle));

export async function createMap(el, { interactive = true, locate = false } = {}) {
  const style = await loadStyle();
  const map = new maplibregl.Map({
    container: el,
    style: structuredClone(style),
    center: [11.0775, 49.4521],
    zoom: 13,
    attributionControl: false,
    interactive,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    fadeDuration: 0,
    locale: { "GeolocateControl.FindMyLocation": "我在哪裡", "GeolocateControl.LocationNotAvailable": "拿不到現在的位置" },
    localIdeographFontFamily: '"PingFang TC", "Noto Sans TC", sans-serif', // 中文地名用系統字畫，不跟圖磚伺服器要字
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left"); // 右上角留給城市名牌
  // 寬的地圖上 MapLibre 會先把出處整條展開，收成右上角一個 i，按了才展開
  el.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"); // 加上去當下就收起來，不然載完才收會讓版面跳
  if (interactive) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  // 我在哪裡（藍點）：只有手機的版面看得到（trip.css）；瀏覽器只讓 https 的網頁用定位
  const geo = interactive && locate && isSecureContext ? new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, fitBoundsOptions: { maxZoom: 16 } }) : null;
  if (geo) map.addControl(geo, "bottom-right");
  // 圖磚還在載的時候標 aria-busy="true"，畫完（idle）拿掉：artifact shot、check、polish 會等它
  el.setAttribute("aria-busy", "true");
  map.on("dataloading", () => el.setAttribute("aria-busy", "true"));
  map.on("idle", () => el.setAttribute("aria-busy", "false"));
  // 拉遠（看得到好幾座城市）時是 is-far：城市名牌出現、飯店和編號收起來
  const far = () => el.classList.toggle("is-far", map.getZoom() < FAR_ZOOM);
  map.on("zoom", far);
  map.touchZoomRotate.disableRotation();
  await new Promise((ok) => (map.loaded() ? ok() : map.once("load", ok)));
  map.addSource("tp-route", { type: "geojson", data: emptyLines() });
  map.addLayer({ id: "tp-route-casing", type: "line", source: "tp-route", paint: { "line-color": "#ffffff", "line-width": ["case", ["==", ["get", "mode"], "train"], 7, 6], "line-opacity": 0.9 }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({
    id: "tp-route-train", type: "line", source: "tp-route", filter: ["==", ["get", "mode"], "train"], maxzoom: FAR_ZOOM + 1,
    paint: { "line-color": css("--ink", "#1c1b1a"), "line-width": 2.5 },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  // 這天要搭的車：訂好的和一日遊的火車、飛機（實線）；兩站之間搭車的段落（虛線）
  map.addLayer({
    id: "tp-route-ride", type: "line", source: "tp-route", filter: ["==", ["get", "mode"], "ride"],
    paint: { "line-color": css("--ink", "#1c1b1a"), "line-width": 3 },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addLayer({
    id: "tp-route-transit", type: "line", source: "tp-route", filter: ["==", ["get", "mode"], "transit"],
    paint: { "line-color": css("--ink-2", "#5b5650"), "line-width": 2.5, "line-dasharray": [2, 1.5] },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addLayer({
    id: "tp-route-walk", type: "line", source: "tp-route", filter: ["==", ["get", "mode"], "walk"],
    paint: { "line-color": css("--accent", "#b3261e"), "line-width": 3.5, "line-dasharray": [0.2, 1.8] },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  // 整趟所有的地點：圓點（類別色）、點擊範圍、名字
  const cat = (name, fb) => css(`--cat-${name}`, fb);
  const color = ["match", ["get", "cat"], "market", cat("market", "#c08326"), "sight", cat("sight", "#3b5878"), "german", cat("german", "#8a4a28"), "asian", cat("asian", "#23776b"), "cafe", cat("cafe", "#9a5378"), "dining", cat("dining", "#56663a"), "austrian", cat("austrian", "#8a4a28"), "#6f6a63"];
  const accent = css("--accent", "#b3261e"), like = css("--like", "#2f7a4b");
  map.addSource("tp-places", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
  map.addLayer({
    id: "tp-place-dot", type: "circle", source: "tp-places", minzoom: PLACE_ZOOM, filter: ["!", ["get", "pinned"]],
    paint: {
      "circle-color": color,
      "circle-radius": ["interpolate", ["linear"], ["zoom"], PLACE_ZOOM, 3, 13, 5.5, 16, 8],
      "circle-stroke-color": ["match", ["get", "interest"], "want", accent, "like", like, "#ffffff"],
      "circle-stroke-width": ["case", ["==", ["get", "interest"], "want"], 3, ["==", ["get", "interest"], "like"], 2.5, ["boolean", ["feature-state", "hover"], false], 3, 2],
      "circle-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, ["==", ["get", "interest"], "skip"], 0.35, 1],
      "circle-stroke-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, ["==", ["get", "interest"], "skip"], 0.35, 1],
    },
  });
  map.addLayer({
    id: "tp-place-label", type: "symbol", source: "tp-places", minzoom: LABEL_ZOOM, filter: ["!", ["get", "pinned"]],
    layout: {
      "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 12, "text-max-width": 30,
      "text-variable-anchor": ["top", "bottom", "right", "left"], "text-radial-offset": 0.8, "text-justify": "auto",
      "symbol-sort-key": ["get", "rank"], "text-optional": true,
    },
    paint: { "text-color": css("--ink-2", "#5b5752"), "text-halo-color": "#ffffff", "text-halo-width": 1.6, "text-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, ["==", ["get", "interest"], "skip"], 0.45, 1] },
  });
  // 這一頁的編號（一天的路線、城市的大重點）：也是圖層，名字和上面的地點名字一起互相讓開
  // City guide 的 Area：淡淡的一塊和名字（城市頁、讀本頁）
  map.addSource("tp-areas", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
  map.addLayer({ id: "tp-area-fill", type: "fill", source: "tp-areas", paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["boolean", ["feature-state", "on"], false], 0.18, 0.07] } });
  map.addLayer({ id: "tp-area-line", type: "line", source: "tp-areas", paint: { "line-color": ["get", "color"], "line-width": ["case", ["boolean", ["feature-state", "on"], false], 2.5, 1.2], "line-opacity": 0.6, "line-dasharray": [3, 2] } });
  map.addSource("tp-area-names", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "tp-area-name", type: "symbol", source: "tp-area-names", layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 13, "text-max-width": 8, "text-allow-overlap": false, "text-optional": true }, paint: { "text-color": ["get", "color"], "text-halo-color": "#ffffff", "text-halo-width": 2 } });
  // Map feature（城牆、河、城門）：城牆一直畫（城市頁、導覽頁、標記頁），河平常交給底圖，被點到（on）才描一層藍
  map.addSource("tp-features", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
  const fon = ["boolean", ["feature-state", "on"], false];
  map.addLayer({ id: "tp-feature-river", type: "line", source: "tp-features", filter: ["==", ["get", "kind"], "river"], paint: { "line-color": "#4f8fc9", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 5, 16, 14], "line-opacity": ["case", fon, 0.55, 0] }, layout: { "line-cap": "round", "line-join": "round" } });
  // 城牆在 OSM 是一兩百段會重疊的線：只用不透明的顏色（半透明疊起來會一團一團的）
  map.addLayer({ id: "tp-feature-wall-casing", type: "line", source: "tp-features", filter: ["==", ["get", "kind"], "wall"], paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 12, ["case", fon, 5, 0], 16, ["case", fon, 9, 0]] }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "tp-feature-wall", type: "line", source: "tp-features", filter: ["==", ["get", "kind"], "wall"], paint: { "line-color": ["case", fon, accent, "#8c6a50"], "line-width": ["interpolate", ["linear"], ["zoom"], 12, ["case", fon, 3, 1.5], 16, ["case", fon, 5, 2.2]], "line-opacity": ["case", fon, 1, 0.7] }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "tp-feature-gate", type: "circle", source: "tp-features", filter: ["==", ["get", "kind"], "gate"], minzoom: 13, paint: { "circle-radius": ["case", fon, 7, 4], "circle-color": "#7a5236", "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.5 } });
  // 區塊和城牆在地點的圓點和名字下面：不然城牆線會壓住地名
  for (const id of ["tp-area-fill", "tp-area-line", "tp-feature-river", "tp-feature-wall-casing", "tp-feature-wall", "tp-feature-gate"]) map.moveLayer(id, "tp-place-dot");
  map.addSource("tp-pin-leads", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "tp-pin-lead", type: "line", source: "tp-pin-leads", minzoom: FAR_ZOOM - 1, paint: { "line-color": css("--ink-2", "#5b5650"), "line-width": 1.2, "line-opacity": 0.7 } });
  map.addSource("tp-pins", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
  const hot = ["boolean", ["feature-state", "hover"], false];
  map.addLayer({
    id: "tp-pin-circle", type: "circle", source: "tp-pins", minzoom: FAR_ZOOM - 1,
    paint: {
      "circle-radius": ["+", ["case", ["get", "anchor"], 15, 12], ["case", hot, 3, 0]],
      "circle-color": ["case", ["get", "anchor"], accent, color],
      "circle-stroke-color": ["match", ["get", "interest"], "want", accent, "like", like, "#ffffff"],
      "circle-stroke-width": ["match", ["get", "interest"], "want", 3.5, "like", 3, 2.5],
      "circle-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, ["==", ["get", "interest"], "skip"], 0.4, 1],
      "circle-stroke-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, 1],
    },
  });
  // 看不見的方塊佔住編號圓的位置，地點的名字會讓開它
  map.addImage("tp-block", { width: 32, height: 32, data: new Uint8Array(32 * 32 * 4) });
  map.addLayer({ id: "tp-pin-block", type: "symbol", source: "tp-pins", minzoom: FAR_ZOOM - 1, layout: { "icon-image": "tp-block", "icon-size": ["case", ["get", "anchor"], 1, 0.8], "icon-allow-overlap": true, "icon-ignore-placement": false } });
  map.addLayer({
    id: "tp-pin-num", type: "symbol", source: "tp-pins", minzoom: FAR_ZOOM - 1,
    layout: { "text-field": ["to-string", ["get", "n"]], "text-font": ["Noto Sans Bold"], "text-size": ["case", ["get", "anchor"], 14, 12], "text-allow-overlap": true, "text-ignore-placement": true },
    paint: { "text-color": "#ffffff", "text-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, 1] },
  });
  // 編號的名字：放在哪一邊由 layoutPins 在畫面上算好（anchor、offset），這裡照畫；算不出位置的 label 是空的
  map.addLayer({
    id: "tp-pin-label", type: "symbol", source: "tp-pins", minzoom: FAR_ZOOM - 1,
    layout: { "text-field": ["get", "shown"], "text-font": ["Noto Sans Bold"], "text-size": 12.5, "text-max-width": 30, "text-anchor": ["get", "anchor_"], "text-offset": ["array", "number", 2, ["get", "offset"]], "text-justify": "auto", "text-allow-overlap": true, "text-ignore-placement": false },
    paint: { "text-color": ["case", hot, accent, css("--ink", "#1c1b1a")], "text-halo-color": "#ffffff", "text-halo-width": 1.8, "text-opacity": ["case", ["boolean", ["feature-state", "sel"], false], 0, 1] },
  });
  // 飯店、車站是畫在地圖上面的另一層（DOM），圖層的字看不到它們：在它們的位置放看不見的方塊，字會讓開
  map.addSource("tp-dom-blocks", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  // 選中地點的大 pin 和名牌也是 DOM：放一塊和它一樣大的看不見的方塊，底圖和地點的名字讓開它（見 select）
  map.addSource("tp-sel-block", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "tp-sel-block", type: "symbol", source: "tp-sel-block", layout: { "icon-image": "tp-sel-block", "icon-anchor": "bottom", "icon-allow-overlap": true, "icon-ignore-placement": false } });
  map.addLayer({ id: "tp-dom-block", type: "symbol", source: "tp-dom-blocks", layout: { "icon-image": "tp-block", "icon-size": 0.4, "icon-allow-overlap": true, "icon-ignore-placement": false } });
  const out = new TripMap(map);
  out.geo = geo;
  geo?.on("error", () => out.onLocateError?.());
  return out;
}

const PIN_LABELS = ["tp-pin-label"];
// 地圖上的名字：超過 9 個字時自己斷行，斷在「＋」、空白或中英文的交界，不讓 MapLibre 斷在詞中間（「童／話」「歷／史」）
export function labelLines(s) {
  if (!s || [...s].length <= 9) return s || "";
  const plus = s.indexOf("＋");
  if (plus > 0) return [s.slice(0, plus), s.slice(plus)].map(labelLines).join("\n");
  const sp = [...s.matchAll(/ /g)].map((m) => m.index);
  if (sp.length) { const mid = s.length / 2, i = sp.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0]; return `${s.slice(0, i)}\n${s.slice(i + 1)}`; }
  const m = /^([\u0000-\u024f]+?)([^\u0000-\u024f].*)$/.exec(s) || /^([^\u0000-\u024f]+?)([A-Za-z\u00c0-\u024f].*)$/.exec(s); // 德文的 äöü 算拉丁字母
  return m ? `${m[1].trim()}\n${m[2].trim()}` : s;
}
export const FAR_ZOOM = 10.5; // 比這遠：看整趟（城市名牌）；比這近：看一座城市（地點、飯店、編號）
const PLACE_ZOOM = 10.5; // 地點的圓點從這裡開始畫
const LABEL_ZOOM = 12.5; // 地點的名字從這裡開始寫（Kyle：點之前就想看到名字）

const emptyLines = () => ({ type: "FeatureCollection", features: [] });

// 兩點之間畫一條彎的弧線（火車路線用），中間點往右偏 dist 的 bend 倍
export function arc([x1, y1], [x2, y2], bend = 0.18, steps = 32) {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const cx = mx - dy * bend, cy = my + dx * bend;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([u * u * x1 + 2 * u * t * cx + t * t * x2, u * u * y1 + 2 * u * t * cy + t * t * y2]);
  }
  return pts;
}

class TripMap {
  constructor(map) {
    this.map = map;
    map.on("moveend", () => this.declutter());
    map.on("idle", () => this.declutter()); // 字型、圖磚、動畫都停下來之後再對一次
    document.fonts?.addEventListener?.("loadingdone", () => this.declutter()); // 字型晚到，名牌變寬
    map.on("zoomend", () => this.layoutPins());
    this.calm = false; // 手機：少寫字（setCalm）
    this.closeZoom = 0; // calm 時，從這裡開始算「放大了」：其他編號的名字、不在這一頁的地點、飯店的名字才出現
    map.on("zoom", () => this.markClose());
    map.on("moveend", () => this.layoutPins());
    this.markers = new Map(); // 這一頁的編號
    this.base = new Map(); // 整趟固定的：城市、小鎮、飯店
    this.onSelect = null;
    // 圖層上的地點：游標變手指、滑過變大、點了交給 app
    let hover = null;
    const setHover = (source, id) => { if (hover) map.setFeatureState(hover, { hover: false }); hover = id === null ? null : { source, id }; if (hover) map.setFeatureState(hover, { hover: true }); };
    for (const layer of ["tp-place-dot", "tp-place-label", "tp-pin-circle", ...PIN_LABELS]) {
      const src = layer.startsWith("tp-pin") ? "tp-pins" : "tp-places";
      map.on("mouseenter", layer, (e) => { map.getCanvas().style.cursor = "pointer"; setHover(src, e.features[0]?.id ?? null); });
      map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; setHover(src, null); });
    }
    // 一次點擊只開一個：同一點上疊著好幾層時，照編號圓、編號名字、地點圓點、地點名字的順序挑第一個（圓點周圍放寬 6px 好點）
    map.on("click", (e) => {
      // 圓：挑離點擊位置最近的那個（幾個地點疊在一起時不會開錯）；沒點到圓才看名字
      const box = [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
      const near = map.queryRenderedFeatures(box, { layers: ["tp-pin-circle", "tp-place-dot"] })
        .map((f) => { const q = map.project(f.geometry.coordinates); return { id: f.properties.id, d: Math.hypot(q.x - e.point.x, q.y - e.point.y) }; })
        .sort((a, b) => a.d - b.d)[0];
      const label = near ? null : map.queryRenderedFeatures(e.point, { layers: [...PIN_LABELS, "tp-place-label"] })[0];
      const id = near?.id || label?.properties.id;
      if (id) this.onSelect?.(id); else this.onEmpty?.();
    });
    map.getContainer().classList.toggle("is-far", map.getZoom() < FAR_ZOOM);
  }
  // 手機的地圖平常少寫字、少用顏色：編號只分主角和其他，底圖的小地名和路名晚一點才出現，搭車的虛線淡一點
  setCalm(v) {
    if (v === this.calm) return;
    this.calm = v;
    const m = this.map, zooms = { label_village: [12, 14.5], "highway-name-major": [15, 16.5], label_town: [9, 10] };
    for (const [id, [normal, calm]] of Object.entries(zooms)) if (m.getLayer(id)) m.setLayerZoomRange(id, v ? calm : normal, m.getLayer(id).maxzoom || 24);
    this.looks ||= Object.fromEntries(["circle-color", "circle-stroke-color", "circle-stroke-width"].map((k) => [k, m.getPaintProperty("tp-pin-circle", k)]));
    const plain = { "circle-color": ["case", ["==", ["to-string", ["get", "n"]], ""], this.looks["circle-color"], ["get", "anchor"], css("--accent", "#b3261e"), css("--ink", "#1c1b1a")], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 };
    for (const [k, x] of Object.entries(v ? plain : this.looks)) m.setPaintProperty("tp-pin-circle", k, x);
    m.setPaintProperty("tp-route-transit", "line-opacity", v ? 0.45 : 1);
    this.setCloseZoom(this.closeZoom);
  }
  setCloseZoom(z) {
    this.closeZoom = z;
    const m = this.map;
    m.setLayerZoomRange("tp-place-dot", this.calm ? z : PLACE_ZOOM, 24);
    m.setLayerZoomRange("tp-place-label", this.calm ? Math.max(z + 1, 16) : LABEL_ZOOM, 24); // 打開地點卡會放大到 15.5：那時旁邊的還是只有圓點
    this.markClose();
    this.layoutPins();
  }
  isClose() { return !this.calm || this.map.getZoom() >= this.closeZoom; }
  markClose() { this.map.getContainer().classList.toggle("is-calm", !this.isClose()); }
  // places: [{ id, lon, lat, name, cat, interest, rank, pinned }]
  setPlaces(places) {
    this.map.getSource("tp-places").setData({ type: "FeatureCollection", features: places.map((p) => ({ type: "Feature", id: p.id, properties: { id: p.id, name: labelLines(p.name), cat: p.cat, interest: p.interest || "", rank: p.rank ?? 99, pinned: !!p.pinned }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } })) });
  }
  setBase(pins) {
    for (const m of this.base.values()) m.remove();
    this.base.clear();
    for (const p of pins) this.base.set(p.id, this.marker(p));
    this.syncBlocks();
    this.declutter();
  }
  // pins: [{ id, lon, lat, kind: "photo"|"dot"|"base"|"city", cat, photo, label, sub }]
  // areas: [{ id, name, polygon: [[lon, lat]…], color }]
  setAreas(areas) {
    const poly = (a) => [...a.polygon, a.polygon[0]];
    this.map.getSource("tp-areas").setData({ type: "FeatureCollection", features: areas.map((a) => ({ type: "Feature", id: a.id, properties: { id: a.id, color: a.color }, geometry: { type: "Polygon", coordinates: [poly(a)] } })) });
    const mid = (a) => [a.polygon.reduce((x, p) => x + p[0], 0) / a.polygon.length, a.polygon.reduce((x, p) => x + p[1], 0) / a.polygon.length];
    this.map.getSource("tp-area-names").setData({ type: "FeatureCollection", features: areas.map((a) => ({ type: "Feature", properties: { name: a.name.replace(/（.*?）/g, ""), color: a.color }, geometry: { type: "Point", coordinates: mid(a) } })) });
    this.areaIds = areas.map((a) => a.id);
  }
  // 標出一或多塊（導覽的一張講到的區）；給 null 全部回到淡淡的
  showArea(ids) {
    const on = new Set([ids].flat().filter(Boolean));
    for (const a of this.areaIds || []) this.map.setFeatureState({ source: "tp-areas", id: a }, { on: on.has(a) });
  }
  // features: [{ id, kind: wall|river|gate, name, geometry }]
  setFeatures(features) {
    const key = features.map((f) => f.id).join("|");
    if (key !== this.featureKey) this.map.getSource("tp-features").setData({ type: "FeatureCollection", features: features.map((f) => ({ type: "Feature", id: f.id, properties: { id: f.id, kind: f.kind }, geometry: f.geometry })) });
    this.featureKey = key;
    this.featureIds = features.map((f) => f.id);
  }
  showFeatures(ids) {
    const on = new Set([ids].flat().filter(Boolean));
    for (const f of this.featureIds || []) this.map.setFeatureState({ source: "tp-features", id: f }, { on: on.has(f) });
  }
  // 這一頁的車站和機場（DOM marker，換頁就換）
  setMarks(pins) {
    for (const m of this.markers.values()) m.remove();
    this.markers.clear();
    for (const p of pins) { this.markers.get(p.id)?.remove(); this.markers.set(p.id, this.marker(p)); } // 同一個 id 兩次：留後面那個，前面的拿掉
    this.syncBlocks();
    this.declutter();
  }
  // pins: [{ id, lon, lat, n, cat, label, anchor, interest, named }]；named：手機上沒放大時也寫名字
  setPins(pins) {
    this.pins = new Set(pins.map((p) => p.id));
    this.pinNum = new Map(pins.filter((p) => p.n).map((p) => [p.id, p.n])); // 選中的是編號的一站：大 pin 的頭寫上號碼
    this.pinData = pins;
    this.layoutPins();
  }
  // 編號太近會疊在一起（老城裡兩站只隔幾十公尺）：在畫面上把太近的推開到剛好不疊，
  // 每次縮放完重算；推開的編號用一條細線連回真正的位置
  layoutPins() {
    const m = this.map, pins = this.pinData || [];
    const r = (p) => (p.anchor ? 15 : 12) + 2.5;
    const pts = pins.map((p) => { const q = m.project([p.lon, p.lat]); return { p, x: q.x, y: q.y, x0: q.x, y0: q.y }; });
    // 飯店和車站的圖示不動，編號讓開它們
    const fixed = this.domSpots().map((s) => { const q = m.project([s.lon, s.lat]); return { x: q.x, y: q.y, r: 15 }; });
    for (let it = 0; it < 40; it++) {
      let moved = false;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j];
        let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        const need = r(a.p) + r(b.p) + 1;
        if (d >= need) continue;
        if (d < 0.01) { dx = 1; dy = 0.3; d = Math.hypot(dx, dy); }
        const push = (need - d) / 2;
        a.x -= (dx / d) * push; a.y -= (dy / d) * push; b.x += (dx / d) * push; b.y += (dy / d) * push;
        moved = true;
      }
      for (const a of pts) for (const f of fixed) {
        let dx = a.x - f.x, dy = a.y - f.y, d = Math.hypot(dx, dy);
        const need = r(a.p) + f.r + 1;
        if (d >= need) continue;
        if (d < 0.01) { dx = 0.3; dy = -1; d = Math.hypot(dx, dy); }
        a.x += (dx / d) * (need - d); a.y += (dy / d) * (need - d);
        moved = true;
      }
      if (!moved) break;
    }
    // 名字的位置：照編號的順序，每個名字試八個方向，選第一個整個在看得到的範圍裡、
    // 不壓到任何編號圓、飯店車站和前面已經放好的名字的；都不行就不寫（滑過、選中時地點卡會說）
    const box = m.getContainer().getBoundingClientRect();
    const cover = parseFloat(getComputedStyle(m.getContainer()).getPropertyValue("--map-cover")) || 0, close = this.isClose();
    const W = box.width, H = box.height - cover;
    const textW = (s) => [...(s || "")].reduce((w, c) => w + (/[\u0000-\u024f]/.test(c) ? 7.2 : 12.5), 0);
    const hit = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
    // 飯店、車站（DOM）的圖示和看得到的名字，換成地圖容器裡的座標
    const domRects = [];
    for (const mk of [...this.base.values(), ...this.markers.values()]) {
      const el = mk.getElement();
      if (!/is-base|is-station/.test(el.className) || el.classList.contains("is-hidden") || getComputedStyle(el).display === "none") continue;
      for (const part of [el.firstElementChild, el.querySelector(".tp-pin-label")]) {
        if (!part || getComputedStyle(part).visibility === "hidden" || getComputedStyle(part).display === "none") continue;
        const b = part.getBoundingClientRect();
        if (b.width) domRects.push({ l: b.left - box.left, r: b.right - box.left, t: b.top - box.top, b: b.bottom - box.top });
      }
    }
    // 選中的大 pin 和它的名牌
    if (this.selPin) for (const part of this.selPin.getElement().querySelectorAll(".tp-selpin-name, .tp-selpin-mark")) { const b = part.getBoundingClientRect(); domRects.push({ l: b.left - box.left, r: b.right - box.left, t: b.top - box.top, b: b.bottom - box.top }); }
    const solid = [...pts.map((q) => ({ x: q.x, y: q.y, r: r(q.p) })), ...fixed].map((c) => ({ l: c.x - c.r, r: c.x + c.r, t: c.y - c.r, b: c.y + c.r })).concat(domRects);
    // 給 declutter：編號圓在畫面上的位置（飯店的名字要讓開它們）
    this.pinRects = pts.map((q) => ({ left: box.left + q.x - r(q.p), right: box.left + q.x + r(q.p), top: box.top + q.y - r(q.p), bottom: box.top + q.y + r(q.p) }));
    // 地點的名字（圖層）看不到 DOM：在飯店、車站的圖示和名字上鋪一格一格看不見的方塊
    const blocks = [];
    for (const rc of domRects) for (let y = rc.t + 6; y <= rc.b - 2; y += 12) for (let x = rc.l + 6; x <= rc.r - 2; x += 12) { const ll = m.unproject([x, y]); blocks.push({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [ll.lng, ll.lat] } }); }
    const edge = (x, y) => { const ll = m.unproject([x, y]); blocks.push({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [ll.lng, ll.lat] } }); };
    for (let x = 2; x <= W; x += 12) for (let y = H + 2; y <= H + Math.min(cover, 20) + 6; y += 12) edge(x, y);
    for (let y = 2; y <= H; y += 12) { edge(2, y); edge(W - 2, y); }
    m.getSource("tp-dom-blocks")?.setData({ type: "FeatureCollection", features: blocks });
    const taken = [];
    const SIDES = [["top", 0, 1], ["bottom", 0, -1], ["left", 1, 0], ["right", -1, 0], ["top-left", 0.75, 0.75], ["top-right", -0.75, 0.75], ["bottom-left", 0.75, -0.75], ["bottom-right", -0.75, -0.75]];
    for (const q of [...pts].sort((a, b) => (b.p.anchor ? 1 : 0) - (a.p.anchor ? 1 : 0) || a.p.n - b.p.n)) {
      const lines = labelLines(q.p.label).split("\n"), w = Math.max(...lines.map(textW)), h = lines.length * 15.5, near = r(q.p) + 3;
      q.anchor = null;
      if (!close && !q.p.named) continue;
      // 手機上主角的名字一定要寫：貼著圓的八個方向都放不下時，再往外移一點找
      for (const [anchor, sx, sy, d] of (this.calm && q.p.anchor ? [0, 14, 28, 42] : [0]).flatMap((more) => SIDES.map((x) => [...x, near + more]))) {
        const cx = q.x + sx * d + Math.sign(sx) * (w / 2), cy = q.y + sy * d + Math.sign(sy) * (h / 2);
        const rect = { l: cx - w / 2 - 2, r: cx + w / 2 + 2, t: cy - h / 2 - 1, b: cy + h / 2 + 1 };
        if (rect.l < 12 || rect.r > W - 12 || rect.t < 4 || rect.b > H - 4) continue;
        if (solid.some((s) => hit(rect, s)) || taken.some((s) => hit(rect, s))) continue;
        q.anchor = anchor; q.offset = [(sx * d) / 12.5, (sy * d) / 12.5];
        taken.push(rect);
        break;
      }
    }
    const at = (q) => { const ll = m.unproject([q.x, q.y]); return [ll.lng, ll.lat]; };
    this.map.getSource("tp-pins").setData({ type: "FeatureCollection", features: pts.map((q) => ({ type: "Feature", id: q.p.id, properties: { id: q.p.id, n: q.p.n, cat: q.p.cat || "", label: q.p.label, anchor: !!q.p.anchor, interest: q.p.interest || "", shown: q.anchor ? labelLines(q.p.label) : "", anchor_: q.anchor || "top", offset: q.offset || [0, 0] }, geometry: { type: "Point", coordinates: Math.hypot(q.x - q.x0, q.y - q.y0) > 0.5 ? at(q) : [q.p.lon, q.p.lat] } })) });
    this.map.getSource("tp-pin-leads")?.setData({ type: "FeatureCollection", features: pts.filter((q) => Math.hypot(q.x - q.x0, q.y - q.y0) > 4).map((q) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[q.p.lon, q.p.lat], at(q)] } })) });
  }
  // 畫面上看得到的飯店和車站（DOM marker）：編號讓開它們、圖層的字讓開它們
  domSpots() {
    const out = [];
    for (const [id, mk] of [...this.base, ...this.markers]) {
      const el = mk.getElement();
      if (!/is-base|is-station/.test(el.className) || el.classList.contains("is-hidden")) continue;
      const ll = mk.getLngLat();
      out.push({ id, lon: ll.lng, lat: ll.lat });
    }
    return out;
  }
  syncBlocks() {
    this.layoutPins();
  }
  // 這一頁要看的飯店：groups = [{ ids: [飯店…], label }]，同一組的只畫第一間、名字寫 label；不在任何一組的藏起來。null：全部照常
  showHotels(groups) {
    const first = new Map((groups || []).map((g) => [g.ids[0], g.label]));
    for (const [id, mk] of this.base) {
      const el = mk.getElement();
      if (!el.classList.contains("is-base")) continue;
      const hide = groups ? !first.has(id) : false;
      el.classList.toggle("is-hidden", hide);
      const lab = el.querySelector(".tp-pin-label");
      if (lab) { lab.dataset.name ||= lab.textContent; lab.textContent = first.get(id) || lab.dataset.name; }
      if (/\n/.test(first.get(id) || "")) el.dataset.checkIgnore = "frame:wrap 走路幾分鐘內的兩間飯店畫成一個，名字各寫一行"; else delete el.dataset.checkIgnore;
    }
    this.syncBlocks();
    this.layoutPins();
    this.declutter();
  }
  // 選中一段 Ride：它的線變紅變粗，其他的車程變淡；null 恢復
  highlightRide(id) {
    const m = this.map, accent = css("--accent", "#b3261e"), ink = css("--ink", "#1c1b1a");
    const on = ["==", ["get", "ride"], id || "__none__"];
    m.setPaintProperty("tp-route-ride", "line-color", id ? ["case", on, accent, ink] : ink);
    m.setPaintProperty("tp-route-ride", "line-width", id ? ["case", on, 5, 3] : 3);
    m.setPaintProperty("tp-route-ride", "line-opacity", id ? ["case", on, 1, 0.3] : 1);
  }
  marker(p) {
    {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `tp-pin is-${p.kind}${p.showLabel ? " is-labeled" : ""}${p.cls ? ` ${p.cls}` : ""}`; // 外框不用 tp-pin-<kind>，那是裡面那個圓的 class
      el.dataset.cat = p.cat || "";
      el.dataset.id = p.id;
      el.setAttribute("aria-label", p.label);
      if (p.kind === "photo") el.innerHTML = p.photo ? `<span class="tp-pin-photo"><img src="${p.photo}" alt="" loading="lazy" decoding="async"></span><span class="tp-pin-label">${p.label}</span>` : `<span class="tp-pin-photo is-empty" style="background: var(--c)">${p.glyph || ""}</span><span class="tp-pin-label">${p.label}</span>`;
      else if (p.kind === "stop") el.innerHTML = `<span class="tp-pin-stop">${p.n}</span><span class="tp-pin-label">${p.label}</span>`;
      else if (p.kind === "base") el.innerHTML = `<span class="tp-pin-base"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21V9l9-6 9 6v12h-6v-7H9v7z"/></svg></span><span class="tp-pin-label">${p.label}</span>`;
      else if (p.kind === "city") el.innerHTML = `<span class="tp-pin-city" style="--city:${p.color || ""}"><span class="tp-pin-nums">${(p.nums || []).map((n) => `<i>${n}</i>`).join("")}</span><span class="tp-pin-city-text"><b>${p.label}</b>${p.sub ? `<small>${p.sub}</small>` : ""}</span></span>`;
      else if (p.kind === "town") el.innerHTML = `<span class="tp-pin-town"></span><span class="tp-pin-label">${p.label}</span>`;
      else if (p.kind === "station") el.innerHTML = `<span class="tp-pin-station">${p.glyph || ""}</span><span class="tp-pin-label">${p.label}</span>`;
      else el.innerHTML = `<span class="tp-pin-dot"></span><span class="tp-pin-label">${p.label}</span>`;
      // 城市和小鎮：點了只把地圖飛過去，不換頁
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (p.bounds) this.map.fitBounds(p.bounds, { padding: 72, maxZoom: p.fly || 14, duration: 700 }); // 城市：框住它的大重點
        else if (p.fly) this.map.flyTo({ center: [p.lon, p.lat], zoom: p.fly, duration: 700 });
        else if (p.kind === "base" || p.kind === "station") this.focus([p.lon, p.lat], { zoom: 16 }); // 飯店、車站：地圖移過去放大
        else this.onSelect?.(p.id);
      });
      el.addEventListener("mouseenter", () => el.classList.add("is-hover"));
      el.addEventListener("mouseleave", () => el.classList.remove("is-hover"));
      return new maplibregl.Marker({ element: el, anchor: p.kind === "city" ? "left" : "center" }).setLngLat([p.lon, p.lat]).addTo(this.map);
    }
  }
  // 名字的碰撞：照 setPins 的順序（前面的優先）。每個 pin 的圓都要讓開；一個名字碰到別的 pin 的圓、或前面已經寫的名字，
  // 就先不寫（is-quiet：滑過、選中時照樣出現）
  declutter() {
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const els = [...this.markers.values(), ...this.base.values()].map((m) => m.getElement()).filter((el) => getComputedStyle(el).display !== "none" && !el.classList.contains("is-hidden"));
    const full = this.map.getContainer().getBoundingClientRect();
    // 手機上卡片蓋住地圖下面一塊（--map-cover）：那一塊不算看得到
    const cover = parseFloat(getComputedStyle(this.map.getContainer()).getPropertyValue("--map-cover")) || 0;
    const box = { left: full.left, right: full.right, top: full.top, bottom: full.bottom - cover };
    const bodies = [...els.map((el) => el.firstElementChild?.getBoundingClientRect()).filter(Boolean), ...(this.pinRects || [])];
    const labels = [];
    // 整個在地圖外面的名牌藏起來；城市名牌本身就是字，切到一點就整個藏起來
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const outside = r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom;
      const cut = r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom;
      el.classList.toggle("is-off", outside || (cut && el.classList.contains("is-city")));
    }
    for (const el of els) {
      el.classList.remove("is-quiet", "is-flip", "is-side-r", "is-side-l");
      const label = el.querySelector(".tp-pin-label");
      if (!label || getComputedStyle(label).display === "none") continue;
      const own = el.firstElementChild?.getBoundingClientRect();
      const out = (r) => r.left < box.left + 16 || r.right > box.right - 16 || r.top < box.top + 4 || r.bottom > box.bottom - 4; // 貼著地圖邊緣的名字也先不寫（留 16px，字放大一點也不會被切）
      const hit = (r) => bodies.some((b) => b !== own && overlap(r, b)) || labels.some((l) => overlap(r, l));
      let r = label.getBoundingClientRect();
      if (out(r) || hit(r)) {
        // 寫在下面不行：依序試上面、右邊、左邊
        for (const cls of ["is-flip", "is-side-r", "is-side-l"]) {
          el.classList.add(cls);
          const r2 = label.getBoundingClientRect();
          if (!out(r2) && !hit(r2)) { r = r2; break; }
          el.classList.remove(cls);
        }
      }
      el.classList.toggle("is-edge", out(r)); // 超出地圖邊緣：滑過、選中也不寫，寫了會被切掉
      if (out(r) || hit(r)) el.classList.add("is-quiet");
      else labels.push(r);
    }
  }
  // at：選中的地點在哪、叫什麼（{ lon, lat, label }）；給了就在那裡立一個大 pin，名字寫在 pin 上面
  select(id, at = null) {
    this.selPin?.remove();
    this.selPin = null;
    if (id && at && Number.isFinite(at.lon) && Number.isFinite(at.lat)) {
      const el = document.createElement("div");
      el.className = "tp-selpin";
      el.setAttribute("aria-hidden", "true");
      el.dataset.checkIgnore = "frame:overlap pin 尖端一圈一圈往外擴的圓本來就疊在 pin 上";
      const n = this.pinNum?.get(id);
      el.innerHTML = `<span class="tp-selpin-name"></span><svg class="tp-selpin-mark" viewBox="0 0 28 36" width="28" height="36"><path d="M14 35c-.7 0-1-.4-1.4-1C8.6 28 2 21 2 14a12 12 0 0 1 24 0c0 7-6.6 14-10.6 20-.4.6-.7 1-1.4 1Z"/>${n ? `<circle cx="14" cy="14" r="8.2"/><text x="14" y="18">${String(n).replace(/\D/g, "")}</text>` : `<circle cx="14" cy="14" r="4.6"/>`}</svg><i class="tp-selpin-pulse"></i>`;
      el.querySelector(".tp-selpin-name").textContent = at.label || "";
      this.selPin = new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([at.lon, at.lat]).addTo(this.map);
      const w = Math.ceil(el.offsetWidth) + 8, h = Math.ceil(el.offsetHeight) + 6;
      if (this.map.hasImage("tp-sel-block")) this.map.removeImage("tp-sel-block");
      this.map.addImage("tp-sel-block", { width: w, height: h, data: new Uint8Array(w * h * 4) });
    }
    this.map.getSource("tp-sel-block")?.setData({ type: "FeatureCollection", features: this.selPin ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [at.lon, at.lat] } }] : [] });
    if (this.selected) this.map.setFeatureState(this.selected, { hover: false, sel: false });
    this.selected = id ? { source: this.pins?.has(id) ? "tp-pins" : "tp-places", id } : null;
    if (this.selected) this.map.setFeatureState(this.selected, { hover: true, sel: !!this.selPin });
    for (const [pid, m] of this.markers) m.getElement().classList.toggle("is-selected", pid === id);
    const m = this.markers.get(id);
    if (m) {
      m.getElement().parentElement?.appendChild(m.getElement()); // 選中的放到最上層
    }
  }
  // 底圖上這些名字的城市標籤不畫（我們自己的 pin 已經標了）；給空陣列就全部恢復
  hidePlaceNames(names = []) {
    const key = names.join("|");
    if (key === this.hidden) return;
    this.hidden = key;
    // 換了篩選，字要重新排：排好之前標成還在畫，截圖和檢查會等它（不然會截到還沒藏掉的那一格）
    const el = this.map.getContainer();
    el.setAttribute("aria-busy", "true");
    this.map.once("idle", () => el.setAttribute("aria-busy", "false"));
    for (const id of ["label_city", "label_city_capital", "label_town"]) {
      if (!this.map.getLayer(id)) continue;
      this.base ||= {};
      if (!(id in this.base)) this.base[id] = this.map.getFilter(id);
      const own = this.base[id];
      const not = ["!", ["in", ["get", "name"], ["literal", names]]];
      this.map.setFilter(id, names.length ? (own ? ["all", own, not] : not) : own);
    }
  }
  // lines: [{ mode: "walk"|"train", coords: [[lon,lat],...] }]
  setRoute(lines) {
    this.map.getSource("tp-route").setData({ type: "FeatureCollection", features: lines.map((l) => ({ type: "Feature", properties: { mode: l.mode, ride: l.ride || "" }, geometry: { type: "LineString", coordinates: l.coords } })) });
  }
  fit(points, { padding = 64, maxZoom = 15.5, animate = false } = {}) {
    if (!points.length) return;
    const pad = typeof padding === "number" ? { top: padding, bottom: padding, left: padding, right: padding } : padding;
    this.map.stop();
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); // 清掉留下來的 padding（見 reveal）
    if (points.length === 1) { this.map.easeTo({ center: points[0], zoom: maxZoom, duration: animate ? 500 : 0, offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2] }); requestAnimationFrame(() => this.declutter()); return; }
    const b = new maplibregl.LngLatBounds(points[0], points[0]);
    for (const p of points) b.extend(p);
    this.map.fitBounds(b, { padding: pad, maxZoom, animate, duration: animate ? 500 : 0 });
    if (!animate) requestAnimationFrame(() => this.declutter()); // 名牌照框好的範圍重新決定誰寫名字（畫面外的不寫）
  }
  // 讓一個點出現在畫面裡（地點卡打開時）：已經看得到就不動，看不到才平移過去，不換縮放
  reveal(lonlat, { padding = 64 } = {}) {
    const pad = typeof padding === "number" ? { top: padding, bottom: padding, left: padding, right: padding } : padding;
    const pt = this.map.project(lonlat);
    const c = this.map.getContainer();
    const inside = pt.x > pad.left && pt.x < c.clientWidth - pad.right && pt.y > pad.top && pt.y < c.clientHeight - pad.bottom;
    // 用 offset 不用 padding：MapLibre 的 padding 會一直留在地圖上，之後每次框範圍都會多加一次邊距，地圖越縮越小
    if (!inside) this.map.easeTo({ center: lonlat, offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 400 });
  }
  // 地點卡打開時移到那個地點：放大到看得清楚的程度（已經更近就不拉遠），卡片蓋住的那一邊用 offset 讓開
  focus(lonlat, { padding = 64, zoom = 15.5 } = {}) {
    const pad = typeof padding === "number" ? { top: padding, bottom: padding, left: padding, right: padding } : padding;
    this.map.stop();
    this.map.easeTo({ center: lonlat, zoom: Math.max(this.map.getZoom(), zoom), offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 500 });
  }
  flyTo(lonlat, zoom) {
    this.map.easeTo({ center: lonlat, zoom: zoom ?? Math.max(this.map.getZoom(), 15), duration: 450 });
  }
  resize() { this.map.resize(); }
}
