/* 海外雷達 · 設計：王崇禮
   讀取 data/*.json 並顯示。純前端，無外部套件。 */
"use strict";

const S = {
  data: null, bySym: {}, themeOf: {}, tab: "today", market: "ALL",
  rank: "hot", fcnSort: "chg1d", todayMkt: "US", dca: null, dcaKind: "div", dcaSort: "score", dcaAmt: 10000, flowDay: 0, flowDays: 0, playing: null, range: 120,
  watch: JSON.parse(localStorage.getItem("watch") || "[]"),
  current: null, history: null,
};
const MK = { US: "美股", JP: "日股", HK: "港股" };
const TZ = { US: "America/New_York", JP: "Asia/Tokyo", HK: "Asia/Hong_Kong" };
const HOURS = { US: [930, 1600], JP: [900, 1530], HK: [930, 1610] };
/** 該市場此刻是否在交易時段，且資料日期就是今天 → 盤中價；否則為收盤價 */
function intraday(date, m) {
  const now = new Date(), tz = TZ[m];
  if (date !== now.toLocaleDateString("sv", { timeZone: tz })) return false;
  const hm = +now.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).replace(":", "");
  return hm >= HOURS[m][0] && hm < HOURS[m][1];
}
const $ = (s) => document.querySelector(s);

/* ---------- 格式化 ---------- */
const cls = (x) => (x == null || isNaN(x) ? "flat" : x > 0 ? "up" : x < 0 ? "down" : "flat");
const pct = (x, d = 1) => (x == null || isNaN(x) ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(d)}%`);
/** 由現價與漲跌% 反推漲跌點數（價格越大小數越少） */
function pts(price, p) {
  if (price == null || p == null || isNaN(price) || isNaN(p)) return "";
  const d = price - price / (1 + p / 100), a = Math.abs(price);
  const v = d.toFixed(a >= 1000 ? 1 : a >= 10 ? 2 : 3);
  return (d > 0 ? "+" : "") + (Math.abs(d) >= 1000 ? Number(v).toLocaleString("zh-TW", { maximumFractionDigits: 1 }) : v);
}
const ratio = (x, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
const num = (x, d = 2) => (x == null || isNaN(x) ? "—" : x.toLocaleString("zh-TW", { maximumFractionDigits: x >= 1000 ? 0 : d, minimumFractionDigits: x >= 1000 ? 0 : Math.min(d, 2) }));
function big(x) {
  if (x == null || isNaN(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e12) return (x / 1e12).toFixed(2) + " 兆";
  if (a >= 1e8) return (x / 1e8).toFixed(1) + " 億";
  if (a >= 1e4) return (x / 1e4).toFixed(1) + " 萬";
  return num(x, 0);
}
/** 資金流（百萬美元）→「+12.3億」 */
function usd(m) {
  if (m == null || isNaN(m)) return "—";
  const v = m / 100, a = Math.abs(v);
  const s = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
  return (v > 0 ? "+" : "") + s + "億";
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const viewCls = (v) => (v.includes("多") ? "bull" : v.includes("空") ? "bear" : "neu");
const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
const avg = (rows, k) => { const v = rows.map((r) => r[k]).filter((x) => x != null && !isNaN(x)); return v.length ? sum(v) / v.length : null; };
const md = (d) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : "");
function toast(t) { const el = $("#toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 1800); }

function spark(arr, w = 60, h = 24) {
  if (!arr || arr.length < 2) return "";
  const min = Math.min(...arr), max = Math.max(...arr), r = max - min || 1;
  const pts = arr.map((v, i) => `${((i / (arr.length - 1)) * w).toFixed(1)},${(h - ((v - min) / r) * (h - 2) - 1).toFixed(1)}`).join(" ");
  const col = arr[arr.length - 1] >= arr[0] ? "var(--up)" : "var(--down)";
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${col}" stroke-width="1.5" points="${pts}"/></svg>`;
}
function rangeBar(s) {
  if (s.high52 == null || s.low52 == null || s.high52 === s.low52) return "";
  const p = Math.max(0, Math.min(100, ((s.price - s.low52) / (s.high52 - s.low52)) * 100));
  return `<div class="range"><i style="left:${p}%"></i></div>`;
}

