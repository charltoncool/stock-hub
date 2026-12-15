/* 複委託提詞器：讀取 data/*.json 並顯示。純前端，無外部套件。 */
"use strict";

const S = {
  data: null, bySym: {}, tab: "overview", market: "ALL",
  sub: { hot: "score", flows: "inst", earnings: "recent", themes: "chg5d" },
  watch: JSON.parse(localStorage.getItem("watch") || "[]"),
  current: null,
};
const MK = { US: "美股", JP: "日股", HK: "港股" };
const $ = (s) => document.querySelector(s);

/* ---------- 格式化 ---------- */
const cls = (x) => (x == null ? "flat" : x > 0 ? "up" : x < 0 ? "down" : "flat");
const pct = (x, d = 1) => (x == null ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(d)}%`);
const ratio = (x, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
const num = (x, d = 2) => (x == null ? "—" : x.toLocaleString("zh-TW", { maximumFractionDigits: d, minimumFractionDigits: x >= 1000 ? 0 : Math.min(d, 2) }));
function big(x) {
  if (x == null) return "—";
  const a = Math.abs(x);
  if (a >= 1e12) return (x / 1e12).toFixed(2) + " 兆";
  if (a >= 1e8) return (x / 1e8).toFixed(1) + " 億";
  if (a >= 1e4) return (x / 1e4).toFixed(1) + " 萬";
  return num(x, 0);
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const viewCls = (v) => (v.includes("多") ? "bull" : v.includes("空") ? "bear" : "neu");

function spark(arr, w = 64, h = 26) {
  if (!arr || arr.length < 2) return "";
  const min = Math.min(...arr), max = Math.max(...arr), r = max - min || 1;
  const pts = arr.map((v, i) => `${((i / (arr.length - 1)) * w).toFixed(1)},${(h - ((v - min) / r) * (h - 2) - 1).toFixed(1)}`).join(" ");
  const col = arr[arr.length - 1] >= arr[0] ? "var(--up)" : "var(--down)";
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="${col}" stroke-width="1.5" points="${pts}"/></svg>`;
}

