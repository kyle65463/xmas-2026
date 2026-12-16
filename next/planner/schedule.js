// 一天的行程表（Schedule，見 ../model.md）：網站當場算，不存。
// 這裡只做機械的事：照 Route 和那天的 Ride 排出每一列，加上大概的時間，標出趕不上和關門。
// 要判斷的（buffer、幾點前出門、哪一段要搭車）都是 agent 寫在資料裡的，這裡照用。
//
// buildSchedule(x) 的 x：
//   route      照順序的 Place（有 id、city、lat、lon、dwellMin、minArrivalTime）
//   startAt    "09:30"：這天幾點從住的地方出門（Plan 的開始時間）
//   base       住的地方（飯店）：{ id, city, lat, lon, ... }
//   rides      這天的 Ride：訂好的（skeleton.rides）和一日遊的（plan.rides）
//   spot(id)   id → 有座標的東西：Place、飯店、Station、home
//   legOf(a,b) 兩個東西之間怎麼去：{ mode, min, text, approx }（agent 的 transitLegs 先，再來走路路線，最後直線估）
//   hours(p)   這天的營業時間：[[開, 關], …]（分鐘），休息是 []，不知道是 null
// 回傳 rows，每一列是下面其中一種：
//   { kind: "out", at, by, spot, note }               出門（by：幾點前一定要出門）
//   { kind: "leg", mode, min, text, approx, a, b }    兩列之間怎麼去
//   { kind: "place", p, n, at, until, notes }         一個 Place：幾點到、幾點走
//   { kind: "station", st, at, role, ride, seg, tz }  上車、換車、下車的站
//   { kind: "ride", ride, seg, min }                  坐在車上（飛機上）的那一段
//   { kind: "stay", spot, at, note, arrive, luggage, end }  住的地方：arrive 搭車到了（放行李、入住）、luggage 中途回去拿行李、end 一天結束回到；都沒有是中途回到
// 時間：station 列的 exact 是資料裡的車次時間，照原樣顯示；其他都是估的，顯示時取到 5 分鐘。

export const hm = (m) => (m == null ? "" : `${String(Math.floor((((m % 1440) + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`);
export const toMin = (s) => { const m = /(\d{1,2}):(\d{2})/.exec(s || ""); return m ? +m[1] * 60 + +m[2] : null; };
const round5 = (m) => Math.round(m / 5) * 5;
const floor5 = (m) => Math.floor(m / 5) * 5;
// 搭車的步驟要加上等車：資料寫了 wait 就用，沒寫的先算 5 分
const TRANSIT = new Set(["bus", "tram", "subway", "sbahn", "train", "coach", "ferry", "cablecar", "transit"]);
export const stepMin = (s) => (s.min || 0) + (s.wait ?? (TRANSIT.has(s.mode) ? 5 : 0));
const PICKUP = 10;    // 回飯店拿行李
const PLATFORM = 5;   // 到月台、找車廂
const dur = (m) => { const h = Math.floor(m / 60), mm = m % 60; return h ? `${h} 小時${mm ? ` ${mm} 分` : ""}` : `${mm} 分`; };

// 時區：Station 有寫 tz 就用；沒寫的照位置猜（英國在西經 2 度到東經 2 度、北緯 49 度以北）
export const tzOf = (st) => st?.tz || (st && st.lon < 1.9 && st.lat > 49.5 ? "Europe/London" : "Europe/Berlin");
export const offsetOf = (tz, date) => {
  try {
    const d = new Date(`${date}T12:00:00Z`);
    const s = d.toLocaleString("en-US", { timeZone: tz, hour12: false, hour: "2-digit", minute: "2-digit" });
    const [h, m] = s.split(":").map(Number);
    return ((h % 24) * 60 + m) - 12 * 60;
  } catch { return 0; }
};