/* ---------- 資料 ---------- */
async function load() {
  try {
    const r = await fetch("data/market.json", { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    S.data = await r.json();
    [S.chains, S.segments] = await Promise.all(["chains", "segments"].map((n) => fetch(`data/${n}.json`, { cache: "no-cache" }).then((x) => (x.ok ? x.json() : null)).catch(() => null)));
  } catch (e) {
    $("#view").innerHTML = `<p class="loading">資料載入失敗，請稍後再試。<br><small>${esc(e)}</small></p>`;
    return;
  }
  S.data.stocks.forEach((s) => (S.bySym[s.symbol] = s));
  S.data.themes.forEach((t) => t.members.forEach((m) => (S.themeOf[m] = S.themeOf[m] || []).push(t.name)));
  // 舊版曾把 FCN 一次加入自選；FCN 已改為獨立分頁，這裡把那批移除一次
  if (!localStorage.getItem("migrated_v2")) {
    const fcn = new Set(S.data.stocks.filter((s) => s.fcn).map((s) => s.symbol));
    if (fcn.size && [...fcn].every((x) => S.watch.includes(x))) S.watch = S.watch.filter((x) => !fcn.has(x));
    localStorage.setItem("watch", JSON.stringify(S.watch));
    localStorage.setItem("migrated_v2", "1");
  }
  const t = new Date(S.data.updated);
  $("#updated").textContent = `更新 ${t.toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`;
  const tk = ["^GSPC", "^IXIC", "^SOX", "^N225", "^HSI", "HSTECH.HK", "^VIX", "JPY=X"];
  const ib = Object.fromEntries(S.data.indices.map((i) => [i.symbol, i]));
  $("#ticker").innerHTML = tk.filter((k) => ib[k]).map((k) => `<span><b>${esc(ib[k].name.replace(" 恐慌指數", ""))}</b><span class="${cls(ib[k].chg1d)}">${pct(ib[k].chg1d, 2)}</span></span>`).join("");
  const lens = S.data.stocks.filter((s) => s.flows).map((s) => s.flows.length - 6);
  S.flowDays = lens.length ? Math.max(0, Math.min(15, ...lens)) : 0;
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash === "about") openAbout();
  else if (hash.startsWith("s/")) openStock(hash.slice(2));
  else if (hash.startsWith("d/")) { S.tab = "dca"; loadDca().then(() => S.dca && openDca(hash.slice(2))); }
  else if (hash.startsWith("t/")) { const [n, mk] = hash.slice(2).split("/"); openTheme(n, mk || "ALL"); }
  render();
  whatsNew();
  eventPopup();
}

/* ---------- 版本更新公告：每個版本只跳一次 ---------- */
const APP_VERSION = "2026.12.26";
// 只放「這一版」的新功能；每次改版整段換掉，不累加
const CHANGELOG = [
  ["🏢", "個股頁加上主營業務佔比", "美股個股名稱下方顯示營收佔比最高的兩項業務，數字取自公司向美國證管會申報的最新年報。"],
];
function whatsNew() {
  if (localStorage.getItem("seenVersion") === APP_VERSION) return;
  const el = document.createElement("div");
  el.className = "whatsnew";
  el.innerHTML = `<div class="wn-card" role="dialog" aria-label="版本更新">
    <div class="wn-tag">版本更新 ${APP_VERSION}</div><h2>海外雷達 有新功能！</h2>
    <div class="wn-list">${CHANGELOG.map(([i, t, d]) => `<div class="wn-item"><span>${i}</span><div><b>${t}</b><p>${d}</p></div></div>`).join("")}</div>
    <button class="wn-ok">知道了</button></div>`;
  document.body.appendChild(el);
  el.querySelector(".wn-ok").onclick = () => { localStorage.setItem("seenVersion", APP_VERSION); el.remove(); };
}

/* ---------- 活動圖卡：活動期間每天第一次打開跳一次，今日頁有固定入口 ---------- */
const EVENT = { id: "cny2027", start: "20261231", end: "20270228", title: "【羊羊得億】春節海外股票交易喜羊羊" };
const EVENT_HTML = `<div class="ev-period">計算期間 116/1/1～116/2/28 累積交易（新台幣）</div>
  <div class="ev-tier"><div class="ev-h">第一重　羊帆啟航抽紅包</div>
    <p>每滿等值 <b>NT$66 萬</b>，獲一次抽獎機會</p>
    <p>使用華南e指沖：交易金額以 <b>2 倍</b>計算</p>
    <p class="ev-boost">2/2～2/10 台股休市期間加碼：交易金額以 <b>2 倍</b>計算，使用華南e指沖以 <b>4 倍</b>計算</p>
    <p class="ev-prize">全國電子禮券（或等值商品）NT$88,000×1 名、NT$20,000×2 名、NT$10,000×5 名、NT$2,000×10 名</p>
    <small>每 ID 限中獎一次</small></div>
  <div class="ev-tier"><div class="ev-h">第二重　羊年大發全配大禮包</div>
    <p>每滿等值 <b>NT$300 萬</b>，獲一次抽獎機會</p>
    <p>使用華南e指沖：交易金額以 <b>1.5 倍</b>計算</p>
    <p class="ev-prize">iPad mini（512GB、奈米紋理玻璃、WiFi＋行動網路款）＋Apple Pencil Pro＋聰穎雙面夾，總價值 NT$48,880（或等值商品／禮券）×5 名</p>
    <small>每 ID 限中獎一次</small></div>
  <div class="ev-tier"><div class="ev-h">第三重　e指沖達人滿額送</div>
    <p>華南e指沖累積交易滿等值 <b>NT$1 億</b>，即獲贈禮券</p>
    <p class="ev-prize">全國電子禮券（或等值商品）NT$10,000，不限名額</p>
    <small>每 ID 限領一次</small></div>
  <div class="ev-note">以上為重點整理，實際活動辦法以官方公告為準。</div>`;
const tpeToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
const eventOn = () => { const d = tpeToday(); return d >= EVENT.start && d <= EVENT.end; };
function showEvent(byUser) {
  if (document.querySelector(".whatsnew")) { if (!byUser) return setTimeout(() => showEvent(false), 600); }
  const el = document.createElement("div");
  el.className = "whatsnew ev";
  el.innerHTML = `<div class="ev-card" role="dialog" aria-label="${EVENT.title}">
    <div class="ev-title">🧧 ${EVENT.title}</div><div class="ev-body">${EVENT_HTML}</div>
    <div class="ev-hint">活動期間可隨時在「今日」頁上方點開</div>
    <button class="wn-ok">知道了</button></div>`;
  document.body.appendChild(el);
  el.querySelector(".wn-ok").onclick = () => el.remove();
  el.onclick = (e) => { if (e.target === el) el.remove(); };
}
function eventPopup() {
  if (!eventOn() || localStorage.getItem("evDay") === tpeToday()) return;
  localStorage.setItem("evDay", tpeToday());
  showEvent(false);
}
const eventChip = () => (eventOn() ? `<div class="ev-chip" data-act="event">🧧 ${EVENT.title}<u>查看活動</u></div>` : "");

const inMkt = (s, mkt = S.market) => mkt === "ALL" || s.market === mkt;
const stocksIn = (mkt = S.market) => S.data.stocks.filter((s) => inMkt(s, mkt));

function stockRow(s, extra = "", rank = null) {
  if (!s) return "";
  const tags = (s.hotScore >= 80 ? `<span class="tag hot">熱</span>` : "") + (s.fcn ? `<span class="tag fcn">FCN</span>` : "");
  return `<div class="row" data-sym="${esc(s.symbol)}">
    ${rank != null ? `<div class="rk">${rank}</div>` : ""}
    <div class="nm"><b>${esc(s.name)}${tags}</b><span>${esc(s.symbol)} · ${MK[s.market]}</span></div>
    ${rank == null ? spark(s.spark) : ""}
    <div class="px"><b class="num">${num(s.price)}</b><span class="${cls(s.chg1d)}"><small class="pt">${pts(s.price, s.chg1d)}</small>${pct(s.chg1d, 2)}</span></div>
    ${extra ? `<div class="ex">${extra}</div>` : ""}
  </div>`;
}
const chips = (key, cur, opts) => `<div class="chips" data-chips="${key}" style="margin:2px 0 8px">${opts.map(([v, l]) => `<button data-v="${v}" class="${cur === v ? "on" : ""}">${l}</button>`).join("")}</div>`;

/* ---------- 題材資金（offset = 往回幾個交易日，用於回放） ---------- */
const NOT_THEME = new Set(["大盤 ETF"]); // ETF 成交金額過大，會壓縮其他題材，不列入資金輪動
function themeFlows(offset = 0, mkt = S.market) {
  return S.data.themes.filter((t) => !NOT_THEME.has(t.name)).map((t) => {
    const mem = t.members.map((m) => S.bySym[m]).filter((s) => s && inMkt(s, mkt));
    const withF = mem.filter((s) => s.flows && s.flows.length > offset + 5);
    if (!withF.length) return null;
    const at = (s, k) => s.flows[s.flows.length - 1 - offset - k] || 0;
    const f1 = sum(withF.map((s) => at(s, 0)));
    const f5 = sum(withF.map((s) => [0, 1, 2, 3, 4].reduce((a, k) => a + at(s, k), 0)));
    const prev5 = sum(withF.map((s) => [1, 2, 3, 4, 5].reduce((a, k) => a + at(s, k), 0))) / 5;
    const accel = f1 - prev5;
    const quad = f5 >= 0 ? (accel >= 0 ? "q1" : "q2") : (accel >= 0 ? "q3" : "q4");
    return { name: t.name, mem, f1, f5, accel, turn: sum(withF.map((s) => s.turnover5 || 0)), quad,
      chg1d: avg(mem, "chg1d"), chg5d: avg(mem, "chg5d"),
      up: mem.filter((s) => (s.chg1d || 0) > 0).length,
      lead: [...withF].sort((a, b) => sum(b.flows.slice(-5)) - sum(a.flows.slice(-5)))[0] };
  }).filter(Boolean);
}
const QUAD = {
  q1: { n: "加速流入", c: "#ff4d5e" }, q2: { n: "流入放緩", c: "#fbbf24" },
  q3: { n: "流出放緩", c: "#94a3b8" }, q4: { n: "加速流出", c: "#22c55e" },
};

/* ---------- 今日 ---------- */
function marketSentiment(m) {
  const rows = S.data.stocks.filter((s) => s.market === m);
  const n = rows.length || 1, mk = S.data.markets[m] || {};
  // 優先用指數成分股（S&P 500／日經 225／恆生指數）的廣度，較能代表整體市場
  const idxBased = mk.breadthSrc && mk.breadthSrc !== "App 追蹤股";
  const b20 = idxBased ? mk.breadth20 : rows.filter((s) => s.ma20 && s.price > s.ma20).length / n * 100;
  const upr = idxBased ? mk.upRatio : rows.filter((s) => (s.chg1d || 0) > 0).length / n * 100;
  const rsi = (idxBased && mk.rsiAvg) || avg(rows, "rsi") || 50, rsiS = Math.max(0, Math.min(100, (rsi - 20) / 60 * 100));
  const vix = S.data.indices.find((i) => i.symbol === "^VIX");
  let sc = m === "US" && vix
    ? 0.35 * b20 + 0.25 * rsiS + 0.25 * Math.max(0, Math.min(100, (35 - vix.price) / 23 * 100)) + 0.15 * upr
    : 0.45 * b20 + 0.35 * rsiS + 0.2 * upr;
  sc = Math.round(Math.max(0, Math.min(100, sc)));
  return { score: sc, label: sc < 20 ? "極度恐慌" : sc < 40 ? "恐慌" : sc <= 60 ? "中性" : sc <= 80 ? "樂觀" : "極度樂觀" };
}

/* 資料檢查結果：沒通過或太久沒更新時，在今日頁上方提醒 */
function qualityBanner(m) {
  const d = S.data, q = d.quality, msgs = [];
  const hrs = (Date.now() - new Date(d.updated)) / 36e5;
  const wd = new Date(Date.now() + 8 * 36e5).getUTCDay(); // 台北星期
  if (hrs > ((wd >= 2 && wd <= 5) ? 30 : 60)) msgs.push(`資料已 ${Math.floor(hrs)} 小時沒有更新，數字可能不是最新（若遇假日休市則屬正常），系統每小時會自動檢查並補抓`);
  if (q) {
    const mk = q.markets && q.markets[m];
    if (mk && !mk.ok) msgs.push(`${MK[m]}有 ${mk.staleCount} 檔報價停在較舊的日期（最新交易日應為 ${md(mk.expected)}），系統下次更新會自動重抓`);
    const out = (q.outliers || []).filter((o) => (S.bySym[o.symbol]?.market || (d.indices.find((i) => i.symbol === o.symbol) || {}).group) === m);
    if (out.length) msgs.push(`單日漲跌幅異常大，請以券商報價核對：${out.map((o) => `${esc(S.bySym[o.symbol]?.name || o.symbol)} ${pct(o.chg1d)}`).join("、")}`);
  }
  return msgs.length ? `<div class="qwarn">⚠️ ${msgs.join("<br>⚠️ ")}</div>` : "";
}

function viewToday() {
  const d = S.data, m = S.todayMkt, sen = marketSentiment(m);
  const idxDate = d.indices.find((i) => i.group === m)?.date;
  const tf = themeFlows(0, m).sort((a, b) => b.f5 - a.f5);
  const inflow = tf.filter((t) => t.f5 > 0).slice(0, 3), outflow = [...tf].reverse().filter((t) => t.f5 < 0).slice(0, 3);
  const abn = d.stocks.filter((s) => s.market === m && (s.volRatio || 0) >= 2 && Math.abs(s.chg1d || 0) >= 3).sort((a, b) => b.volRatio - a.volRatio).slice(0, 6);
  const top = d.stocks.filter((s) => s.market === m && s.chg1d != null).sort((a, b) => b.chg1d - a.chg1d);
  const wk = new Date(Date.now() + 8 * 864e5).toISOString().slice(0, 10);
  const er = (d.earningsUpcoming || []).filter((e) => e.date <= wk && S.bySym[e.symbol]?.market === m).slice(0, 8);
  const pill = (s, extra) => `<span class="pill" data-sym="${esc(s.symbol)}">${esc(s.name)} <span class="${extra ? "" : cls(s.chg1d)}">${extra ?? pct(s.chg1d)}</span></span>`;
  const tpill = (t) => `<span class="pill" data-theme="${esc(t.name)}" data-mkt="${m}">${esc(t.name)} <span class="${cls(t.f5)}">${usd(t.f5)}</span></span>`;
  const sc = sen.score;
  let h = qualityBanner(m) + eventChip() + `<div class="notice" data-act="about">⚠️ 僅供個人研究及內部學習交流參考，不構成任何投資建議；資料可能延遲或有誤，請以官方資訊為準。<u>完整聲明</u></div>
  <div class="card hero" style="margin-top:6px">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <b style="font-size:16px">今日重點 <span class="muted">${md(idxDate)}</span></b>
      <div class="rng" data-chips="todayMkt">${["US", "JP", "HK"].map((k) => `<button data-v="${k}" class="${m === k ? "on" : ""}">${MK[k]}</button>`).join("")}</div></div>
    <div style="margin-top:8px">${MK[m]}情緒 <b class="num" style="font-size:18px;color:${sc > 60 ? "var(--up)" : sc < 40 ? "var(--down)" : "var(--amber)"}">${sc}</b> ${esc(sen.label)}</div>
    <div class="gauge"><i style="left:${sc}%"></i></div><div class="gauge-l"><span>恐慌</span><span>中性</span><span>貪婪</span></div>
    <ul class="hl">
      <li><b>資金流入</b>${inflow.map(tpill).join("") || "—"}</li>
      <li><b>資金流出</b>${outflow.map(tpill).join("") || "—"}</li>
      ${top.length ? `<li><b>漲幅前三</b>${top.slice(0, 3).map((s) => pill(s)).join("")}</li><li><b>跌幅前三</b>${top.slice(-3).reverse().map((s) => pill(s)).join("")}</li>` : ""}
      ${abn.length ? `<li><b>爆量異動</b>${abn.map((s) => pill(s)).join("")}</li>` : ""}
      ${er.length ? `<li><b>近期財報</b>${er.map((e) => pill(S.bySym[e.symbol], md(e.date))).join("")}</li>` : ""}
    </ul>
  </div>
  <p class="note">情緒指標以指數成分股（美股 S&P 500、日股日經 225、港股恆生指數）計算市場廣度、平均 RSI 與上漲家數，美股另含 VIX。資金為「成交金額 × 漲跌」量價推估，近 5 日、美元計，只計入該市場的股票。</p>`;

  for (const mm of ["US", "JP", "HK"]) {
    const mk = d.markets[mm];
    if (!mk) continue;
    const idx = d.indices.filter((i) => i.group === mm);
    h += `<h2><span class="t">${MK[mm]} <small>${md(idx[0]?.date)} ${intraday(idx[0]?.date, mm) ? "盤中（非即時）" : "收盤"}</small></span><span class="badge ${viewCls(mk.view)}">${mk.view}</span></h2>
      <div class="grid3">${idx.map((i) => `<div class="tile"><div class="n">${esc(i.name)}</div><div class="v num">${num(i.price, i.price > 1000 ? 0 : 2)}</div><div class="c ${cls(i.chg1d)}"><span class="pt">${pts(i.price, i.chg1d)}</span> <span class="pc">${pct(i.chg1d, 2)}</span></div><div class="m">月 <span class="${cls(i.chg1m)}">${pct(i.chg1m)}</span></div></div>`).join("")}</div>
      <div class="card" style="margin-top:8px">
        <div style="display:flex;justify-content:space-between" class="muted"><span>站上月線 ${mk.breadth20.toFixed(0)}%</span><span>上漲家數 ${mk.up}/${mk.total}</span></div>
        <div class="bar"><i style="width:${mk.breadth20}%"></i></div>
        <div class="muted" style="font-size:11px;margin-top:4px">樣本：${esc(mk.breadthSrc || "App 追蹤股")}${mk.total ? `（${mk.total} 檔）` : ""}</div>
        <ul class="notes">${mk.notes.slice(0, 2).map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
        ${mk.notes.length > 2 ? `<details><summary>展開完整解讀 ▾</summary><ul class="notes">${mk.notes.slice(2).map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>` : ""}
      </div>`;
  }
  const macro = d.indices.filter((i) => i.group === "MACRO");
  h += `<h2><span class="t">總經與資產</span></h2><div class="grid3">${macro.map((i) => `<div class="tile"><div class="n">${esc(i.name)}</div><div class="v num">${num(i.price, 2)}</div><div class="c ${cls(i.chg1d)}"><span class="pt">${pts(i.price, i.chg1d)}</span> <span class="pc">${pct(i.chg1d, 2)}</span></div><div class="m">月 <span class="${cls(i.chg1m)}">${pct(i.chg1m)}</span></div></div>`).join("")}</div>`;
  h += `<p class="note">多空判斷為均線、市場廣度與 RSI 的規則式訊號，僅供研究參考，不構成投資建議。</p>`;
  return h + footer();
}
const footer = () => `<div class="footer">海外雷達 · 設計 <b>王崇禮</b> · <a href="#about" data-act="about">關於與免責聲明</a></div>`;

/* ---------- 上下游概念股 ---------- */
const twPill = (code) => {
  const q = S.chains && S.chains.tw[code], n = (q && q.name) || (S.chains && S.chains.names[code]) || code;
  const url = `https://tw.stock.yahoo.com/quote/${q ? q.sym : code}`;
  return `<a class="pill tw" href="${esc(url)}" target="_blank" rel="noopener">${esc(n)}<small>${esc(code)}</small>${q ? ` <span class="${cls(q.chg1d)}">${pct(q.chg1d)}</span>` : ""}</a>`;
};
const osPill = (sym, hi) => {
  const s = S.bySym[sym];
  return s ? `<span class="pill${hi ? " me" : ""}" data-sym="${esc(sym)}">${esc(s.name)} <span class="${cls(s.chg1d)}">${pct(s.chg1d)}</span></span>` : "";
};
function chainHtml(theme, me) {
  const c = S.chains && S.chains.themes[theme];
  if (!c) return "";
  return `<div class="chain">${c.map((t) => `<div class="tier${me && t.os.includes(me) ? " here" : ""}">
    <div class="tier-h"><b>${esc(t.tier)}</b><span>${esc(t.desc)}</span>${me && t.os.includes(me) ? '<em>本檔位置</em>' : ""}</div>
    ${t.os.length ? `<div class="tier-r"><i>海外</i><div>${t.os.map((x) => osPill(x, x === me)).join("")}</div></div>` : ""}
    ${t.tw.length ? `<div class="tier-r"><i>台股</i><div>${t.tw.map(twPill).join("")}</div></div>` : ""}
  </div>`).join("")}</div>`;
}
const CHAIN_NOTE = "上下游概念股為市場常見分類，僅供研究參考，不代表推薦或實際業務往來比重。台股報價取自 Yahoo，點名稱可看台股報價。";

/* ---------- 資金（泡泡圖） ---------- */
const BW = 360, BH = 380, BP = 30;
// 每一天的題材位置；回放時所有天共用同一把尺，泡泡移動才有意義
function flowFrames() {
  const key = S.market + "|" + S.flowDays + "|" + S.data.updated;
  if (S.fc && S.fc.key === key) return S.fc;
  const raw = [];
  for (let off = S.flowDays; off >= 0; off--) raw.push(themeFlows(off));
  // 位置用「資金 ÷ 成交金額」標準化，避免大型題材把小題材擠在一起；泡泡大小才代表成交金額
  const px = (t) => (t.turn ? t.f5 / t.turn : 0), py = (t) => (t.turn ? t.accel / (t.turn / 5) : 0);
  const all = raw.flat();
  const mx = Math.max(...all.map((t) => Math.abs(px(t)))) * 1.1 || 1;
  const my = Math.max(...all.map((t) => Math.abs(py(t)))) * 1.1 || 1;
  const mt = Math.max(...all.map((t) => t.turn)) || 1;
  const X = (v) => BW / 2 + Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v) / mx)) * (BW / 2 - BP);
  const Y = (v) => BH / 2 - Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v) / my)) * (BH / 2 - BP);
  const frames = raw.map((list) => Object.fromEntries(list.map((t) => [t.name, { name: t.name, x: X(px(t)), y: Y(py(t)), r: 7 + Math.sqrt(t.turn / mt) * 22, f5: t.f5 }])));
  S.fc = { key, frames };
  return S.fc;
}
// t：0＝最早一天，flowDays＝今天；小數代表兩天之間（線性內插）
function flowAt(t) {
  const F = flowFrames().frames, n = F.length - 1;
  t = Math.max(0, Math.min(n, t));
  const i = Math.floor(t), j = Math.min(n, i + 1), k = t - i, out = [];
  for (const name in F[j]) {
    const p = F[i][name] || F[j][name], q = F[j][name];
    out.push({ name, x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, r: p.r + (q.r - p.r) * k, f5: p.f5 + (q.f5 - p.f5) * k });
  }
  return out;
}
const quadOf = (b) => (b.x >= BW / 2 ? (b.y <= BH / 2 ? "q1" : "q2") : (b.y <= BH / 2 ? "q3" : "q4"));
function bubbleChart(t, trail) {
  const list = flowAt(t);
  if (!list.length) return `<p class="empty">此市場沒有資料</p>`;
  let g = `<svg viewBox="0 0 ${BW} ${BH}">
    <defs>${Object.entries(QUAD).map(([k, q]) => `<radialGradient id="g${k}" cx="35%" cy="30%"><stop offset="0" stop-color="${q.c}" stop-opacity=".95"/><stop offset="1" stop-color="${q.c}" stop-opacity=".4"/></radialGradient>`).join("")}</defs>
    <g stroke="rgba(120,160,220,.08)">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<line x1="${(BW / 8) * i}" y1="0" x2="${(BW / 8) * i}" y2="${BH}"/><line x1="0" y1="${(BH / 8) * i}" x2="${BW}" y2="${(BH / 8) * i}"/>`).join("")}</g>
    <rect x="${BW / 2}" y="0" width="${BW / 2}" height="${BH / 2}" fill="rgba(255,77,94,.05)"/><rect x="0" y="${BH / 2}" width="${BW / 2}" height="${BH / 2}" fill="rgba(34,197,94,.05)"/>
    <line x1="${BW / 2}" y1="4" x2="${BW / 2}" y2="${BH - 4}" stroke="rgba(200,220,255,.3)"/>
    <line x1="4" y1="${BH / 2}" x2="${BW - 4}" y2="${BH / 2}" stroke="rgba(200,220,255,.3)"/>
    <g font-size="11" fill="#7f8aa3">
      <text x="${BW - 6}" y="14" text-anchor="end" fill="#ff8a94">加速流入 ▲</text><text x="6" y="14">流出放緩</text>
      <text x="6" y="${BH - 6}" fill="#4ade80">加速流出 ▼</text><text x="${BW - 6}" y="${BH - 6}" text-anchor="end">流入放緩</text>
    </g>`;
  // 殘影：往回 2 天的軌跡，越舊越淡
  if (trail && t > 0) {
    const STEPS = 8, back = Math.min(2, t);
    const past = [];
    for (let j = STEPS; j >= 1; j--) past.push(Object.fromEntries(flowAt(t - (back * j) / STEPS).map((b) => [b.name, b])));
    g += `<g pointer-events="none">`;
    for (const b of list) {
      const pts = past.map((m) => m[b.name]).filter(Boolean);
      if (!pts.length) continue;
      const c = QUAD[quadOf(b)].c;
      g += `<polyline points="${[...pts, b].map((p) => p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" ")}" fill="none" stroke="${c}" stroke-opacity=".28" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`;
      pts.forEach((p, j) => { if (j % 2 === 0) g += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(p.r * (0.45 + 0.4 * j / STEPS)).toFixed(1)}" fill="${QUAD[quadOf(p)].c}" fill-opacity="${(0.05 + 0.16 * j / STEPS).toFixed(2)}"/>`; });
    }
    g += `</g>`;
  }
  // 標籤避免重疊：依資金絕對值優先，與已標示的泡泡距離太近就不標（點泡泡仍可看）
  const labelled = new Set(), kept = [];
  for (const b of [...list].sort((a, c) => Math.abs(c.f5) - Math.abs(a.f5))) {
    if (kept.every(([kx, ky]) => Math.abs(kx - b.x) > 58 || Math.abs(ky - b.y) > 26)) { kept.push([b.x, b.y]); labelled.add(b.name); }
  }
  for (const b of [...list].sort((a, c) => c.r - a.r)) {
    const qk = quadOf(b), q = QUAD[qk];
    const label = b.name.length > 6 ? b.name.slice(0, 6) + "…" : b.name;
    g += `<g class="bubble" data-theme="${esc(b.name)}" data-mkt="${S.market}" transform="translate(${b.x.toFixed(1)},${b.y.toFixed(1)})">
      <circle r="${b.r.toFixed(1)}" fill="url(#g${qk})" stroke="${q.c}" stroke-opacity=".9"/>
      ${labelled.has(b.name) ? `<text text-anchor="middle" y="-1" font-size="10" fill="#fff" font-weight="600" paint-order="stroke" stroke="rgba(7,11,20,.7)" stroke-width="3">${esc(label)}</text>
      <text text-anchor="middle" y="10" font-size="9" fill="#fff" paint-order="stroke" stroke="rgba(7,11,20,.7)" stroke-width="3">${usd(b.f5)}</text>` : ""}
    </g>`;
  }
  return g + `</svg>`;
}

