// 手機上的 Sheet（model.md 的「Sheet」）：從畫面底下拉上來的一張，停在三段高度 peek（收到最低）、half（一半）、full（拉到頂），
// 或 hidden（滑到畫面外）。面板和地點卡各是一張，行為一樣。
// 元素是 position: fixed、高度到頂列下緣，用 translateY 決定露出多少；自己就是捲動的容器，內容的捲動位置在三段之間都留著。
// 手勢：full 而且內容不在最上面時照平常捲；其他時候直的拖動整張，橫的（照片、篩選）留給裡面的東西；
//       從 half 往上拖過頂，多出來的接著捲內容；放手照位置和速度停在最近的一段。
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)", MS = 320;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// heights()：{ peek, half }，露出的高度（px）；onMove(露出的高度, 有沒有動畫)：每次位置變了；onSettle(段, 誰動的)：停下來
// canClose：從 peek 再往下拖就關掉（onClose）
export function createSheet(el, { heights, onMove, onSettle, onClose, canClose = false }) {
  let at = "hidden", on = false, shown = 0, saved = 0, timer = 0;
  const H = () => el.offsetHeight;
  const heightOf = (d) => (d === "full" ? H() : d === "hidden" ? 0 : Math.min(H(), Math.round(heights()[d])));
  const place = (h, animate) => {
    shown = h;
    el.style.transition = animate && !still() ? `transform ${MS}ms ${EASE}` : "none";
    el.style.transform = `translate3d(0, ${H() - h}px, 0)`;
    onMove?.(h, animate && !still());
  };
  // by："user" 是手勢或點把手，其他是程式
  function show(d, { animate = true, by = "app" } = {}) {
    if (!on) { at = d; return; }
    const was = at;
    // 收到最低時露出的是開頭那一段：捲到哪先記著，再拉起來時還原
    if (d === "peek" && was !== "peek") { saved = el.scrollTop; el.scrollTop = 0; }
    if (was === "peek" && d !== "peek" && d !== "hidden" && saved) { el.scrollTop = saved; saved = 0; }
    at = d;
    el.dataset.detent = d;
    el.inert = d === "hidden";
    el.style.scrollPaddingBottom = `${H() - heightOf(d)}px`; // 捲到某一項時停在看得到的地方，不停在畫面外那一截
    place(heightOf(d), animate);
    clearTimeout(timer);
    timer = setTimeout(() => onSettle?.(d, was, by), animate && !still() ? MS : 0);
  }
  function enable(v) {
    if (v === on) return;
    on = v;
    if (v) show(at, { animate: false });
    else { clearTimeout(timer); el.style.transition = el.style.transform = el.style.scrollPaddingBottom = ""; el.inert = false; delete el.dataset.detent; }
  }
  // 內容換成新的一頁：從頭開始
  const reset = () => { saved = 0; };

  let g = null; // 進行中的手勢
  el.addEventListener("touchstart", (ev) => {
    g = null;
    if (!on || ev.touches.length > 1 || ev.target.closest(".tp-s-grip, textarea, input, .is-chosen")) return;
    const t = ev.touches[0];
    g = { x: t.clientX, y: t.clientY, head: !!ev.target.closest(".tp-sheet-head"), mode: "", track: [[ev.timeStamp, t.clientY]] };
  }, { passive: true });
  el.addEventListener("touchmove", (ev) => {
    if (!g || g.mode === "native" || ev.touches.length > 1) return;
    const t = ev.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.mode) {
      // 長按後拖的地點小卡（Sortable 已經選中它）不歸這裡管
      if (el.querySelector(".is-chosen")) { g.mode = "native"; return; }
      const ours = at !== "full" || g.head || (el.scrollTop <= 0 && dy > 0);
      // iOS 只看第一下：第一個 touchmove 沒擋，後面就變成它自己的捲動
      if (Math.hypot(dx, dy) < 6) { if (ours && Math.abs(dy) >= Math.abs(dx)) ev.preventDefault(); return; }
      const sideways = Math.abs(dx) > Math.abs(dy);
      const scrolls = at === "full" && !g.head && (dy < 0 || el.scrollTop > 0);
      if (sideways || scrolls || !ev.cancelable) { g.mode = "native"; return; }
      g.mode = "drag";
      g.y = t.clientY; // 從認出方向的那一點開始算，不會跳一下
      g.from = H() - new DOMMatrixReadOnly(getComputedStyle(el).transform).m42; // 動畫到一半也抓得住
      g.top = el.scrollTop;
      if (at === "peek" && saved) { el.scrollTop = g.top = saved; saved = 0; }
      clearTimeout(timer);
    }
    ev.preventDefault();
    const want = g.from - (t.clientY - g.y), max = H();
    place(Math.min(max, want), false);
    if (!g.head) el.scrollTop = g.top + Math.max(0, want - max);
    g.track.push([ev.timeStamp, t.clientY]);
    if (g.track.length > 6) g.track.shift();
  }, { passive: false });
  const end = (ev) => {
    const was = g;
    g = null;
    if (was?.mode !== "drag") return;
    const recent = was.track.filter(([t]) => ev.timeStamp - t < 120), a = recent[0], b = recent.at(-1);
    const v = a && b && b[0] > a[0] ? (a[1] - b[1]) / (b[0] - a[0]) : 0; // px/ms，往上是正的
    const opts = [...(canClose ? ["hidden"] : []), "peek", "half", "full"].map((d) => [d, heightOf(d)]);
    const near = (h) => opts.reduce((p, q) => (Math.abs(q[1] - h) < Math.abs(p[1] - h) ? q : p))[0];
    let to = near(shown);
    // 甩一下：往那個方向換一段；已經拖過那一段 60px 以上，就再過去一段
    if (Math.abs(v) > 0.35) {
      const dir = Math.sign(v), past = opts.filter(([, h]) => (h - was.from) * dir > 20 && (shown - h) * dir < 60).sort((p, q) => (p[1] - q[1]) * dir);
      to = past[0]?.[0] || near(dir > 0 ? Infinity : 0);
    }
    if (to === "hidden") onClose?.();
    else show(to, { by: "user" });
  };
  el.addEventListener("touchend", end, { passive: true });
  el.addEventListener("touchcancel", end, { passive: true });
  // 點把手換一段；收到最低時點標題那一塊就拉起來
  el.addEventListener("click", (ev) => {
    if (!on) return;
    const grip = ev.target.closest(".tp-sheet-grip");
    if (grip) show(at === "half" ? "full" : "half", { by: "user" });
    else if (at === "peek" && ev.target.closest(".tp-sheet-head") && !ev.target.closest("a, button")) show("half", { by: "user" });
  });
  el.addEventListener("focusin", (ev) => { if (on && at !== "full" && ev.target.matches("textarea, input")) show("full"); });
  addEventListener("resize", () => { if (on && !g) place(heightOf(at), false); });

  return { el, show, enable, reset, get at() { return at; }, get on() { return on; }, height: (d = at) => heightOf(d), refresh: () => { if (on && !g) place(heightOf(at), false); } };
}
