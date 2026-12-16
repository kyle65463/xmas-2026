
// 沒有本機 artifact server 時的 artifact.db：起始值是匯出當時的標記，改動只存在這個瀏覽器
(() => {
  const SEED = {"urgentDone": {}, "scenarioChoices": {"dec_1225": "opt_tegernsee", "dec_1220": "opt_regensburg", "dec_1222": "opt_nordkette", "dec_1226": "opt_herrenchiemsee"}, "interest": {"nue_kaiserburg": "want", "nue_market": "want", "nue_frauenkirche_brunnen": "want", "nue_durer_weissgerber": "want", "nue_lorenzkirche": "maybe", "nue_memorium": "want", "nue_dokuzentrum": "want", "nue_felsengaenge": "maybe", "nue_gnm": "maybe", "nue_sip_kumo": "maybe", "nue_kumo": "want", "nue_zamzam": "skip"}, "routes": {}}, KEY = "trip-state-v1";
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const MAPS = ["urgentDone", "scenarioChoices", "interest", "notes", "routes"];
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  // 每一項記自己改成什麼（v）和當時的起始值（b）；起始值後來換了，那一項就不套用
  const current = () => {
    const out = clone(SEED), mine = read();
    for (const m of MAPS) {
      out[m] ||= {};
      for (const [k, { v, b }] of Object.entries(mine[m] || {})) {
        if (!same(b, SEED[m]?.[k] ?? null)) continue;
        if (v === null) delete out[m][k]; else out[m][k] = v;
      }
    }
    return out;
  };
  const write = (state) => {
    const mine = {};
    for (const m of MAPS) for (const k of new Set([...Object.keys(SEED[m] || {}), ...Object.keys(state[m] || {})])) {
      const v = state[m]?.[k] ?? null, b = SEED[m]?.[k] ?? null;
      if (!same(v, b)) (mine[m] ||= {})[k] = { v, b };
    }
    try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch {}
  };
  const isState = (path) => path === "trip_state/current";
  window.artifact = { db: {
    doc: (path) => ({ get: async () => (isState(path) ? current() : null), set: async (v) => { if (isState(path)) write(v); } }),
    collection: () => ({ get: async () => ({}), onChange: () => {} }),
  } };
  // 資料檔每次都問伺服器有沒有新版（沒變就回 304），推新版之後重新整理就看得到
  const raw = window.fetch.bind(window);
  window.fetch = (url, opt) => raw(url, typeof url === "string" && /^(\.\.\/)?assets\/.*\.json$/.test(url) ? { cache: "no-cache", ...opt } : opt);
})();

// 離線：第一次開好之後在背景把整趟存進手機（sw.js）；navigator.storage.persist 請瀏覽器不要自己清掉
if ("serviceWorker" in navigator) addEventListener("load", async () => {
  try {
    await navigator.serviceWorker.register("sw.js");
    const reg = await navigator.serviceWorker.ready;
    navigator.storage?.persist?.();
    setTimeout(() => reg.active?.postMessage("save-photos"), 4000);
  } catch {}
});