function flowDateLabel(offset) {
  const ref = S.data.stocks.find((s) => s.market === "US" && s.flowDates) || S.data.stocks.find((s) => s.flowDates);
  if (!ref) return "";
  const d = ref.flowDates[ref.flowDates.length - 1 - offset];
  return d ? `${md(d)} 週${"日一二三四五六"[new Date(d + "T00:00:00").getDay()]}` : "";
}

function viewFlow() {
  const off = S.flowDay, list = themeFlows(off);
  const cnt = { q1: 0, q2: 0, q3: 0, q4: 0 };
  list.forEach((t) => cnt[t.quad]++);
  const byF = [...list].sort((a, b) => b.f5 - a.f5);
  const tot = list.length || 1;
  let h = `<div class="card" style="margin-top:6px;padding:10px 14px">
    <div class="muted" style="margin-bottom:6px">${list.length} 個題材的資金狀態</div>
    <div class="dist">${Object.entries(QUAD).filter(([k]) => cnt[k]).map(([k, q]) => `<i style="flex:${cnt[k]};background:${q.c}"></i>`).join("")}</div>
    <div class="legend">${Object.entries(QUAD).map(([k, q]) => `<span><i style="background:${q.c}"></i>${q.n} <b>${cnt[k]}</b><small>${Math.round(cnt[k] / tot * 100)}%</small></span>`).join("")}</div>
  </div>`;
  h += `<div class="card" style="margin-top:10px;padding:8px">
    <div style="display:flex;justify-content:space-between;padding:2px 6px"><b>題材資金輪動</b><span class="muted">泡泡大小＝成交金額</span></div>
    <div class="bubble-wrap" id="bubbleWrap">${bubbleChart(S.flowDays - off, S.trail)}</div>
    <div class="muted" style="display:flex;justify-content:space-between;padding:0 6px"><span>← 資金流出（近5日）</span><span>資金流入 →</span></div>
    ${byF.length ? `<p style="text-align:center;margin:8px 0 2px;font-size:14px">近5日流入最多 <b class="up">${esc(byF[0].name)} ${usd(byF[0].f5)}</b><br>流出最多 <b class="down">${esc(byF[byF.length - 1].name)} ${usd(byF[byF.length - 1].f5)}</b></p>` : ""}
    ${S.flowDays > 0 ? `<div class="replay">
      <button data-act="play" aria-label="播放">${S.playing ? "❚❚" : "▶"}</button>
      <input id="flowSlider" type="range" min="0" max="${S.flowDays}" step="any" value="${S.flowT ?? S.flowDays - off}">
      <b id="flowDate" style="min-width:72px;text-align:right;font-size:13px">${flowDateLabel(off)}</b>
    </div>` : ""}
  </div>
  <p class="note">美日港沒有每日公布的法人買賣超，這裡以「成交金額 × 漲跌強度」推估資金方向（量價推估，美元）。橫軸＝近 5 日淨流入占成交金額比例，縱軸＝今日資金相對前 5 日平均的變化（加速或放緩）。大盤 ETF 不列入。按 ▶ 連續回放近三週輪動，泡泡後方的淡色尾巴是前兩天的移動軌跡；也可拖曳時間軸。點泡泡看成分股。</p>`;
  if (S.chains && off === 0) {
    const tw = (t) => [...new Set((S.chains.themes[t.name] || []).flatMap((x) => x.tw))];
    const withTw = byF.filter((t) => tw(t).length);
    const ins = withTw.filter((t) => t.f5 > 0).slice(0, 3), outs = withTw.filter((t) => t.f5 < 0).slice(-3).reverse();
    const line = (t) => `<div class="mapline"><div><span class="pill" data-theme="${esc(t.name)}" data-mkt="${S.market}">${esc(t.name)} <span class="${cls(t.f5)}">${usd(t.f5)}</span></span></div><div>${tw(t).sort((a, b) => ((S.chains.tw[b] || {}).chg1d ?? -99) - ((S.chains.tw[a] || {}).chg1d ?? -99)).slice(0, 6).map(twPill).join("")}${tw(t).length > 6 ? `<span class="pill" data-theme="${esc(t.name)}" data-mkt="${S.market}">更多 ${tw(t).length - 6} 檔 ›</span>` : ""}</div></div>`;
    if (ins.length || outs.length) h += `<h2><span class="t">資金流向 × 台股概念股</span><small>近5日</small></h2><div class="card">
      ${ins.length ? `<div class="maph up">▲ 資金流入題材</div>${ins.map(line).join("")}` : ""}
      ${outs.length ? `<div class="maph down">▼ 資金流出題材</div>${outs.map(line).join("")}` : ""}
      <p class="note" style="margin:6px 0 0">依海外題材近 5 日推估資金排名，帶出對應的台股概念股（台股漲跌為最近交易日）。點題材看完整上下游。${CHAIN_NOTE}</p></div>`;
  }
  const mxf = Math.max(...byF.map((t) => Math.abs(t.f5))) || 1;
  h += `<h2><span class="t">題材資金排行</span><small>近5日推估淨流入</small></h2><div class="card">`;
  h += byF.map((t, i) => `<div class="row" data-theme="${esc(t.name)}" data-mkt="${S.market}">
      <div class="rk">${i + 1}</div>
      <div class="nm"><b><span style="color:${QUAD[t.quad].c}">●</span> ${esc(t.name)}</b>
        <span>今日 <span class="${cls(t.f1)}">${usd(t.f1)}</span> · ${t.up}/${t.mem.length} 檔上漲${t.lead ? ` · 主力 ${esc(t.lead.name)}` : ""}</span></div>
      <div class="px" style="min-width:84px"><b class="${cls(t.f5)}">${usd(t.f5)}</b>${off === 0 ? `<span class="${cls(t.chg5d)}">5日 ${pct(t.chg5d)}</span>` : ""}
        <div class="flowbar" style="width:${(Math.abs(t.f5) / mxf) * 100}%;margin-left:auto;background:${t.f5 >= 0 ? "var(--up)" : "var(--down)"}"></div></div>
    </div>`).join("");
  return h + `</div>` + footer();
}