/* ---------- 資料載入 ---------- */
async function load() {
  try {
    const r = await fetch("data/market.json", { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    S.data = await r.json();
  } catch (e) {
    $("#view").innerHTML = `<p class="loading">尚無資料。請到 GitHub 的 Actions 頁面執行「更新資料」工作。<br><small>${esc(e)}</small></p>`;
    return;
  }
  S.data.stocks.forEach((s) => (S.bySym[s.symbol] = s));
  const t = new Date(S.data.updated);
  $("#updated").textContent = `更新 ${t.toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`;
  const hash = location.hash.slice(1);
  if (hash.startsWith("s/")) openStock(decodeURIComponent(hash.slice(2)));
  render();
}

const inMkt = (s, mkt = S.market) => mkt === "ALL" || (mkt === "FCN" ? s.fcn : s.market === mkt);
function stocksIn(mkt = S.market) {
  return S.data.stocks.filter((s) => inMkt(s, mkt));
}

function stockRow(s, extra = "") {
  if (!s) return "";
  const hot = (s.hotScore >= 80 ? `<span class="tag hot">熱</span>` : "") + (s.fcn ? `<span class="tag">FCN</span>` : "");
  return `<div class="row" data-sym="${esc(s.symbol)}">
    <div class="nm"><b>${esc(s.name)}${hot}</b><span>${esc(s.symbol)} · ${MK[s.market]}</span></div>
    ${spark(s.spark)}
    <div class="px"><b>${num(s.price)}</b><span class="${cls(s.chg1d)}">${pct(s.chg1d, 2)}</span></div>
    ${extra ? `<div class="ex">${extra}</div>` : ""}
  </div>`;
}

function seg(key, opts) {
  return `<div class="seg" data-seg="${key}">${opts.map(([v, l]) => `<button data-v="${v}" class="${S.sub[key] === v ? "on" : ""}">${l}</button>`).join("")}</div>`;
}

/* ---------- 各分頁 ---------- */
function viewOverview() {
  const d = S.data;
  let h = "";
  const fcn = d.stocks.filter((s) => s.fcn).map((s) => s.symbol);
  const missingFcn = fcn.filter((x) => !S.watch.includes(x));
  const ws = S.watch.map((w) => S.bySym[w]).filter(Boolean).sort((a, b) => (b.chg1d ?? -999) - (a.chg1d ?? -999));
  h += `<h2>⭐ 自選股 <small>${ws.length} 檔，依今日漲跌排序</small></h2>`;
  h += `<div class="chips" style="margin:0 0 8px">${missingFcn.length ? `<button data-act="addfcn">＋ 全部 FCN 標的加入自選（${missingFcn.length} 檔）</button>` : ""}${ws.length ? `<button data-act="clearwatch">清空自選</button>` : ""}</div>`;
  h += ws.length ? `<div class="card">${ws.map((s) => stockRow(s)).join("")}</div>` : `<p class="empty">還沒有自選股。點個股右上角星號加入，或按上方按鈕一次加入全部 FCN 標的。</p>`;
  for (const m of ["US", "JP", "HK"]) {
    const mk = d.markets[m];
    if (!mk) continue;
    const idx = d.indices.filter((i) => i.group === m);
    h += `<h2>${MK[m]} <span class="view-badge ${viewCls(mk.view)}">${mk.view}</span></h2>
      <div class="grid3">${idx.map((i) => `<div class="tile"><div class="n">${esc(i.name)}</div><div class="v">${num(i.price, i.price > 1000 ? 0 : 2)}</div><div class="c ${cls(i.chg1d)}">${pct(i.chg1d, 2)} <span class="muted">月 ${pct(i.chg1m)}</span></div></div>`).join("")}</div>
      <div class="card" style="margin-top:8px">
        <div class="muted">站上月線比例 ${mk.breadth20.toFixed(0)}%</div><div class="bar"><i style="width:${mk.breadth20}%"></i></div>
        <ul class="notes">${mk.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>
      </div>`;
  }
  const macro = d.indices.filter((i) => i.group === "MACRO");
  h += `<h2>總經與資產</h2><div class="grid3">${macro.map((i) => `<div class="tile"><div class="n">${esc(i.name)}</div><div class="v">${num(i.price, 2)}</div><div class="c ${cls(i.chg1d)}">${pct(i.chg1d, 2)} <span class="muted">月 ${pct(i.chg1m)}</span></div></div>`).join("")}</div>`;
  h += `<p class="note">多空判斷為均線、市場廣度與 RSI 的規則式訊號，僅供研究參考，不構成投資建議。</p>`;
  h += `<p class="note" style="text-align:center;margin-top:20px">複委託提詞器 · 設計：王崇禮</p>`;
  return h;
}

function viewHot() {
  const key = S.sub.hot;
  let list = stocksIn();
  const sorters = {
    score: (a, b) => (b.hotScore ?? 0) - (a.hotScore ?? 0),
    up: (a, b) => (b.chg1d ?? -999) - (a.chg1d ?? -999),
    down: (a, b) => (a.chg1d ?? 999) - (b.chg1d ?? 999),
    vol: (a, b) => (b.volRatio ?? 0) - (a.volRatio ?? 0),
    w: (a, b) => (b.chg5d ?? -999) - (a.chg5d ?? -999),
  };
  list = [...list].sort(sorters[key]).slice(0, 30);
  const extra = (s) => key === "vol" ? `量 ${s.volRatio ? s.volRatio.toFixed(1) + "x" : "—"}` : key === "w" ? `<span class="${cls(s.chg5d)}">週 ${pct(s.chg5d)}</span>` : `熱度 ${s.hotScore ?? "—"}`;
  let h = seg("hot", [["score", "綜合熱度"], ["up", "漲幅"], ["down", "跌幅"], ["vol", "爆量"], ["w", "週強勢"]]);
  h += `<div class="card">${list.map((s) => stockRow(s, extra(s))).join("")}</div>`;
  h += `<p class="note">綜合熱度 = 量能放大(45%) + 漲跌幅度(35%) + 成交金額(20%)，在同市場追蹤股中排名。</p>`;
  const sc = S.data.usScreens || {};
  if (["ALL", "US", "FCN"].includes(S.market)) {
    const blocks = [["most_actives", "美股全市場成交最活躍"], ["day_gainers", "美股全市場漲幅榜"], ["day_losers", "美股全市場跌幅榜"]];
    for (const [k, t] of blocks) {
      if (!sc[k]?.length) continue;
      h += `<h2>${t} <small>Yahoo 篩選器</small></h2><div class="card">${sc[k].slice(0, 10).map((q) => `<div class="row" data-sym="${esc(q.symbol)}"><div class="nm"><b>${esc(q.symbol)}</b><span>${esc(q.name)}</span></div><div class="ex">市值 ${big(q.marketCap)}</div><div class="px"><b>${num(q.price)}</b><span class="${cls(q.chg1d)}">${pct(q.chg1d, 2)}</span></div></div>`).join("")}</div>`;
    }
  }
  return h;
}

function viewThemes() {
  const key = S.sub.themes;
  const avg = (rows, k) => { const v = rows.map((r) => r[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  // 依市場篩選成分股，並只用該市場的成分股重新計算題材表現
  const ts = S.data.themes.map((t) => {
    const mem = t.members.map((m) => S.bySym[m]).filter((s) => s && inMkt(s));
    if (!mem.length) return null;
    if (S.market === "ALL") return { ...t, mem };
    return { name: t.name, mem, chg1d: avg(mem, "chg1d"), chg5d: avg(mem, "chg5d"), chg1m: avg(mem, "chg1m"), chg3m: avg(mem, "chg3m"),
      above20: mem.filter((r) => r.ma20 && r.price > r.ma20).length / mem.length * 100 };
  }).filter(Boolean).sort((a, b) => (b[key] ?? -999) - (a[key] ?? -999));
  let h = seg("themes", [["chg1d", "今日"], ["chg5d", "近一週"], ["chg1m", "近一月"], ["chg3m", "近三月"]]);
  h += ts.map((t) => {
    const mem = [...t.mem].sort((a, b) => (b[key] ?? -999) - (a[key] ?? -999));
    return `<div class="card">
      <div style="display:flex;justify-content:space-between;align-items:baseline">
        <b>${esc(t.name)}</b><span class="${cls(t[key])}" style="font-weight:600">${pct(t[key])}</span></div>
      <div class="muted">日 ${pct(t.chg1d)} · 週 ${pct(t.chg5d)} · 月 ${pct(t.chg1m)} · 站上月線 ${t.above20.toFixed(0)}%</div>
      ${mem.map((s) => `<div class="row" data-sym="${esc(s.symbol)}" style="padding:6px 4px"><div class="nm"><b style="font-size:14px">${esc(s.name)}</b><span>${esc(s.symbol)} · ${MK[s.market]}</span></div><span class="${cls(s[key])}">${pct(s[key])}</span></div>`).join("")}
    </div>`;
  }).join("");
  return h;
}

function viewFlows() {
  const key = S.sub.flows;
  let list = stocksIn();
  let h = seg("flows", [["inst", "法人持股"], ["short", "放空比率"], ["insider", "內部人"], ["vol", "量能異常"], ["rating", "分析師"]]);
  const defs = {
    inst: { f: (s) => s.heldPercentInstitutions, x: (s) => `法人 ${ratio(s.heldPercentInstitutions, 0)}`, note: "法人持股比例（13F 申報彙整，每季更新）。比例高代表籌碼集中在機構手上。" },
    short: { f: (s) => s.shortPercentOfFloat, x: (s) => `空 ${ratio(s.shortPercentOfFloat)}${s.shortChange != null ? `<br><span class="${cls(s.shortChange)}">月 ${pct(s.shortChange, 0)}</span>` : ""}`, note: "放空股數占流通股比例與月變化（美股，每半月更新）。放空偏高且股價上漲時，可能出現軋空。" },
    insider: { f: (s) => s.insiderNet, x: (s) => `<span class="${cls(s.insiderNet)}">${big(s.insiderNet)}</span>`, note: "近 90 天內部人（董監經理人）買進金額減賣出金額，來源 SEC Form 4。高層賣股多為例行減持，買進較具參考性。" },
    vol: { f: (s) => s.volRatio, x: (s) => `${s.volRatio ? s.volRatio.toFixed(1) + "x" : "—"}`, note: "今日成交量 ÷ 近 20 日均量。大於 2 倍代表資金明顯進出。日股、港股目前以量能作為主要籌碼參考。" },
    rating: { f: (s) => (s.targetMeanPrice && s.price ? s.targetMeanPrice / s.price - 1 : null), x: (s) => `目標 ${num(s.targetMeanPrice)}<br><span class="${cls(s.targetMeanPrice / s.price - 1)}">${s.targetMeanPrice ? pct((s.targetMeanPrice / s.price - 1) * 100, 0) : "—"}</span>`, note: "分析師平均目標價與現價的差距（上漲空間）。" },
  };
  const def = defs[key];
  if (key === "insider" || key === "short") list = list.filter((s) => s.market === "US");
  list = list.filter((s) => def.f(s) != null).sort((a, b) => key === "insider" ? Math.abs(def.f(b)) - Math.abs(def.f(a)) : def.f(b) - def.f(a)).slice(0, 30);
  h += `<p class="note">${def.note}</p>`;
  h += list.length ? `<div class="card">${list.map((s) => stockRow(s, def.x(s))).join("")}</div>` : `<p class="empty">此市場暫無資料。</p>`;
  return h;
}

function viewEarnings() {
  const key = S.sub.earnings;
  let h = seg("earnings", [["recent", "最新財報"], ["upcoming", "即將公布"], ["growth", "營收成長"]]);
  const list = stocksIn();
  if (key === "upcoming") {
    const up = (S.data.earningsUpcoming || []).filter((e) => S.bySym[e.symbol] && inMkt(S.bySym[e.symbol]));
    h += up.length ? `<div class="card">${up.map((e) => stockRow(S.bySym[e.symbol], e.date.slice(5))).join("")}</div>` : `<p class="empty">未來 45 天追蹤股沒有已排定的財報。</p>`;
    return h;
  }
  let rows = list.filter((s) => s.lastQuarter);
  if (key === "recent") rows.sort((a, b) => (b.lastReportDate || b.lastQuarter).localeCompare(a.lastReportDate || a.lastQuarter));
  else rows.sort((a, b) => (b.revYoY ?? -999) - (a.revYoY ?? -999));
  h += `<div class="card scroll-x"><table><tr><th>股票</th><th>季度</th><th>營收</th><th>營收YoY</th><th>EPS</th><th>EPS YoY</th><th>驚喜</th></tr>
    ${rows.map((s) => `<tr class="row-link" data-sym="${esc(s.symbol)}"><td>${esc(s.name)}</td><td>${esc(s.lastQuarter.slice(0, 7))}</td><td>${big(s.lastRevenue)}</td>
      <td class="${cls(s.revYoY)}">${pct(s.revYoY)}</td><td>${num(s.lastEps)}</td><td class="${cls(s.epsYoY)}">${pct(s.epsYoY, 0)}</td><td class="${cls(s.lastSurprise)}">${pct(s.lastSurprise)}</td></tr>`).join("")}
  </table></div><p class="note">營收以當地貨幣計。驚喜 = 實際 EPS 相對分析師預估的差距。日港股財報頻率與欄位較少，部分為空白。</p>`;
  return h;
}

const VIEWS = { overview: viewOverview, hot: viewHot, themes: viewThemes, flows: viewFlows, earnings: viewEarnings };

function render() {
  if (!S.data) return;
  $("#marketFilter").hidden = S.tab === "overview";
  $("#view").innerHTML = VIEWS[S.tab]();
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab));
  document.querySelectorAll("#marketFilter button").forEach((b) => b.classList.toggle("on", b.dataset.m === S.market));
}

/* ---------- 個股頁 ---------- */
function lineChart(hist, w = 340, h = 170) {
  if (!hist || hist.c.length < 2) return "";
  const c = hist.c, n = c.length;
  const ma = (k) => c.map((_, i) => (i >= k - 1 ? c.slice(i - k + 1, i + 1).reduce((a, b) => a + b, 0) / k : null));
  const m20 = ma(20), m60 = ma(60);
  const all = c.concat(m20.filter((x) => x != null), m60.filter((x) => x != null));
  const min = Math.min(...all), max = Math.max(...all), r = max - min || 1;
  const X = (i) => ((i / (n - 1)) * (w - 40)).toFixed(1), Y = (v) => (h - 18 - ((v - min) / r) * (h - 28)).toFixed(1);
  const path = (arr) => arr.map((v, i) => (v == null ? "" : `${X(i)},${Y(v)}`)).filter(Boolean).join(" ");
  const col = c[n - 1] >= c[0] ? "var(--up)" : "var(--down)";
  return `<svg viewBox="0 0 ${w} ${h}" width="100%">
    <polyline fill="none" stroke="${col}" stroke-width="1.6" points="${path(c)}"/>
    <polyline fill="none" stroke="#f5b041" stroke-width="1" opacity=".8" points="${path(m20)}"/>
    <polyline fill="none" stroke="#4ea1ff" stroke-width="1" opacity=".8" points="${path(m60)}"/>
    <text x="${w - 36}" y="${Number(Y(max)) + 4}" fill="#8b98a5" font-size="10">${num(max, 1)}</text>
    <text x="${w - 36}" y="${Number(Y(min))}" fill="#8b98a5" font-size="10">${num(min, 1)}</text>
    <text x="0" y="${h - 2}" fill="#8b98a5" font-size="10">${hist.d[0]}</text>
    <text x="${w - 100}" y="${h - 2}" fill="#8b98a5" font-size="10">${hist.d[n - 1]}</text>
  </svg><div class="muted">— 收盤 <span style="color:#f5b041">— 月線</span> <span style="color:#4ea1ff">— 季線</span></div>`;
}

function barChart(periods, vals, w = 340, h = 120) {
  if (!vals || !vals.some((v) => v != null)) return "";
  const max = Math.max(...vals.map((v) => Math.abs(v || 0))) || 1;
  const bw = (w / vals.length) * 0.6;
  return `<svg viewBox="0 0 ${w} ${h}" width="100%">${vals.map((v, i) => {
    const bh = ((Math.abs(v || 0)) / max) * (h - 30), x = (i + 0.2) * (w / vals.length);
    return `<rect x="${x}" y="${h - 16 - bh}" width="${bw}" height="${bh}" rx="2" fill="${v < 0 ? "var(--down)" : "var(--accent)"}"/>
      <text x="${x + bw / 2}" y="${h - 3}" fill="#8b98a5" font-size="9" text-anchor="middle">${periods[i].slice(2, 7)}</text>
      <text x="${x + bw / 2}" y="${h - 19 - bh}" fill="#e6edf3" font-size="9" text-anchor="middle">${big(v).replace(" ", "")}</text>`;
  }).join("")}</svg>`;
}

const REC = { strong_buy: "強力買進", buy: "買進", hold: "持有", underperform: "表現落後", sell: "賣出", none: "—" };

async function openStock(sym) {
  S.current = sym;
  location.hash = "s/" + encodeURIComponent(sym);
  $("#sheet").hidden = false;
  document.body.style.overflow = "hidden";
  updateStar();
  const s = S.bySym[sym];
  const body = $("#sheetBody");
  body.innerHTML = s ? header(s) + `<p class="loading">載入詳細資料…</p>` : `<p class="loading">${esc(sym)} 目前沒有追蹤這檔股票。想看的話告訴 Claude，就會幫你加進追蹤清單。</p>`;
  if (!s) return;
  let d = null;
  try {
    const r = await fetch(`data/details/${encodeURIComponent(sym)}.json`, { cache: "no-cache" });
    if (r.ok) d = await r.json();
  } catch (_) { /* 離線 */ }
  if (S.current !== sym) return;
  body.innerHTML = header(s) + (d ? detail(s, d) : `<p class="empty">尚無詳細資料。</p>`);
}

function header(s) {
  return `<div class="muted">${esc(s.symbol)} · ${MK[s.market]} · ${esc(s.currency)}</div>
    <div style="font-size:20px;font-weight:700">${esc(s.name)}</div>
    <div><span class="big-price">${num(s.price)}</span> <span class="${cls(s.chg1d)}" style="font-size:17px">${pct(s.chg1d, 2)}</span>
    <span class="tag">${esc(s.trend)}</span></div>
    <div class="grid3" style="margin-top:8px">
      <div class="tile"><div class="n">近一週</div><div class="v ${cls(s.chg5d)}">${pct(s.chg5d)}</div></div>
      <div class="tile"><div class="n">近一月</div><div class="v ${cls(s.chg1m)}">${pct(s.chg1m)}</div></div>
      <div class="tile"><div class="n">今年來</div><div class="v ${cls(s.chgytd)}">${pct(s.chgytd)}</div></div>
    </div>`;
}

function detail(s, d) {
  const i = d.info || {};
  let h = `<div class="chart-wrap">${lineChart(d.history)}</div>`;
  h += `<h3>關鍵數據</h3><div class="kv">
    <div><span>市值</span><span>${big(i.marketCap)}</span></div>
    <div><span>本益比</span><span>${num(i.trailingPE, 1)}</span></div>
    <div><span>預估本益比</span><span>${num(i.forwardPE, 1)}</span></div>
    <div><span>股價淨值比</span><span>${num(i.priceToBook, 1)}</span></div>
    <div><span>殖利率</span><span>${i.dividendYield != null ? num(i.dividendYield, 2) + "%" : "—"}</span></div>
    <div><span>Beta</span><span>${num(i.beta, 2)}</span></div>
    <div><span>毛利率</span><span>${ratio(i.grossMargins)}</span></div>
    <div><span>營益率</span><span>${ratio(i.operatingMargins)}</span></div>
    <div><span>ROE</span><span>${ratio(i.returnOnEquity)}</span></div>
    <div><span>營收成長</span><span class="${cls(i.revenueGrowth)}">${ratio(i.revenueGrowth)}</span></div>
    <div><span>52週高</span><span>${num(s.high52)}</span></div>
    <div><span>距高點</span><span class="${cls(s.fromHigh)}">${pct(s.fromHigh)}</span></div>
    <div><span>RSI(14)</span><span>${num(s.rsi, 0)}</span></div>
    <div><span>量能倍數</span><span>${s.volRatio ? s.volRatio.toFixed(2) + "x" : "—"}</span></div>
  </div>`;
  if (i.sector) h += `<p class="note">${esc(i.sector)} / ${esc(i.industry || "")}</p>`;

  const q = d.quarterly, a = d.annual;
  const fin = q && q.revenue ? q : a;
  if (fin && fin.revenue) {
    h += `<h3>${fin === q ? "季" : "年度"}營收（${esc(i.currency || s.currency)}）</h3>${barChart(fin.periods, fin.revenue)}`;
    h += `<div class="card scroll-x"><table><tr><th>期間</th>${fin.periods.map((p) => `<th>${p.slice(0, 7)}</th>`).join("")}</tr>
      ${[["revenue", "營收"], ["grossProfit", "毛利"], ["operatingIncome", "營業利益"], ["netIncome", "淨利"], ["eps", "EPS"]].filter(([k]) => fin[k]).map(([k, l]) =>
        `<tr><td>${l}</td>${fin[k].map((v) => `<td>${k === "eps" ? num(v) : big(v)}</td>`).join("")}</tr>`).join("")}
    </table></div>`;
  }
  const er = (d.earnings || []).filter((e) => e.actual != null || e.estimate != null);
  if (er.length) {
    h += `<h3>EPS 實際 vs 預估</h3><div class="card"><table><tr><th>公布日</th><th>預估</th><th>實際</th><th>驚喜</th></tr>
      ${er.map((e) => `<tr><td>${e.date}</td><td>${num(e.estimate)}</td><td>${num(e.actual)}</td><td class="${cls(e.surprise)}">${pct(e.surprise)}</td></tr>`).join("")}</table></div>`;
  }
  if (d.calendar && d.calendar.earningsDate) {
    h += `<p class="note">下次財報：<b>${esc(d.calendar.earningsDate)}</b>${d.calendar.epsAvg != null ? `，EPS 預估 ${num(d.calendar.epsAvg)}` : ""}${d.calendar.revenueAvg != null ? `，營收預估 ${big(d.calendar.revenueAvg)}` : ""}</p>`;
  }

  h += `<h3>籌碼結構</h3><div class="kv">
    <div><span>法人持股</span><span>${ratio(i.heldPercentInstitutions)}</span></div>
    <div><span>內部人持股</span><span>${ratio(i.heldPercentInsiders)}</span></div>
    <div><span>放空占流通股</span><span>${ratio(i.shortPercentOfFloat)}</span></div>
    <div><span>空單回補天數</span><span>${num(i.shortRatio, 1)}</span></div>
    <div><span>放空月變化</span><span class="${cls(s.shortChange)}">${pct(s.shortChange)}</span></div>
    <div><span>分析師人數</span><span>${i.numberOfAnalystOpinions ?? "—"}</span></div>
    <div><span>評等</span><span>${REC[i.recommendationKey] || "—"}</span></div>
    <div><span>平均目標價</span><span>${num(i.targetMeanPrice)}</span></div>
  </div>`;
  if (d.insiderSummary) {
    const x = d.insiderSummary;
    h += `<p class="note">近 90 天內部人：買進 ${x.buyCount} 筆 ${big(x.buyValue)}、賣出 ${x.sellCount} 筆 ${big(x.sellValue)}</p>`;
  }
  if (d.institutions && d.institutions.length) {
    h += `<div class="card scroll-x"><table><tr><th>前十大法人</th><th>持股%</th><th>季變動</th></tr>
      ${d.institutions.map((r) => `<tr><td>${esc(r.Holder)}</td><td>${ratio(r.pctHeld, 2)}</td><td class="${cls(r.pctChange)}">${r.pctChange != null ? pct(r.pctChange * 100) : "—"}</td></tr>`).join("")}</table></div>`;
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
    h += `<h3>最新新聞</h3><div class="news">${d.news.map((n) => `<a href="${esc(n.url || "#")}" target="_blank" rel="noopener">${esc(n.title)}<small>${esc(n.publisher || "")} ${esc(String(n.time || "").slice(0, 10))}</small></a>`).join("")}</div>`;
  }
  h += `<p class="note">資料更新：${esc(d.updated || "")}。來源 Yahoo Finance，可能延遲或有誤，下單前請以券商報價為準。</p>`;
  return h;
}

function closeSheet() {
  $("#sheet").hidden = true;
  document.body.style.overflow = "";
  S.current = null;
  if (location.hash) history.replaceState(null, "", location.pathname);
  render();
}

function updateStar() {
  $("#starBtn").textContent = S.watch.includes(S.current) ? "★" : "☆";
}

/* ---------- 事件 ---------- */
document.addEventListener("click", (e) => {
  const tab = e.target.closest("#tabs button");
  if (tab) { S.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const mf = e.target.closest("#marketFilter button");
  if (mf) { S.market = mf.dataset.m; render(); return; }
  const sg = e.target.closest(".seg button");
  if (sg) { S.sub[sg.parentElement.dataset.seg] = sg.dataset.v; render(); return; }
  const act = e.target.closest("[data-act]");
  if (act) {
    if (act.dataset.act === "addfcn") S.data.stocks.forEach((s) => s.fcn && !S.watch.includes(s.symbol) && S.watch.push(s.symbol));
    if (act.dataset.act === "clearwatch") { if (!confirmClear()) return; S.watch = []; }
    localStorage.setItem("watch", JSON.stringify(S.watch));
    render();
    return;
  }
  const row = e.target.closest("[data-sym]");
  if (row) { $("#searchResults").hidden = true; $("#search").value = ""; openStock(row.dataset.sym); }
});
function confirmClear() {
  const b = document.querySelector('[data-act="clearwatch"]');
  if (b.dataset.armed) return true;
  b.dataset.armed = "1"; b.textContent = "再按一次確認清空";
  setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "清空自選"; } }, 3000);
  return false;
}
$("#sheetClose").onclick = closeSheet;
$("#starBtn").onclick = () => {
  const i = S.watch.indexOf(S.current);
  if (i >= 0) S.watch.splice(i, 1); else S.watch.push(S.current);
  localStorage.setItem("watch", JSON.stringify(S.watch));
  updateStar();
};
window.addEventListener("hashchange", () => { if (!location.hash && !$("#sheet").hidden) closeSheet(); });
$("#search").addEventListener("input", (e) => {
  const q = e.target.value.trim().toLowerCase();
  const box = $("#searchResults");
  if (!q || !S.data) { box.hidden = true; return; }
  const hits = S.data.stocks.filter((s) => s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q)).slice(0, 12);
  box.innerHTML = hits.length ? hits.map((s) => `<div data-sym="${esc(s.symbol)}"><b>${esc(s.name)}</b> <span class="muted">${esc(s.symbol)}</span> <span class="${cls(s.chg1d)}">${pct(s.chg1d, 2)}</span></div>`).join("") : `<div class="muted">找不到這檔股票，目前只追蹤約 140 檔美日港股。想加哪一檔告訴 Claude 即可。</div>`;
  box.hidden = false;
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
load();