const P_is = (s, list) => list.some((p) => p.id === s.id);
export function buildSchedule(x) {
  const { route, base, rides = [], spot, legOf, hours, date } = x;
  const rows = [];
  let n = 0;
  const homeTz = "Europe/Berlin";

  // 一段連續的 Place：從 from 出發、at 分鐘時離開 from
  function walkPlaces(places, from, at) {
    let prev = from, t = at;
    for (const p of places) {
      if (prev.id !== p.id) { // Way from 直接走到第一個地點時不用再走一段
        const leg = legOf(prev, p);
        rows.push({ kind: "leg", ...leg, a: prev, b: p });
        t += leg.min;
      }
      const notes = [];
      let arrive = t;
      const h = hours(p);
      if (h && !h.length) notes.push({ type: "warn", text: "這天休息" });
      // 訂了位的（needsBooking）：早到先等，晚到要標出來；沒訂位的 minArrivalTime 是幾點才開始
      if (p.minArrivalTime && toMin(p.minArrivalTime) > arrive) { notes.push({ type: "info", text: p.needsBooking ? `訂位 ${p.minArrivalTime}，早到先等一下` : `${p.minArrivalTime} 才開始，先等一下` }); arrive = toMin(p.minArrivalTime); }
      else if (p.minArrivalTime && p.needsBooking && arrive - toMin(p.minArrivalTime) >= 5) notes.push({ type: "warn", text: `訂位 ${p.minArrivalTime}，照這個順序會晚 ${round5(arrive - toMin(p.minArrivalTime))} 分到` });
      let close = null;
      if (h?.length) {
        const open = h.find(([a, b]) => b > arrive);
        if (!open) notes.push({ type: "warn", text: `到的時候已經關了（${hm(h[h.length - 1][1])} 關）` });
        else {
          if (open[0] > arrive) { notes.push({ type: "info", text: `${hm(open[0])} 才開，先等 ${open[0] - arrive} 分` }); arrive = open[0]; }
          close = open[1];
        }
      }
      const dwell = p.dwellMin || 60;
      let leave = arrive + dwell;
      if (close != null && leave > close) {
        const stay = round5(close) - round5(arrive); // 和畫面上兩個時間相減一樣
        if (stay < dwell * 0.7) notes.push({ type: "warn", text: `${hm(close)} 關，只待得了 ${stay} 分` });
        leave = Math.max(arrive, close);
      }
      rows.push({ kind: "place", p, n: ++n, at: arrive, until: leave, notes });
      prev = p; t = leave;
    }
    return { prev, t };
  }

  // 一段 Ride：Way to 的每一步、上車、換車、下車、Way from 的每一步
  // leaveAt：從 Way to 的起點出門的時間；回傳抵達 Way from 終點的時間
  function rideRows(r, leaveAt) {
    const st = (id) => spot(id) || { id, name: id };
    let t = leaveAt;
    for (const s of r.wayTo?.steps || []) { const m = stepMin(s); rows.push({ kind: "leg", mode: s.mode, min: m, wait: m - s.min, text: s.text, a: null, b: null }); t += m; }
    const first = r.segments[0];
    let dep = toMin(first.depart);
    let depExact = dep != null;
    // 沒訂的車：照 agent 建議的那班（要在開車前 PLATFORM 分到站）；趕不上就搭下一班（估的）
    if (!r.booked) {
      const spare = dep != null ? dep - PLATFORM - t : -1;
      if (spare < 0) { dep = t + 10; depExact = false; }
      else if (spare > 30) { const last = rows.findLast((y) => y.kind === "place"); if (last) last.notes.push({ type: "info", text: `${hm(floor5(dep - PLATFORM - (t - leaveAt)))} 前往車站就好，還有 ${dur(floor5(spare))} 可以多逛` }); }
    }
    let arrived = null;
    r.segments.forEach((seg, i) => {
      const from = st(seg.from), to = st(seg.to);
      const d0 = toMin(seg.depart), a0 = toMin(seg.arrive);
      const tzA = tzOf(from), tzB = tzOf(to);
      const len = a0 - d0 - (offsetOf(tzB, date) - offsetOf(tzA, date)); // 車上真正的分鐘
      const depart = r.booked ? d0 : i === 0 ? dep : t;
      const exact = r.booked || (i === 0 && depExact);
      rows.push({ kind: "station", st: from, at: depart, arrived, role: i === 0 ? "depart" : "change", ride: r, seg, tz: tzA !== homeTz ? tzA : null, approx: !exact, exact });
      rows.push({ kind: "ride", ride: r, seg, min: len });
      t = r.booked ? a0 : depart + len;
      arrived = t;
      if (i === r.segments.length - 1) rows.push({ kind: "station", st: to, at: t, role: "arrive", ride: r, seg, tz: tzB !== homeTz ? tzB : null, approx: !(r.booked || (i === 0 && depExact)), exact: r.booked || (i === 0 && depExact) });
      else {
        const next = r.segments[i + 1];
        if (r.booked) t = toMin(next.depart);
        else t += 10;
      }
    });
    const fromSteps = [...(r.wayFrom?.steps || [])];
    // 飛機：下飛機、過查驗、領行李。資料沒寫這一步就先算 30 分
    if (r.kind === "flight" && !fromSteps.some((s) => /行李|查驗|海關|入境/.test(s.text || ""))) fromSteps.unshift({ mode: "walk", min: 30, text: "下飛機、過護照查驗、領行李（大約）" });
    for (const s of fromSteps) { const m = stepMin(s); rows.push({ kind: "leg", mode: s.mode, min: m, wait: m - s.min, text: s.text, a: null, b: null }); t += m; }
    return t;
  }

  // 一天的最後：從最後一站回到住的地方
  function goHome(res, hotel) {
    if (!hotel || !res?.prev || res.prev.id === hotel.id || !rows.some((y) => y.kind === "place")) return;
    const leg = legOf(res.prev, hotel);
    rows.push({ kind: "leg", ...leg, a: res.prev, b: hotel });
    rows.push({ kind: "stay", spot: hotel, at: res.t + leg.min, end: true });
  }

  const startAt = toMin(x.startAt) ?? 9 * 60 + 30;
  const booked = rides.filter((r) => r.booked).sort((a, b) => toMin(a.segments[0].depart) - toMin(b.segments[0].depart));
  const loose = rides.filter((r) => !r.booked);

  if (booked.length) {
    const r = booked[0];
    const fromSpot = spot(r.wayTo?.from) || base;
    const depCity = fromSpot?.city ?? null;
    const before = depCity ? route.filter((p) => p.city === depCity) : [];
    const after = route.filter((p) => !before.includes(p));
    const leaveBy = toMin(r.wayTo?.leaveBy) ?? toMin(r.segments[0].depart) - 60;
    let backAt = null, outNote = r.wayTo?.before || "";
    if (before.length) {
      // 先在出發的城市逛，再回 Way to 的起點拿行李（PICKUP 分），最晚 leaveBy 出門
      rows.push({ kind: "out", at: startAt, spot: fromSpot, note: outNote }); // 退房、寄放行李是早上出門時的事
      outNote = "";
      let { prev, t } = walkPlaces(before, fromSpot, startAt);
      const back = legOf(prev, fromSpot);
      const last = rows.findLast((y) => y.kind === "place");
      const latest = floor5(leaveBy - PICKUP - back.min);
      if (last && t > latest) {
        // 車不等人：最後一站提早走
        last.until = Math.max(last.at, latest);
        last.notes.push({ type: "warn", text: `${hm(latest)} 就要離開，回飯店拿行李、${hm(leaveBy)} 出門才來得及` });
        t = last.until;
      }
      if (fromSpot && fromSpot.id !== prev.id) rows.push({ kind: "leg", ...back, a: prev, b: fromSpot });
      backAt = t + back.min;
      const slack = leaveBy - backAt;
      if (slack >= 25) {
        // 回到和出門差很多：分成兩列，中間的空檔講清楚
        rows.push({ kind: "stay", spot: fromSpot, at: backAt, luggage: true, note: `拿行李，離出門還有 ${dur(floor5(slack))}，可以在飯店休息或附近再逛一下` });
        backAt = null;
      }
    }
    // 回到住的地方拿行李和最晚出門差不多時是同一列：先寫幾點回到，再寫最晚幾點出門
    rows.push({ kind: "out", at: leaveBy, by: true, spot: fromSpot, backAt, note: outNote, ride: r });
    let t = rideRows(r, leaveBy);
    const toSpot = spot(r.wayFrom?.to);
    if (toSpot && toSpot.kind !== "place") rows.push({ kind: "stay", spot: toSpot, at: t, note: r.wayFrom?.luggage || "", arrive: true });
    if (after.length) {
      // 下午的開始時間在車到了之後才算數；早上的開始時間被車蓋過
      const s = startAt > toMin(r.segments[0].depart) ? Math.max(t, startAt) : t;
      if (s > t + 10) rows.push({ kind: "out", at: s, spot: toSpot || base });
      const res = walkPlaces(after, toSpot || base, s);
      if (toSpot && toSpot.kind === "hotel") goHome(res, toSpot);
    }
    return rows;
  }

  if (loose.length) {
    // 一日遊：飯店 → 去程 → 那座城市的 Place → 回程 → 回住的城市的 Place（晚餐）
    const [go, back] = loose;
    const there = route.filter((p) => p.city !== base?.city);
    const home = route.filter((p) => p.city === base?.city);
    const leave = toMin(go.wayTo?.leaveBy) ?? startAt;
    rows.push({ kind: "out", at: leave, spot: base, ride: go });
    let t = rideRows(go, leave);
    const firstSpot = spot(go.wayFrom?.to);
    let res = { prev: firstSpot && firstSpot.kind !== "place" ? firstSpot : spot(go.segments.at(-1).to) || base, t };
    res = walkPlaces(there, res.prev, res.t);
    if (back) {
      const from = spot(back.wayTo?.from);
      if (from && res.prev.id !== from.id) { const l = legOf(res.prev, from); rows.push({ kind: "leg", ...l, a: res.prev, b: from }); res.t += l.min; }
      t = rideRows(back, res.t);
      const end = spot(back.wayFrom?.to);
      if (end && end.kind === "hotel") rows.push({ kind: "stay", spot: end, at: t });
      if (home.length) goHome(walkPlaces(home, end && (end.kind === "hotel" || P_is(end, home)) ? end : spot(back.segments.at(-1).to) || base, t), base);
    }
    return rows;
  }

  rows.push({ kind: "out", at: startAt, spot: base });
  goHome(walkPlaces(route, base, startAt), base);
  return rows;
}

// 顯示的時間：算出來的都是估的，取到 5 分鐘
export const showAt = (m) => hm(round5(m));