function stopPlay() { if (S.playing) { cancelAnimationFrame(S.playing); S.playing = null; } }
// 連續播放：每天約 0.9 秒，中間位置線性內插；跨過整數天時才重畫下方排行
function drawFlowFrame(t) {
  S.flowT = t;
  const w = $("#bubbleWrap"), sl = $("#flowSlider"), dl = $("#flowDate");
  if (!w) return;
  w.innerHTML = bubbleChart(t, true);
  if (sl) sl.value = t;
  const day = S.flowDays - Math.round(t);
  if (dl) dl.textContent = flowDateLabel(day);
}
function togglePlay() {
  if (S.playing) { stopPlay(); render(); return; }
  let t = S.flowT ?? S.flowDays - S.flowDay;
  if (t >= S.flowDays - 0.01) t = 0;
  S.trail = true;
  const MS = 900;
  let last = performance.now();
  const step = (now) => {
    t = Math.min(S.flowDays, t + (now - last) / MS);
    last = now;
    if (S.tab !== "flow") { stopPlay(); return; }
    const day = S.flowDays - Math.floor(t);
    if (day !== S.flowDay) { S.flowDay = day; render(); }
    drawFlowFrame(t);
    if (t >= S.flowDays) { S.playing = null; S.flowDay = 0; S.flowT = S.flowDays; render(); return; }
    S.playing = requestAnimationFrame(step);
  };
  S.flowDay = S.flowDays - Math.floor(t);
  S.playing = requestAnimationFrame(step);
  render();
  drawFlowFrame(t);
}

/* ---------- 排行 ---------- */
const RANKS = [
  ["hot", "綜合熱度"], ["up", "漲幅"], ["down", "跌幅"], ["vol", "爆量"], ["in", "資金流入"], ["out", "資金流出"],
  ["inst", "法人持股"], ["i13up", "13F 加碼"], ["i13dn", "13F 減碼"], ["short", "放空比率"], ["insider", "內部人"], ["target", "目標價空間"],
  ["er", "最新財報"], ["next", "即將財報"], ["growth", "營收成長"],
];
function viewRank() {
  const k = S.rank;
  let h = chips("rank", k, RANKS);
  let list = stocksIn();
  const upside = (s) => (s.targetMeanPrice && s.price ? (s.targetMeanPrice / s.price - 1) * 100 : null);
  const R = {
    hot: { f: (s) => s.hotScore, x: (s) => `熱度 ${s.hotScore ?? "—"}`, n: "綜合熱度＝量能放大(45%)＋漲跌幅度(35%)＋成交金額(20%)，同市場內排名。" },
    up: { f: (s) => s.chg1d, x: (s) => `週 <span class="${cls(s.chg5d)}">${pct(s.chg5d)}</span>` },
    down: { f: (s) => (s.chg1d == null ? null : -s.chg1d), x: (s) => `週 <span class="${cls(s.chg5d)}">${pct(s.chg5d)}</span>` },
    vol: { f: (s) => s.volRatio, x: (s) => `量 <b>${s.volRatio ? s.volRatio.toFixed(1) + "x" : "—"}</b>`, n: "今日成交量 ÷ 20 日均量；大於 2 倍代表資金明顯進出。" },
    in: { f: (s) => s.flow5d, x: (s) => `<span class="${cls(s.flow5d)}">${usd(s.flow5d)}</span><br>今 ${usd(s.flow1d)}`, n: "近 5 日量價推估資金淨流入（美元）。" },
    out: { f: (s) => (s.flow5d == null ? null : -s.flow5d), x: (s) => `<span class="${cls(s.flow5d)}">${usd(s.flow5d)}</span><br>今 ${usd(s.flow1d)}`, n: "近 5 日量價推估資金淨流出（美元）。" },
    inst: { f: (s) => s.heldPercentInstitutions, x: (s) => `法人 ${ratio(s.heldPercentInstitutions, 0)}`, n: "法人持股比例（13F 等申報彙整，每季更新）。" },
    short: { us: 1, f: (s) => s.shortPercentOfFloat, x: (s) => `空 ${ratio(s.shortPercentOfFloat)}${s.shortChange != null ? `<br><span class="${cls(s.shortChange)}">月 ${pct(s.shortChange, 0)}</span>` : ""}`, n: "放空占流通股比例與月變化（美股，每半月更新）。偏高且股價上漲時可能軋空。" },
    insider: { us: 1, f: (s) => (s.insiderNet == null ? null : Math.abs(s.insiderNet)), x: (s) => `<span class="${cls(s.insiderNet)}">${big(s.insiderNet)}</span>`, n: "近 90 天內部人買進減賣出金額（SEC Form 4）。高層賣股多為例行減持，買進較具參考性。" },
    i13up: { us: 1, f: (s) => s.inst13f && s.inst13f.netPct, x: i13x, n: INST13F_NOTE },
    i13dn: { us: 1, f: (s) => s.inst13f && s.inst13f.netPct != null ? -s.inst13f.netPct : null, x: i13x, n: INST13F_NOTE },
    target: { f: upside, x: (s) => `目標 ${num(s.targetMeanPrice)}<br><span class="${cls(upside(s))}">${pct(upside(s), 0)}</span>`, n: "分析師平均目標價相對現價的空間。" },
  };
  if (k === "next") {
    const ups = (S.data.earningsUpcoming || []).filter((e) => S.bySym[e.symbol] && inMkt(S.bySym[e.symbol]));
    return h + (ups.length ? `<div class="card">${ups.map((e) => stockRow(S.bySym[e.symbol], `<b style="color:var(--cyan)">${md(e.date)}</b>`)).join("")}</div>` : `<p class="empty">未來 45 天沒有已排定的財報。</p>`) + footer();
  }
  if (k === "er" || k === "growth") {
    const rows = list.filter((s) => s.lastQuarter);
    if (k === "er") rows.sort((a, b) => (b.lastReportDate || b.lastQuarter).localeCompare(a.lastReportDate || a.lastQuarter));
    else rows.sort((a, b) => (b.revYoY ?? -999) - (a.revYoY ?? -999));
    return h + `<div class="card scroll-x"><table><tr><th>股票</th><th>公布</th><th>營收</th><th>營收YoY</th><th>EPS</th><th>驚喜</th></tr>
      ${rows.map((s) => `<tr data-sym="${esc(s.symbol)}"><td>${esc(s.name)}${s.fcn ? '<span class="tag fcn">FCN</span>' : ""}</td><td>${md(s.lastReportDate) || esc(s.lastQuarter.slice(0, 7))}</td><td>${big(s.lastRevenue)}</td>
      <td class="${cls(s.revYoY)}">${pct(s.revYoY)}</td><td>${num(s.lastEps)}</td><td class="${cls(s.lastSurprise)}">${pct(s.lastSurprise)}</td></tr>`).join("")}
    </table></div><p class="note">營收以當地貨幣計。驚喜＝實際 EPS 相對分析師預估。日港股財報頻率較低，部分為空白。</p>` + footer();
  }
  const def = R[k];
  if (def.us) list = list.filter((s) => s.market === "US");
  list = list.filter((s) => def.f(s) != null && !isNaN(def.f(s))).sort((a, b) => def.f(b) - def.f(a)).slice(0, 40);
  if (k === "target") h += `<div class="notice" data-act="about">${TP_NOTICE}<u>完整聲明</u></div>`;
  if (def.n) h += `<p class="note">${def.n}</p>`;
  h += list.length ? `<div class="card">${list.map((s, i) => stockRow(s, def.x(s), i + 1)).join("")}</div>` : `<p class="empty">此市場沒有這項資料。</p>`;
  return h + footer();
}

/* ---------- FCN（固定清單） ---------- */
function viewFcn() {
  const list = S.data.stocks.filter((s) => s.fcn);
  const n = list.length, up = list.filter((s) => (s.chg1d || 0) > 0).length;
  const below20 = list.filter((s) => s.ma20 && s.price < s.ma20).length;
  const deep = list.filter((s) => (s.fromHigh ?? 0) <= -30).length;
  const sorts = {
    chg1d: (a, b) => (b.chg1d ?? -999) - (a.chg1d ?? -999), chg5d: (a, b) => (b.chg5d ?? -999) - (a.chg5d ?? -999),
    fromHigh: (a, b) => (a.fromHigh ?? 0) - (b.fromHigh ?? 0), flow: (a, b) => (b.flow5d ?? -1e9) - (a.flow5d ?? -1e9),
    rsi: (a, b) => (a.rsi ?? 999) - (b.rsi ?? 999), name: (a, b) => a.symbol.localeCompare(b.symbol),
  };
  list.sort(sorts[S.fcnSort]);
  let h = `<div class="card hero" style="margin-top:6px"><b style="font-size:16px">FCN 連結標的</b> <span class="muted">固定清單 ${n} 檔</span>
    <div style="display:flex;justify-content:space-between;margin-top:10px;font-size:13px"><span class="up">▲ 上漲 <b class="num">${up}</b></span><span class="down">下跌 <b class="num">${n - up}</b> ▼</span></div>
    <div class="dist"><i style="flex:${up};background:var(--up)"></i><i style="flex:${n - up};background:var(--down)"></i></div>
    <div class="meter"><span>跌破月線</span><div class="bar"><i style="width:${below20 / n * 100}%;background:var(--amber)"></i></div><b class="num">${below20}<small>/${n}</small></b></div>
    <div class="meter"><span>距高點 ≥30%</span><div class="bar"><i style="width:${deep / n * 100}%;background:var(--violet)"></i></div><b class="num">${deep}<small>/${n}</small></b></div>
    <div class="muted" style="margin-top:8px">平均今日 <span class="${cls(avg(list, "chg1d"))}">${pct(avg(list, "chg1d"), 2)}</span> · 近一週 <span class="${cls(avg(list, "chg5d"))}">${pct(avg(list, "chg5d"))}</span></div>
  </div>`;
  h += chips("fcnSort", S.fcnSort, [["chg1d", "今日漲跌"], ["chg5d", "近一週"], ["fromHigh", "距高點最深"], ["flow", "資金流入"], ["rsi", "RSI 最低"], ["name", "代號"]]);
  h += `<div class="card">${list.map((s) => `<div class="row" data-sym="${esc(s.symbol)}">
      <div class="nm"><b>${esc(s.name)}</b><span>${esc(s.symbol)} · RSI ${num(s.rsi, 0)} · 資金 <span class="${cls(s.flow5d)}">${usd(s.flow5d)}</span></span>${rangeBar(s)}</div>
      <div class="px"><b class="num">${num(s.price)}</b><span class="${cls(s.chg1d)}"><small class="pt">${pts(s.price, s.chg1d)}</small>${pct(s.chg1d, 2)}</span></div>
      <div class="ex">距高點<br><b class="${cls(s.fromHigh)}">${pct(s.fromHigh, 0)}</b></div>
    </div>`).join("")}</div>
  <p class="note">橫條為 52 週區間位置（左＝低點、右＝高點），可快速看出接近下檔的標的。</p>`;
  return h + footer();
}

/* ---------- 定期定額（美股） ---------- */
const INST13F_NOTE = "機構持股（13F）：美國管理資產逾 1 億美元的機構，每季結束後 45 天內須向美國證管會（SEC）申報持股，稱為 13F 報告。這是季度快照，最多落後約 45 天，只含做多的股票部位（不含放空、選擇權等）。這裡統計前十大機構的持股增減，僅供參考。";
const i13x = (s) => { const f = s.inst13f; return `<span class="${cls(f.netPct)}">${pct(f.netPct, 1)}</span><br>加${f.add}・減${f.cut}`; };
const TP_NOTICE = "⚠️ 目標價為各家外部分析師公開預估的平均值，非任何單位之觀點或研究結論，亦不構成買賣建議或報酬保證。預估可能已過時、各家差異大，實際股價可能與目標價相差甚遠。投資前請自行評估風險，並以公司正式資訊為準。";
const DCA_KIND = { div: "穩健配息", growth: "產業成長", etf: "核心 ETF" };
async function loadDca() {
  if (S.dca || S.dcaLoading) return;
  S.dcaLoading = true;
  try { const r = await fetch("data/dca.json", { cache: "no-cache" }); if (r.ok) S.dca = await r.json(); } catch (_) { /* 離線 */ }
  S.dcaLoading = false;
  if (S.tab === "dca") render();
}
const twd = (x) => (x == null ? "—" : x >= 1e4 ? (x / 1e4).toFixed(x >= 1e6 ? 0 : 1) + " 萬" : Math.round(x).toLocaleString());
function dcaCurve(c, w = 300, h = 90, scale = 1) {
  if (!c || c.length < 2) return "";
  const max = Math.max(...c.map((x) => Math.max(x.val, x.inv))) * scale || 1;
  const X = (i) => (i / (c.length - 1)) * w, Y = (v) => h - 4 - (v * scale / max) * (h - 10);
  const val = c.map((x, i) => `${X(i).toFixed(1)},${Y(x.val).toFixed(1)}`).join(" ");
  const inv = c.map((x, i) => `${X(i).toFixed(1)},${Y(x.inv).toFixed(1)}`).join(" ");
  const up = c[c.length - 1].val >= c[c.length - 1].inv, col = up ? "#ff4d5e" : "#22c55e";
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" preserveAspectRatio="none" style="display:block">
    <defs><linearGradient id="dg${up ? 1 : 0}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".3"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <polygon fill="url(#dg${up ? 1 : 0})" points="0,${h} ${val} ${w},${h}"/>
    <polyline fill="none" stroke="#7f8aa3" stroke-dasharray="3 3" stroke-width="1.2" points="${inv}"/>
    <polyline fill="none" stroke="${col}" stroke-width="2" points="${val}"/></svg>`;
}
function scoreRing(sc) {
  if (sc == null) return `<div class="ring"><b>—</b></div>`;
  const r = 18, C = 2 * Math.PI * r, col = sc >= 70 ? "#38bdf8" : sc >= 45 ? "#a78bfa" : "#7f8aa3";
  return `<div class="ring"><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="${r}" fill="none" stroke="rgba(127,138,163,.2)" stroke-width="4"/>
    <circle cx="22" cy="22" r="${r}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(sc / 100) * C} ${C}" transform="rotate(-90 22 22)"/></svg><b>${sc}</b></div>`;
}
function dcaMetrics(x) {
  const b = x.backtest || {}, d = x.div || {}, g = x.growth || {};
  const m = [];
  if (x.kind === "div") m.push(["股息連增", d.growthYears != null ? d.growthYears + " 年" : "無資料"], ["殖利率", d.yield != null ? num(d.yield, 2) + "%" : "無資料"], ["配息率", d.payout != null ? ratio(d.payout, 0) : "無資料"]);
  if (x.kind === "growth") m.push(["營收年增", g.revCagr != null ? pct(g.revCagr) : "無資料"], ["獲利年增", g.epsCagr != null ? pct(g.epsCagr) : "無資料"], ["毛利率", g.gmLast != null ? `${g.gmLast.toFixed(0)}%${g.gmFirst != null ? (g.gmLast >= g.gmFirst ? " ↑" : " ↓") : ""}` : "無資料"]);
  if (x.kind === "etf") m.push(["殖利率", d.yield != null ? num(d.yield, 2) + "%" : "無資料"], ["年化波動", b.vol != null ? b.vol.toFixed(0) + "%" : "無資料"]);
  m.push(["最大回檔", b.maxDD != null ? pct(b.maxDD, 0) : "無資料"]);
  return m;
}
function viewDca() {
  if (!S.dca) { loadDca(); return `<p class="loading">${S.dcaLoading ? "載入中…" : "定期定額資料準備中，下次更新後就會出現。"}</p>` + footer(); }
  const amt = S.dcaAmt, scale = amt / S.dca.monthly;
  const sorts = {
    score: (a, b) => (b.score ?? -1) - (a.score ?? -1), ret: (a, b) => (b.backtest?.ret ?? -999) - (a.backtest?.ret ?? -999),
    irr: (a, b) => (b.backtest?.irr ?? -999) - (a.backtest?.irr ?? -999), dd: (a, b) => (b.backtest?.maxDD ?? -999) - (a.backtest?.maxDD ?? -999),
  };
  const list = S.dca.items.filter((x) => x.kind === S.dcaKind).sort(sorts[S.dcaSort]);
  let h = `<div class="card hero" style="margin-top:6px">
    <div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:16px">美股定期定額篩選</b>
      <div class="rng" data-chips="dcaAmt">${[3000, 5000, 10000, 30000].map((v) => `<button data-v="${v}" class="${amt === v ? "on" : ""}">${v >= 1e4 ? v / 1e4 + "萬" : v / 1e3 + "千"}</button>`).join("")}</div></div>
    <div class="muted" style="margin-top:4px">試算：過去 5 年每月扣款新台幣 ${amt.toLocaleString()} 元，含匯率變動與股息再投入，不含手續費。</div>
  </div>`;
  h += `<div class="seg" data-segk="dcaKind">${Object.entries(DCA_KIND).map(([k, l]) => `<button data-v="${k}" class="${S.dcaKind === k ? "on" : ""}">${l}</button>`).join("")}</div>`;
  h += chips("dcaSort", S.dcaSort, [["score", "篩選分數"], ["ret", "5年總報酬"], ["irr", "年化報酬"], ["dd", "回檔最小"]]);
  h += list.map((x, i) => {
    const b = x.backtest;
    return `<div class="card dca" data-dca="${esc(x.symbol)}">
      <div style="display:flex;align-items:center;gap:10px">
        <div class="rk">${i + 1}</div>
        <div style="flex:1;min-width:0"><b style="font-size:16px">${esc(x.name)}</b> <span class="muted">${esc(x.symbol)}</span>${S.bySym[x.symbol]?.fcn ? '<span class="tag fcn">FCN</span>' : ""}
          <div class="mchips">${dcaMetrics(x).map(([k, v]) => `<span>${k} <b class="${v === "無資料" ? "muted" : ""}">${v}</b></span>`).join("")}</div></div>
        ${scoreRing(x.score)}
      </div>
      ${b ? `<div class="bt">
        <div>投入 <b>${twd(b.invested * scale)}</b></div><div>現值 <b class="${cls(b.ret)}">${twd(b.value * scale)}</b></div>
        <div>報酬 <b class="${cls(b.ret)}">${pct(b.ret, 0)}</b></div><div>年化 <b class="${cls(b.irr)}">${pct(b.irr)}</b></div></div>
        ${dcaCurve(b.curve)}` : `<p class="muted">歷史資料不足 5 年，無法回測</p>`}
    </div>`;
  }).join("");
  h += `<p class="note">篩選分數是依「${S.dcaKind === "div" ? "股息連續成長年數、殖利率、配息率、自由現金流、波動度、回測年化" : S.dcaKind === "growth" ? "營收與獲利（EPS 或淨利）年複合成長、毛利率趨勢、回測年化、最大回檔" : "回測年化、最大回檔、波動度、殖利率"}」計算的規則分數（0–100），缺資料的項目不計分。過去績效不代表未來，僅供研究，不構成投資建議。資料更新：${esc((S.dca.updated || "").slice(0, 10))}</p>`;
  return h + footer();
}
function openDca(sym) {
  const x = S.dca.items.find((i) => i.symbol === sym);
  if (!x) return;
  S.current = null; showSheet("d/" + sym); $("#starBtn").hidden = true;
  const b = x.backtest, d = x.div || {}, g = x.growth || {}, scale = S.dcaAmt / S.dca.monthly;
  let h = `<div class="muted">定期定額 · ${DCA_KIND[x.kind]} · ${esc(x.symbol)}</div>
    <div style="display:flex;justify-content:space-between;align-items:center"><div style="font-size:21px;font-weight:800">${esc(x.name)}</div>${scoreRing(x.score)}</div>`;
  if (b) h += `<div class="card" style="margin-top:8px"><div class="muted">每月 ${S.dcaAmt.toLocaleString()} 元 · ${b.months} 期 · ${esc(b.curve[0].d)} 起</div>
      <div class="bt" style="margin-top:6px"><div>投入 <b>${twd(b.invested * scale)}</b></div><div>現值 <b class="${cls(b.ret)}">${twd(b.value * scale)}</b></div><div>報酬 <b class="${cls(b.ret)}">${pct(b.ret, 1)}</b></div><div>年化 <b class="${cls(b.irr)}">${pct(b.irr)}</b></div></div>
      ${dcaCurve(b.curve, 340, 150)}<div class="muted"><span style="color:#7f8aa3">┄ 累計投入</span>　— 帳戶市值</div>
      <div class="kv" style="margin-top:8px"><div><span>股價最大回檔</span><span class="down">${pct(b.maxDD)}</span></div><div><span>帳戶最大回檔</span><span class="down">${pct(b.portDD)}</span></div>
      <div><span>年化波動度</span><span>${b.vol != null ? b.vol.toFixed(1) + "%" : "—"}</span></div><div><span>最新價（美元）</span><span>${num(x.price)}</span></div></div></div>`;
  h += `<h3>股息</h3><div class="kv"><div><span>殖利率</span><span>${d.yield != null ? num(d.yield, 2) + "%" : "無資料"}</span></div><div><span>配息率</span><span>${d.payout != null ? ratio(d.payout, 0) : "無資料"}</span></div>
    <div><span>連續成長</span><span>${d.growthYears != null ? d.growthYears + " 年" : "無資料"}</span></div><div><span>5 年股息年增</span><span>${pct(d.divCagr5)}</span></div></div>`;
  if (d.annual && d.annual.length) h += `<div class="muted" style="margin-top:8px">每年配息（美元／股）</div>` + barChart(d.annual.map((a) => String(a.y)), d.annual.map((a) => a.v), 340, 120, (v) => v.toFixed(2), (p) => p);
  if (x.kind !== "etf") {
    h += `<h3>成長</h3><div class="kv"><div><span>營收年複合成長</span><span class="${cls(g.revCagr)}">${pct(g.revCagr)}</span></div><div><span>${g.profitBasis === "淨利" ? "淨利" : "EPS"} 年複合成長</span><span class="${cls(g.epsCagr)}">${pct(g.epsCagr)}</span></div>
      <div><span>毛利率</span><span>${g.gmFirst != null ? `${g.gmFirst.toFixed(0)}% → ${g.gmLast.toFixed(0)}%` : "無資料"}</span></div><div><span>自由現金流</span><span>${big(g.fcf)}</span></div>
      <div><span>負債權益比</span><span>${g.debtToEquity != null ? num(g.debtToEquity, 0) + "%" : "—"}</span></div><div><span>ROE</span><span>${ratio(g.roe)}</span></div></div>`;
    if (g.revenue) h += `<div class="card scroll-x" style="margin-top:8px"><table><tr><th>年度</th>${g.years.map((y) => `<th>${y}</th>`).join("")}</tr>
      <tr><td>營收</td>${g.revenue.map((v) => `<td>${big(v)}</td>`).join("")}</tr>${g.eps && g.eps.some((v) => v != null) ? `<tr><td>EPS</td>${g.eps.map((v) => `<td>${num(v)}</td>`).join("")}</tr>` : ""}${g.netIncome ? `<tr><td>淨利</td>${g.netIncome.map((v) => `<td>${big(v)}</td>`).join("")}</tr>` : ""}</table></div>`;
  }
  if (S.bySym[x.symbol]) h += `<button class="btn" data-sym="${esc(x.symbol)}">看個股完整資料 ›</button>`;
  h += `<p class="note">回測以含息調整價計（股息再投入），每月第一個交易日依當日匯率換匯買進，現值以最新匯率換回台幣；不含手續費與稅。過去績效不代表未來。</p>`;
  $("#sheetBody").innerHTML = h;
}

/* ---------- 自選 ---------- */
function viewWatch() {
  const ws = S.watch.map((w) => S.bySym[w]).filter(Boolean).sort((a, b) => (b.chg1d ?? -999) - (a.chg1d ?? -999));
  if (!ws.length) return `<div class="empty" style="padding-top:60px">⭐<br><br>還沒有自選股<br>打開任何個股，按右上角「加入自選」即可</div>` + footer();
  return `<h2><span class="t">我的自選</span><small>${ws.length} 檔 · 依今日漲跌</small></h2><div class="card">${ws.map((s) => stockRow(s, `<span class="${cls(s.chg5d)}">週 ${pct(s.chg5d)}</span>`)).join("")}</div>` + footer();
}

const VIEWS = { today: viewToday, flow: viewFlow, rank: viewRank, dca: viewDca, fcn: viewFcn, watch: viewWatch };
function render() {
  if (!S.data) return;
  $("#marketFilter").hidden = !["flow", "rank"].includes(S.tab);
  $("#view").innerHTML = VIEWS[S.tab]();
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab));
  document.querySelectorAll("#marketFilter button").forEach((b) => b.classList.toggle("on", b.dataset.m === S.market));
  const sl = $("#flowSlider");
  if (sl) sl.oninput = (e) => {
    stopPlay(); S.trail = true;
    const t = +e.target.value, day = S.flowDays - Math.round(t);
    if (day !== S.flowDay) { S.flowDay = day; render(); }
    drawFlowFrame(t);
  };
}

/* ---------- 個股頁 ---------- */
function priceChart(h, n) {
  const W = 360, H = 200, VH = 56;
  const c = h.c.slice(-n), d = h.d.slice(-n), v = (h.v || []).slice(-n);
  const full = h.c, off = full.length - c.length;
  const ma = full.map((_, i) => (i >= 19 ? sum(full.slice(i - 19, i + 1)) / 20 : null)).slice(off);
  const vals = c.concat(ma.filter((x) => x != null));
  const min = Math.min(...vals), max = Math.max(...vals), r = max - min || 1;
  const X = (i) => (i / (c.length - 1)) * (W - 44), Y = (val) => 8 + (1 - (val - min) / r) * (H - 28);
  const line = c.map((val, i) => `${X(i).toFixed(1)},${Y(val).toFixed(1)}`).join(" ");
  const maL = ma.map((val, i) => (val == null ? null : `${X(i).toFixed(1)},${Y(val).toFixed(1)}`)).filter(Boolean).join(" ");
  const col = c[c.length - 1] >= c[0] ? "#ff4d5e" : "#22c55e";
  const lastMa = ma[ma.length - 1], last = c[c.length - 1];
  let vbars = "";
  if (v.length === c.length && v.some((x) => x > 0)) {
    const vavg = v.map((_, i) => { const s = v.slice(Math.max(0, i - 19), i + 1); return sum(s) / s.length; });
    const vmax = Math.max(...v) || 1, bw = Math.max(1, (W - 44) / c.length - 1);
    vbars = `<g transform="translate(0,${H + 8})">${v.map((x, i) => {
      const bh = (x / vmax) * VH, upd = i === 0 || c[i] >= c[i - 1], spike = x > vavg[i] * 2;
      return `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${(VH - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" fill="${upd ? "#ff4d5e" : "#22c55e"}" opacity=".75"/>${spike ? `<text x="${X(i).toFixed(1)}" y="${(VH - bh - 2).toFixed(1)}" font-size="7" fill="#fbbf24" text-anchor="middle">▼</text>` : ""}`;
    }).join("")}<polyline fill="none" stroke="#a78bfa" stroke-dasharray="3 2" stroke-width="1" points="${vavg.map((x, i) => `${X(i).toFixed(1)},${(VH - (x / vmax) * VH).toFixed(1)}`).join(" ")}"/></g>`;
  }
  const totalH = H + (vbars ? VH + 12 : 4);
  return `<svg viewBox="0 0 ${W} ${totalH}" width="100%">
    <defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <polygon fill="url(#area)" points="0,${H - 20} ${line} ${X(c.length - 1).toFixed(1)},${H - 20}"/>
    <polyline fill="none" stroke="${col}" stroke-width="1.8" points="${line}"/>
    <polyline fill="none" stroke="#fbbf24" stroke-width="1.1" stroke-dasharray="4 3" points="${maL}"/>
    <circle cx="${X(c.length - 1).toFixed(1)}" cy="${Y(last).toFixed(1)}" r="3" fill="${col}"/>
    <text x="${W - 40}" y="${Y(last) + 4}" font-size="11" fill="${col}" font-weight="700">${num(last, 1)}</text>
    <text x="${W - 40}" y="14" font-size="9" fill="#7f8aa3">${num(max, 1)}</text><text x="${W - 40}" y="${H - 22}" font-size="9" fill="#7f8aa3">${num(min, 1)}</text>
    <text x="0" y="${H - 6}" font-size="9" fill="#7f8aa3">${esc(d[0])}</text><text x="${W - 100}" y="${H - 6}" font-size="9" fill="#7f8aa3">${esc(d[d.length - 1])}</text>
    ${vbars}
  </svg>
  <div class="muted" style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:4px"><span><span style="color:#fbbf24">┄ 月線</span>${lastMa ? ` ${last >= lastMa ? '<span class="up">站上月線</span>' : '<span class="down">跌破月線</span>'}` : ""}</span>${vbars ? `<span><span class="up">■</span>漲量 <span class="down">■</span>跌量 <span style="color:#a78bfa">┄ 20日均量</span> <span style="color:#fbbf24">▼ 爆量</span></span>` : ""}</div>`;
}

function streak(flows) {
  if (!flows || !flows.length) return null;
  const sgn = Math.sign(flows[flows.length - 1]);
  if (!sgn) return null;
  let n = 0;
  for (let i = flows.length - 1; i >= 0 && Math.sign(flows[i]) === sgn; i--) n++;
  return { dir: sgn, n };
}

function showSheet(hash) {
  if (decodeURIComponent(location.hash.slice(1)) !== hash) location.hash = hash;
  $("#sheet").hidden = false; $("#sheet").scrollTop = 0;
  document.body.style.overflow = "hidden";
}

async function openStock(sym) {
  S.current = sym;
  showSheet("s/" + sym);
  $("#starBtn").hidden = false;
  updateStar();
  const s = S.bySym[sym], body = $("#sheetBody");
  body.innerHTML = s ? header(s) + `<p class="loading">載入詳細資料…</p>` : `<p class="loading">目前沒有追蹤這檔股票。想看的話告訴 Claude，就會幫你加進追蹤清單。</p>`;
  if (!s) return;
  let d = null;
  try { const r = await fetch(`data/details/${encodeURIComponent(sym)}.json`, { cache: "no-cache" }); if (r.ok) d = await r.json(); } catch (_) { /* 離線 */ }
  if (S.current !== sym) return;
  S.history = d && d.history;
  body.innerHTML = header(s) + (d ? detail(s, d) : `<p class="empty">尚無詳細資料。</p>`);
}

/* 主營業務佔比（取自美國證管會年報，前兩大） */
const ETF = new Set(["SPY", "VOO", "QQQ", "SOXX", "SMH", "VTI", "IVV", "VGT", "SCHD", "VIG", "VYM", "DGRO"]);
function segLine(s) {
  if (ETF.has(s.symbol) || /ETF/.test(s.name)) return `<div class="biz muted">ETF，追蹤指數，無單一主營業務</div>`;
  const g = S.segments && S.segments[s.symbol];
  if (!g || g.hide || !g.items) return `<div class="biz muted">主營業務：暫無公開的營收拆分資料</div>`;
  const fy = g.fy ? `FY${g.fy.slice(0, 4)}${g.fy.slice(5, 7) !== "12" ? `（${+g.fy.slice(5, 7)}月底）` : ""}` : "";
  const src = g.manual ? `${fy} 年報・人工整理` : `${fy} ${esc(g.form || "")} 年報`;
  if (g.single) return `<div class="biz">主營業務 <b>${esc(g.items[0][2])}</b>（單一業務）<small>${src}</small></div>`;
  return `<div class="biz">主營業務 ${g.items.map((it) => `<b>${esc(it[2] || it[0])}</b> <span class="num">${it[1].toFixed(0)}%</span>`).join("<i>・</i>")}<small>${src}</small></div>`;
}
function header(s) {
  const th = (S.themeOf[s.symbol] || []).map((t) => `<span class="pill" data-theme="${esc(t)}">${esc(t)}</span>`).join("");
  return `<div class="muted">${esc(s.symbol)} · ${MK[s.market]} · ${esc(s.currency)}</div>
    <div style="font-size:21px;font-weight:800">${esc(s.name)}${s.fcn ? '<span class="tag fcn">FCN</span>' : ""}</div>
    ${segLine(s)}
    ${th ? `<div style="margin:4px 0">${th}</div>` : ""}
    <div><span class="big-price num">${num(s.price)}</span> <span class="${cls(s.chg1d)}" style="font-size:17px;font-weight:700">${pts(s.price, s.chg1d)}　${pct(s.chg1d, 2)}</span>
    <span class="badge ${viewCls(s.trend)}">${esc(s.trend)}</span></div>
    <div class="muted">${md(s.date)} ${intraday(s.date, s.market) ? "盤中價（非即時）" : "收盤價"} · 資料更新 ${new Date(S.data.updated).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}（台北）</div>
    <div class="grid4" style="margin-top:8px">
      ${[["近一週", s.chg5d], ["近一月", s.chg1m], ["近三月", s.chg3m], ["今年來", s.chgytd]].map(([n, v]) => `<div class="tile"><div class="n">${n}</div><div class="v ${cls(v)}" style="font-size:14px">${pct(v)}</div></div>`).join("")}
    </div>`;
}

function chartBlock() {
  if (!S.history || !S.history.c || S.history.c.length < 5) return "";
  return `<div class="card" style="margin-top:10px;padding:10px 10px 6px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px"><span class="muted">走勢與成交量</span>
    <div class="rng">${[[22, "1月"], [66, "3月"], [120, "6月"], [260, "1年"]].map(([n, l]) => `<button data-range="${n}" class="${S.range === n ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div id="chartArea">${priceChart(S.history, Math.min(S.range, S.history.c.length))}</div></div>`;
}

function detail(s, d) {
  const i = d.info || {}, st = streak(s.flows);
  let h = chartBlock();
  const ths = (S.themeOf[s.symbol] || []).filter((t) => S.chains && S.chains.themes[t]);
  if (ths.length) {
    h += `<h3>上下游概念股</h3>${ths.map((t) => `<div class="muted" style="margin:6px 2px">題材：<span class="pill" data-theme="${esc(t)}">${esc(t)}</span></div>${chainHtml(t, s.symbol)}`).join("")}<p class="note">${CHAIN_NOTE}</p>`;
  }
  h += `<h3>量價與資金</h3><div class="card" style="padding:4px 14px">
    <div class="mrow"><span>推估資金 · 今日</span><b class="${cls(s.flow1d)}">${usd(s.flow1d)}</b></div>
    <div class="mrow"><span>推估資金 · 近 5 日</span><b class="${cls(s.flow5d)}">${usd(s.flow5d)}</b></div>
    <div class="mrow"><span>推估資金 · 近 20 日</span><b class="${cls(s.flow20d)}">${usd(s.flow20d)}</b></div>
    ${st ? `<div class="mrow"><span>資金動向</span><b class="${st.dir > 0 ? "up" : "down"}">連續${st.dir > 0 ? "流入" : "流出"} ${st.n} 天</b></div>` : ""}
    <div class="mrow"><span>量能倍數（vs 20日均量）</span><b ${s.volRatio >= 2 ? 'style="color:var(--amber)"' : ""}>${s.volRatio ? s.volRatio.toFixed(2) + "x" : "—"}${s.volRatio >= 2 ? " 爆量" : ""}</b></div>
    <div class="mrow" style="border:0;display:block"><div style="display:flex;justify-content:space-between"><span>52 週區間</span><span class="muted">${num(s.low52)} – ${num(s.high52)}（距高點 <span class="${cls(s.fromHigh)}">${pct(s.fromHigh)}</span>）</span></div>${rangeBar(s)}</div>
  </div>`;
  h += `<h3>關鍵數據</h3><div class="kv">
    <div><span>市值</span><span>${big(i.marketCap)}</span></div><div><span>本益比</span><span>${num(i.trailingPE, 1)}</span></div>
    <div><span>預估本益比</span><span>${num(i.forwardPE, 1)}</span></div><div><span>股價淨值比</span><span>${num(i.priceToBook, 1)}</span></div>
    <div><span>殖利率</span><span>${i.dividendYield != null ? num(i.dividendYield, 2) + "%" : "—"}</span></div><div><span>Beta</span><span>${num(i.beta, 2)}</span></div>
    <div><span>毛利率</span><span>${ratio(i.grossMargins)}</span></div><div><span>營益率</span><span>${ratio(i.operatingMargins)}</span></div>
    <div><span>ROE</span><span>${ratio(i.returnOnEquity)}</span></div><div><span>營收成長</span><span class="${cls(i.revenueGrowth)}">${ratio(i.revenueGrowth)}</span></div>
    <div><span>RSI(14)</span><span>${num(s.rsi, 0)}</span></div><div><span>趨勢</span><span>${esc(s.trend)}</span></div>
  </div>`;
  h += `<details class="note"><summary>本益比怎麼算？ ▾</summary>
    本益比＝現價 ÷ 過去四季 EPS 合計${i.trailingEps ? `（${num(s.price)} ÷ ${num(i.trailingEps)}）` : ""}，反映已實現的獲利。<br>
    預估本益比＝現價 ÷ 分析師對未來一年 EPS 的平均預估${i.forwardEps ? `（${num(s.price)} ÷ ${num(i.forwardEps)}）` : ""}。預估本益比明顯低於本益比，代表市場預期獲利成長。<br>
    數字來自 Yahoo Finance，以當地貨幣計，價格為最近收盤。</details>`;
  if (i.sector) h += `<p class="note">${esc(i.sector)} / ${esc(i.industry || "")}</p>`;
  const q = d.quarterly, a = d.annual, fin = q && q.revenue ? q : a;
  if (fin && fin.revenue) {
    h += `<h3>${fin === q ? "季" : "年度"}營收（${esc(i.currency || s.currency)}）</h3>${barChart(fin.periods, fin.revenue)}`;
    h += `<div class="card scroll-x"><table><tr><th>期間</th>${fin.periods.map((p) => `<th>${p.slice(0, 7)}</th>`).join("")}</tr>
      ${[["revenue", "營收"], ["grossProfit", "毛利"], ["operatingIncome", "營業利益"], ["netIncome", "淨利"], ["eps", "EPS"]].filter(([k]) => fin[k]).map(([k, l]) =>
        `<tr><td>${l}</td>${fin[k].map((v) => `<td>${k === "eps" ? num(v) : big(v)}</td>`).join("")}</tr>`).join("")}</table></div>`;
  }
  const er = (d.earnings || []).filter((e) => e.actual != null || e.estimate != null);
  if (er.length) {
    h += `<h3>EPS 實際 vs 預估</h3><div class="card"><table><tr><th>公布日</th><th>預估</th><th>實際</th><th>驚喜</th></tr>
      ${er.map((e) => `<tr><td>${e.date}</td><td>${num(e.estimate)}</td><td>${num(e.actual)}</td><td class="${cls(e.surprise)}">${pct(e.surprise)}</td></tr>`).join("")}</table></div>`;
  }
  if (d.calendar && d.calendar.earningsDate) {
    h += `<p class="note">下次財報：<b style="color:var(--cyan)">${esc(d.calendar.earningsDate)}</b>${d.calendar.epsAvg != null ? `，EPS 預估 ${num(d.calendar.epsAvg)}` : ""}${d.calendar.revenueAvg != null ? `，營收預估 ${big(d.calendar.revenueAvg)}` : ""}</p>`;
  }
  const REC = { strong_buy: "強力買進", buy: "買進", hold: "持有", underperform: "表現落後", sell: "賣出", none: "—" };
  h += `<h3>籌碼結構</h3><div class="kv">
    <div><span>法人持股</span><span>${ratio(i.heldPercentInstitutions)}</span></div><div><span>內部人持股</span><span>${ratio(i.heldPercentInsiders)}</span></div>
    <div><span>放空占流通股</span><span>${ratio(i.shortPercentOfFloat)}</span></div><div><span>空單回補天數</span><span>${num(i.shortRatio, 1)}</span></div>
    <div><span>放空月變化</span><span class="${cls(s.shortChange)}">${pct(s.shortChange)}</span></div><div><span>分析師人數</span><span>${i.numberOfAnalystOpinions ?? "—"}</span></div>
    <div><span>評等</span><span>${REC[i.recommendationKey] || "—"}</span></div><div><span>平均目標價</span><span>${num(i.targetMeanPrice)}</span></div>
  </div>`;
  if (i.targetMeanPrice != null || i.recommendationKey) h += `<div class="notice" data-act="about" style="margin-top:8px">${TP_NOTICE}</div>`;
  if (d.insiderSummary) { const x = d.insiderSummary; h += `<p class="note">近 90 天內部人：買進 ${x.buyCount} 筆 ${big(x.buyValue)}、賣出 ${x.sellCount} 筆 ${big(x.sellValue)}</p>`; }
  if (d.institutions && d.institutions.length) {
    const f = s.inst13f, dt = String(d.institutions[0]["Date Reported"] || "").slice(0, 10);
    h += `<h3>機構持股（13F）${dt ? `<small class="note">申報基準日 ${esc(dt)}</small>` : ""}</h3>`;
    if (f && f.odd) h += `<p class="note">本季前十大機構持股全數大增，多半是股票分割或新上市首次申報，不代表真的加碼。</p>`;
    else if (f && f.netPct != null) h += `<div class="kv">
      <div><span>前十大淨增減</span><span class="${cls(f.netPct)}">${pct(f.netPct, 1)}</span></div><div><span>約當金額</span><span class="${cls(f.netValue)}">${f.netValue != null ? usd(f.netValue / 1e6) + "美元" : "—"}</span></div>
      <div><span>加碼 / 減碼家數</span><span>${f.add} / ${f.cut}</span></div><div><span>申報機構總數</span><span>${f.count ? f.count.toLocaleString() : "—"}</span></div></div>`;
    h += `<div class="card scroll-x"><table><tr><th>前十大機構</th><th>持股%</th><th>季變動</th></tr>
      ${d.institutions.map((r) => `<tr><td>${esc(r.Holder)}</td><td>${ratio(r.pctHeld, 2)}</td><td class="${cls(r.pctChange)}">${r.pctChange != null ? pct(r.pctChange * 100) : "—"}</td></tr>`).join("")}</table></div>
      <p class="note">${INST13F_NOTE}</p>`;
  }
  if (d.insiders && d.insiders.length) {
    h += `<h3>內部人交易</h3><div class="card scroll-x"><table><tr><th>日期</th><th>人員</th><th>內容</th><th>金額</th></tr>
      ${d.insiders.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.insider)}</td><td>${esc((r.text || "").replace(/ at price.*/i, ""))}</td><td>${big(r.value)}</td></tr>`).join("")}</table></div>`;
  }
  if (d.ratings && d.ratings.length) {
    h += `<h3>分析師評等變動</h3><div class="card scroll-x"><table><tr><th>日期</th><th>機構</th><th>評等</th><th>動作</th></tr>
      ${d.ratings.map((r) => `<tr><td>${esc(r.date)}</td><td>${esc(r.Firm)}</td><td>${esc(r.FromGrade ? r.FromGrade + "→" : "")}${esc(r.ToGrade)}</td><td>${esc({ up: "調升", down: "調降", main: "維持", init: "首評", reit: "重申" }[r.Action] || r.Action)}</td></tr>`).join("")}</table></div>`;
  }
  if (d.news && d.news.length) {
    h += `<h3>最新新聞</h3><div class="news">${d.news.map((n) => `<a href="${esc(n.url || "#")}" target="_blank" rel="noopener">${n.titleZh ? `${esc(n.titleZh)}<span class="en">${esc(n.title)}</span>` : esc(n.title)}<small>${esc(n.publisher || "")} ${esc(String(n.time || "").slice(0, 10))}</small></a>`).join("")}</div>`;
  }
  h += `<p class="note">資料更新：${esc(d.updated || "")}。來源 Yahoo Finance，可能延遲或有誤；資金為量價推估。下單前請以券商報價為準。</p>`;
  return h;
}

function barChart(periods, vals, w = 340, h = 120, fmt = (v) => big(v).replace(" ", ""), lab = (p) => p.slice(2, 7)) {
  if (!vals || !vals.some((v) => v != null)) return "";
  const max = Math.max(...vals.map((v) => Math.abs(v || 0))) || 1, bw = (w / vals.length) * 0.6;
  return `<svg viewBox="0 0 ${w} ${h}" width="100%"><defs><linearGradient id="bg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#a78bfa" stop-opacity=".6"/></linearGradient></defs>${vals.map((v, i) => {
    const bh = (Math.abs(v || 0) / max) * (h - 30), x = (i + 0.2) * (w / vals.length);
    return `<rect x="${x}" y="${h - 16 - bh}" width="${bw}" height="${bh}" rx="3" fill="${v < 0 ? "var(--down)" : "url(#bg)"}"/>
      <text x="${x + bw / 2}" y="${h - 3}" fill="#7f8aa3" font-size="9" text-anchor="middle">${lab(periods[i])}</text>
      <text x="${x + bw / 2}" y="${h - 19 - bh}" fill="#e8eefc" font-size="9" text-anchor="middle">${fmt(v)}</text>`;
  }).join("")}</svg>`;
}

/* ---------- 題材頁 ---------- */
function openTheme(name, mkt = "ALL") {
  const t = themeFlows(0, mkt).find((x) => x.name === name);
  if (!t) return;
  S.current = null;
  showSheet("t/" + name + (mkt !== "ALL" ? "/" + mkt : ""));
  $("#starBtn").hidden = true;
  const mem = [...t.mem].sort((a, b) => (b.flow5d ?? -1e9) - (a.flow5d ?? -1e9));
  const q = QUAD[t.quad];
  $("#sheetBody").innerHTML = `<div class="muted">題材${mkt !== "ALL" ? " · 只看" + MK[mkt] : " · 美日港"}</div><div style="font-size:21px;font-weight:800">${esc(t.name)} <span class="badge" style="background:${q.c}22;color:${q.c}">${q.n}</span></div>
    <div class="grid4" style="margin-top:10px">
      <div class="tile"><div class="n">今日</div><div class="v ${cls(t.chg1d)}" style="font-size:14px">${pct(t.chg1d)}</div></div>
      <div class="tile"><div class="n">近一週</div><div class="v ${cls(t.chg5d)}" style="font-size:14px">${pct(t.chg5d)}</div></div>
      <div class="tile"><div class="n">今日資金</div><div class="v ${cls(t.f1)}" style="font-size:14px">${usd(t.f1)}</div></div>
      <div class="tile"><div class="n">5日資金</div><div class="v ${cls(t.f5)}" style="font-size:14px">${usd(t.f5)}</div></div>
    </div>
    <h3>成分股（依近 5 日資金）</h3><div class="card">${mem.map((s) => stockRow(s, `<span class="${cls(s.flow5d)}">${usd(s.flow5d)}</span><br>今 ${usd(s.flow1d)}`)).join("")}</div>
    <p class="note">資金為量價推估（成交金額 × 漲跌強度），美元計。</p>
    ${chainHtml(name) ? `<h3>上下游概念股（含台股）</h3>${chainHtml(name)}<p class="note">${CHAIN_NOTE}</p>` : ""}`;
}

function closeSheet() {
  $("#sheet").hidden = true; document.body.style.overflow = ""; S.current = null;
  if (location.hash) history.replaceState(null, "", location.pathname);
  render();
}
function updateStar() {
  const on = S.watch.includes(S.current);
  $("#starBtn").textContent = on ? "★ 已在自選" : "☆ 加入自選";
  $("#starBtn").classList.toggle("on", on);
}

/* ---------- 事件 ---------- */
document.addEventListener("click", async (e) => {
  if (!e.target.closest(".search-wrap")) $("#searchResults").hidden = true;
  const tab = e.target.closest("#tabs button");
  if (tab) { S.tab = tab.dataset.tab; stopPlay(); render(); window.scrollTo(0, 0); return; }
  const mf = e.target.closest("#marketFilter button");
  if (mf) { S.market = mf.dataset.m; stopPlay(); S.flowT = null; render(); return; }
  const ch = e.target.closest("[data-chips] button");
  if (ch) { const k = ch.parentElement.dataset.chips; S[k] = k === "dcaAmt" ? +ch.dataset.v : ch.dataset.v; render(); return; }
  const sk = e.target.closest("[data-segk] button");
  if (sk) { S[sk.parentElement.dataset.segk] = sk.dataset.v; render(); return; }
  const dc = e.target.closest("[data-dca]");
  if (dc) { openDca(dc.dataset.dca); return; }
  const rg = e.target.closest("[data-range]");
  if (rg) {
    S.range = +rg.dataset.range;
    document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("on", b === rg));
    $("#chartArea").innerHTML = priceChart(S.history, Math.min(S.range, S.history.c.length));
    return;
  }
  const act = e.target.closest("[data-act]");
  if (act && act.dataset.act === "about") { e.preventDefault(); openAbout(); return; }
  if (act && act.dataset.act === "event") { showEvent(true); return; }
  if (act) {
    if (act.dataset.act === "play") togglePlay();
    return;
  }
  const th = e.target.closest("[data-theme]");
  if (th) { $("#search").value = ""; openTheme(th.dataset.theme, th.dataset.mkt || "ALL"); return; }
  const row = e.target.closest("[data-sym]");
  if (row) { $("#search").value = ""; openStock(row.dataset.sym); }
});
const TERMS_VERSION = "1";
const TERMS_HTML = `<b class="terms-h">使用限制與免責聲明</b><ol class="terms"><li>本工具為王崇禮基於個人研究興趣自行製作，<b>僅供個人研究及內部學習交流參考使用</b>，非任何單位委託、提供或審核之產品或服務。</li><li><b>嚴禁轉傳、截圖外流、分享帳密，或提供予客戶及任何第三人使用。</b>任何未經授權之使用、散布或據以招攬之行為，責任由行為人自行承擔，與製作者無涉。</li><li>本工具資料取自公開免費來源，可能有延遲、錯誤或缺漏，資料之著作權及使用權歸原提供者所有。所有排名與分類均依程式規則自動產生，<b>不構成任何投資建議、推介或招攬</b>。</li><li>使用者應自行查證，並自行遵守所屬機構之規範及相關法令。</li><li>登入即表示您已閱讀並同意上述條款。</li></ol>`;
function openAbout() {
  S.current = null;
  showSheet("about");
  $("#starBtn").hidden = true;
  const upd = S.data ? new Date(S.data.updated).toLocaleString("zh-TW", { hour12: false }) : "—";
  $("#sheetBody").innerHTML = `<div style="display:flex;align-items:center;gap:10px;margin:6px 0 14px">${document.querySelector(".radar").outerHTML}<div class="title" id="secretTap"><strong>海外雷達</strong><small>美・日・港 投資情報 ｜ 設計：王崇禮</small></div></div>
    <div id="statsBox" class="card" hidden></div>
    <h3>免責聲明</h3><div class="card" style="font-size:14px;line-height:1.8">${TERMS_HTML}<p class="muted" style="margin:6px 0 0">資料來源：Yahoo Finance、SEC 等；新聞僅列標題摘要，請點連結閱讀原文。</p></div>
    <h3>資料說明</h3><div class="card" style="font-size:13px;line-height:1.8;color:#c7d0e3">
      <div>・行情、財報、法人持股、分析師評等：Yahoo Finance</div>
      <div>・美股內部人交易：SEC Form 4（經 Yahoo Finance 彙整）</div>
      <div>・「資金」為成交金額 × 漲跌推估，非官方法人買賣超</div>
      <div>・多空判斷、情緒指標、定額篩選分數皆為規則式計算</div>
      <div>・每次更新後自動檢查：日期是否為最新交易日、單日漲跌是否異常、是否缺值、檔數是否齊全；不是最新的會自動重抓；另外每小時獨立檢查一次網站資料是否為最新交易日，過期就自動補抓（休市日自動略過）</div>
      ${S.data && S.data.quality ? `<div>・最近一次檢查：${S.data.quality.ok ? '<span style="color:#4ade80">全部通過 ✓</span>' : '<span style="color:#fbbf24">部分未通過（今日頁有說明）</span>'}</div>` : ""}
      <div>・新聞僅列標題（機器翻譯）與原文連結</div>
      <div>・更新時間：各市場收盤後 1～2 小時（約台灣 07:10 美股、17:20 日港股）；最近更新 ${esc(upd)}</div></div>`;
  let taps = 0, tt = 0;
  $("#secretTap").onclick = () => { clearTimeout(tt); tt = setTimeout(() => { taps = 0; }, 2500); if (++taps >= 5) { taps = 0; showStats(); } };
}
$("#aboutBtn").onclick = openAbout;
$("#sheetClose").onclick = closeSheet;
$("#starBtn").onclick = (e) => {
  e.stopPropagation();
  if (!S.current) return;
  const i = S.watch.indexOf(S.current);
  if (i >= 0) { S.watch.splice(i, 1); toast("已從自選移除"); } else { S.watch.push(S.current); toast("已加入自選"); }
  localStorage.setItem("watch", JSON.stringify(S.watch));
  updateStar();
};
window.addEventListener("hashchange", () => { if (!location.hash && !$("#sheet").hidden) closeSheet(); });
$("#search").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase(), box = $("#searchResults");
  if (!q || !S.data) { box.hidden = true; return; }
  const themes = S.data.themes.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 3);
  const hits = S.data.stocks.filter((s) => s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)).slice(0, 12);
  box.innerHTML = themes.map((t) => `<div data-theme="${esc(t.name)}">🧩 <b>${esc(t.name)}</b> <span class="muted">題材 · ${t.members.length} 檔</span></div>`).join("")
    + hits.map((s) => `<div data-sym="${esc(s.symbol)}"><b>${esc(s.name)}</b> <span class="muted">${esc(s.symbol)}</span>${s.fcn ? '<span class="tag fcn">FCN</span>' : ""} <span class="${cls(s.chg1d)}">${pct(s.chg1d, 2)}</span></div>`).join("")
    || `<div class="muted">找不到這檔股票，目前追蹤 ${S.data.stocks.length} 檔美日港股。想加哪一檔告訴 Claude 即可。</div>`;
  box.hidden = false;
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
/* ---------- 登入（防君子用的密碼鎖） ---------- */
async function pbkdf2(pw, saltHex, iter) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// 已登入的手機在條款更新後，需勾選同意一次
function askTerms(next) {
  const el = document.createElement("div");
  el.className = "whatsnew";
  el.innerHTML = `<div class="wn-card" role="dialog" aria-label="使用限制與免責聲明"><div class="terms-box">${TERMS_HTML}</div>
    <label class="agree"><input type="checkbox"> 我已閱讀並同意《使用限制與免責聲明》</label>
    <button class="wn-ok" disabled>同意並進入</button></div>`;
  document.body.appendChild(el);
  const cb = el.querySelector("input"), ok = el.querySelector(".wn-ok");
  cb.onchange = () => { ok.disabled = !cb.checked; };
  ok.onclick = () => { localStorage.setItem("terms", TERMS_VERSION); el.remove(); next(); };
}
/* 使用人數統計：只送「次數」到免費計數服務，不含任何個人資料 */
const CNT = "https://abacus.jasoncameron.dev", CNS = "hwradar-k7q2m";
const tpeDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "");
function track(login) {
  if (/^(localhost|127\.)/.test(location.hostname)) return;
  const hit = (k) => fetch(`${CNT}/hit/${CNS}/${k}`).catch(() => {});
  const d = tpeDay();
  hit("opens"); hit("opens-" + d);
  if (!localStorage.getItem("dev")) { localStorage.setItem("dev", "1"); hit("devices"); }
  if (localStorage.getItem("seenDay") !== d) { localStorage.setItem("seenDay", d); hit("dau-" + d); }
  if (login) hit("logins");
}
async function showStats() {
  const box = $("#statsBox");
  if (!box) return;
  box.hidden = false;
  box.innerHTML = `<div class="muted">讀取中…</div>`;
  const get = (k) => fetch(`${CNT}/get/${CNS}/${k}`).then((r) => (r.ok ? r.json() : { value: 0 })).then((j) => j.value || 0).catch(() => null);
  const days = [...Array(7)].map((_, i) => tpeDay(Date.now() - i * 864e5));
  const [dev, opens, logins, ...rest] = await Promise.all([get("devices"), get("opens"), get("logins"), ...days.flatMap((d) => [get("dau-" + d), get("opens-" + d)])]);
  if (dev === null) { box.innerHTML = `<div class="muted">暫時讀不到統計，請稍後再試</div>`; return; }
  const rows = days.map((d, i) => `<tr><td>${+d.slice(4, 6)}/${+d.slice(6)}</td><td class="num">${rest[i * 2] ?? "—"}</td><td class="num">${rest[i * 2 + 1] ?? "—"}</td></tr>`).join("");
  box.innerHTML = `<div style="font-weight:700;margin-bottom:6px">使用統計（僅你可見的隱藏頁）</div>
    <div class="grid4" style="grid-template-columns:repeat(3,1fr)"><div class="tile"><div class="n">使用裝置數</div><div class="v num">${dev}</div></div><div class="tile"><div class="n">累計開啟</div><div class="v num">${opens}</div></div><div class="tile"><div class="n">輸入密碼登入</div><div class="v num">${logins}</div></div></div>
    <table class="stats"><tr><th>日期</th><th>當日裝置</th><th>當日開啟</th></tr>${rows}</table>
    <div class="muted" style="font-size:12px;margin-top:6px">裝置數＝每支手機／電腦只算一次（換瀏覽器或清除資料會重算）。自 12/28 起開始累計。</div>`;
}
async function gate() {
  let auth = null;
  try { const r = await fetch("auth.json", { cache: "no-cache" }); if (r.ok) auth = await r.json(); } catch (_) { /* 沒上鎖 */ }
  if (!auth || localStorage.getItem("auth") === auth.hash) {
    if (auth) track(false);
    if (auth && localStorage.getItem("terms") !== TERMS_VERSION) return askTerms(load);
    return load();
  }
  const box = $("#login");
  box.hidden = false;
  const ag = $("#loginAgree");
  ag.onchange = () => { $("#loginBtn").disabled = !ag.checked; };
  $("#loginPw").focus();
  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#loginBtn"), msg = $("#loginMsg");
    btn.disabled = true; btn.textContent = "驗證中…"; msg.textContent = "";
    const h = await pbkdf2($("#loginPw").value.trim(), auth.salt, auth.iter);
    if (!ag.checked) { msg.textContent = "請先勾選同意使用限制與免責聲明"; btn.disabled = true; btn.textContent = "登入"; return; }
    if (h === auth.hash) {
      localStorage.setItem("auth", h);
      localStorage.setItem("terms", TERMS_VERSION);
      box.hidden = true;
      track(true);
      load();
    } else {
      msg.textContent = "密碼不正確，請向轄區主管確認本季密碼";
      btn.disabled = false; btn.textContent = "登入";
      $("#loginPw").select();
    }
  };
}
gate();
