"""抓取美日港股資料並輸出成 data/*.json，供網頁 App 讀取。

由 GitHub Actions 定時執行；本機也可以執行：
    pip install -r scripts/requirements.txt
    python scripts/fetch.py            # 全部
    python scripts/fetch.py --no-details   # 只更新行情（較快）
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import sys
import time
import traceback

import numpy as np
import pandas as pd
import yfinance as yf

sys.path.insert(0, os.path.dirname(__file__))
from universe import CURRENCY, FCN, INDICES, MARKET_INDEX, STOCKS, THEMES  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA = os.path.join(ROOT, "data")
DETAILS = os.path.join(DATA, "details")


# ---------------------------------------------------------------- helpers
def clean(o):
    """把 numpy / pandas / NaN 轉成可寫入 JSON 的型別。"""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return None if math.isnan(f) or math.isinf(f) else round(f, 4)
    if isinstance(o, (pd.Timestamp, dt.datetime, dt.date)):
        return o.strftime("%Y-%m-%d")
    if isinstance(o, np.bool_):
        return bool(o)
    if o is pd.NaT:
        return None
    return o


def write_json(path, obj):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(clean(obj), f, ensure_ascii=False, separators=(",", ":"))


def pct(a, b):
    try:
        if a is None or b is None or b == 0 or pd.isna(a) or pd.isna(b):
            return None
        return (a / b - 1) * 100
    except Exception:
        return None


def safe(fn, default=None):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        print(f"  ! {getattr(fn, '__name__', 'call')}: {type(e).__name__}: {str(e)[:120]}")
        return default


def rsi(close: pd.Series, n=14):
    d = close.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up / dn.replace(0, np.nan)
    return float((100 - 100 / (1 + rs)).iloc[-1])


def indicators(df: pd.DataFrame):
    """由日線計算漲跌幅、均線、量能等指標。"""
    df = df.dropna(subset=["Close"])
    if len(df) < 5:
        return None
    c, v = df["Close"], df.get("Volume")
    last = float(c.iloc[-1])

    def back(n):
        return float(c.iloc[-1 - n]) if len(c) > n else None

    prev_year = c[c.index.year < c.index[-1].year]
    ytd_base = float(prev_year.iloc[-1]) if len(prev_year) else None
    ma = {n: float(c.rolling(n).mean().iloc[-1]) if len(c) >= n else None for n in (20, 60, 120, 200)}
    out = {
        "price": last,
        "date": c.index[-1].strftime("%Y-%m-%d"),
        "chg1d": pct(last, back(1)), "chg5d": pct(last, back(5)),
        "chg1m": pct(last, back(21)), "chg3m": pct(last, back(63)),
        "chgytd": pct(last, ytd_base),
        "high52": float(c.tail(252).max()), "low52": float(c.tail(252).min()),
        "ma20": ma[20], "ma60": ma[60], "ma120": ma[120], "ma200": ma[200],
        "rsi": rsi(c) if len(c) > 20 else None,
        "spark": [round(float(x), 4) for x in c.tail(60)],
    }
    out["fromHigh"] = pct(last, out["high52"])
    if v is not None and v.notna().sum() > 20 and v.iloc[-1] > 0:
        avg20 = float(v.iloc[-21:-1].mean())
        out["volume"] = float(v.iloc[-1])
        out["volRatio"] = float(v.iloc[-1] / avg20) if avg20 else None
        out["turnover"] = float(v.iloc[-1] * last)
    # 趨勢判斷
    score = 0
    for k in ("ma20", "ma60", "ma200"):
        if out[k]:
            score += 1 if last > out[k] else -1
    if out["ma20"] and out["ma60"]:
        score += 1 if out["ma20"] > out["ma60"] else -1
    out["trendScore"] = score
    out["trend"] = "多頭" if score >= 3 else "偏多" if score >= 1 else "空頭" if score <= -3 else "偏空" if score <= -1 else "盤整"
    return out


def merge_frame(frames, t, got):
    """把新抓到的幾天日線併進舊資料（同一天以新的為準）。"""
    base = frames[t].copy()
    base.index = pd.to_datetime(base.index).tz_localize(None) if getattr(base.index, "tz", None) else base.index
    got = got.copy()
    got.index = got.index.tz_localize(None) if got.index.tz is not None else got.index
    got.index = got.index.normalize()
    base.index = pd.DatetimeIndex(base.index).normalize()
    cols = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in base.columns and c in got.columns]
    merged = pd.concat([base[cols], got[cols]])
    frames[t] = merged[~merged.index.duplicated(keep="last")].sort_index()


def download(tickers, period="2y"):
    print(f"下載 {len(tickers)} 檔日線…")
    raw = yf.download(tickers, period=period, interval="1d", group_by="ticker",
                      auto_adjust=True, threads=True, progress=False)
    frames = {}
    for t in tickers:
        try:
            df = raw[t] if isinstance(raw.columns, pd.MultiIndex) else raw
            df = df.dropna(how="all")
            if len(df):
                frames[t] = df
        except KeyError:
            pass
    # 批次下載偶爾少了最後一天（某些代號最新一筆是空值），同市場比別人舊的就逐一重抓
    def mkt(t):
        if t in INDICES:
            return INDICES[t][0]
        return "JP" if t.endswith(".T") else "HK" if t.endswith(".HK") else "US"

    def merge(t, got):
        merge_frame(frames, t, got)
    latest = {}
    # 以個股＋該市場指數的最新日期為準（曾發生所有個股整批停在前一天、只有指數是新的）
    equity = {t: df for t, df in frames.items() if t in STOCKS or INDICES.get(t, ("",))[0] in ("US", "JP", "HK")}
    for t, df in equity.items():
        d = df.dropna(subset=["Close"]).index[-1].date() if df["Close"].notna().any() else None
        if d and (mkt(t) not in latest or d > latest[mkt(t)]):
            latest[mkt(t)] = d
    stale = [t for t, df in equity.items() if not df["Close"].notna().any()
             or df.dropna(subset=["Close"]).index[-1].date() < latest.get(mkt(t), dt.date.min)]
    if stale:
        print(f"補抓最新一日：{len(stale)} 檔")
    fixed = 0
    if len(stale) > 5:  # 很多檔都舊：先整批用短區間重抓一次
        raw2 = safe(lambda: yf.download(stale, period="1mo", interval="1d", group_by="ticker",
                                        auto_adjust=True, threads=True, progress=False))
        if isinstance(raw2, pd.DataFrame) and len(raw2):
            still = []
            for t in stale:
                try:
                    df = (raw2[t] if isinstance(raw2.columns, pd.MultiIndex) else raw2).dropna(subset=["Close"])
                except KeyError:
                    df = None
                old_last = frames[t].dropna(subset=["Close"]).index[-1].date() if frames[t]["Close"].notna().any() else dt.date.min
                if df is not None and len(df) and df.index[-1].date() > old_last:
                    merge(t, df)
                    fixed += 1
                else:
                    still.append(t)
            print(f"整批重抓更新 {len(stale) - len(still)} 檔")
            stale = still
    for t in stale:
        old_last = frames[t].dropna(subset=["Close"]).index[-1].date() if frames[t]["Close"].notna().any() else dt.date.min
        got = None
        for how in ("history", "download"):
            if how == "history":
                df = safe(lambda: yf.Ticker(t).history(period="1mo", auto_adjust=True))
            else:
                df = safe(lambda: yf.download(t, period="1mo", auto_adjust=True, progress=False, multi_level_index=False))
            if isinstance(df, pd.DataFrame) and len(df):
                df = df.dropna(subset=["Close"])
                if len(df) and df.index[-1].date() > old_last:
                    got = df
                    break
            time.sleep(0.3)
        if got is None:  # 日線還沒出來時，用即時報價（regularMarket）補一根當日資料
            info = safe(lambda: yf.Ticker(t).info, {}) or {}
            ts, px = info.get("regularMarketTime"), info.get("regularMarketPrice")
            if ts and px:
                day = pd.Timestamp(ts, unit="s", tz="UTC").tz_convert(
                    "America/New_York" if mkt(t) == "US" else "Asia/Tokyo" if mkt(t) == "JP" else "Asia/Hong_Kong").date()
                if day > old_last:
                    got = pd.DataFrame({"Open": [info.get("regularMarketOpen", px)], "High": [info.get("regularMarketDayHigh", px)],
                                        "Low": [info.get("regularMarketDayLow", px)], "Close": [px],
                                        "Volume": [info.get("regularMarketVolume", 0)]}, index=pd.DatetimeIndex([pd.Timestamp(day)]))
        if got is not None:
            merge(t, got)
            fixed += 1
        else:
            print(f"  ! {t} 仍停在 {old_last}")
    if fixed or stale:
        print(f"補抓完成：共 {fixed} 檔更新到最新")
    missing = [t for t in tickers if t not in frames]
    for t in missing:  # 批次下載偶爾漏掉個別代號，逐一補抓
        time.sleep(1)
        df = safe(lambda: yf.Ticker(t).history(period=period, auto_adjust=True))
        if isinstance(df, pd.DataFrame) and len(df):
            frames[t] = df
        else:
            print(f"  ! 無資料 {t}")
    return frames


def rank_pct(values):
    s = pd.Series(values, dtype="float64")
    return s.rank(pct=True).fillna(0).tolist()


# ---------------------------------------------------------------- market overview
def money_flow(df, fx, n=30):
    """量價推估資金流（百萬美元/日）：成交金額 × 漲跌強度（以 ±2% 為滿檔）。
    美日港沒有每日公布的法人買賣超，這是用成交量與價格推估的資金方向。"""
    df = df.dropna(subset=["Close"])
    if "Volume" not in df or len(df) < n + 1:
        return None
    c, v = df["Close"], df["Volume"].fillna(0)
    ret = c.pct_change()
    flow = (c * v * fx / 1e6) * (ret / 0.02).clip(-1, 1)
    tail = flow.tail(n)
    return {"flows": [round(float(x), 1) for x in tail.fillna(0)],
            "flowDates": [x.strftime("%Y-%m-%d") for x in tail.index],
            "turnover5": float((c * v * fx / 1e6).tail(5).sum())}


def build_market(frames, br=None):
    br = br or {}
    stocks, indices = [], []
    jpy = frames.get("JPY=X")
    fx = {"US": 1.0, "HK": 1 / 7.8,
          "JP": 1 / float(jpy["Close"].dropna().iloc[-1]) if jpy is not None else 1 / 150}
    for sym, (grp, name) in INDICES.items():
        ind = frames.get(sym) is not None and indicators(frames[sym])
        if ind:
            indices.append({"symbol": sym, "group": grp, "name": name, **ind})

    for sym, (mkt, name) in STOCKS.items():
        ind = frames.get(sym) is not None and indicators(frames[sym])
        if ind:
            mf = money_flow(frames[sym], fx[mkt]) or {}
            if mf:
                mf["flow1d"] = mf["flows"][-1]
                mf["flow5d"] = round(sum(mf["flows"][-5:]), 1)
                mf["flow20d"] = round(sum(mf["flows"][-20:]), 1)
            stocks.append({"symbol": sym, "market": mkt, "name": name, "currency": CURRENCY[mkt],
                           "fcn": sym in FCN, **ind, **mf})

    # 熱門度：量能放大 + 漲跌幅絕對值 + 成交金額
    hot = {}
    for mkt in ("US", "JP", "HK"):
        rows = [s for s in stocks if s["market"] == mkt]
        r1 = rank_pct([s.get("volRatio") for s in rows])
        r2 = rank_pct([abs(s["chg1d"]) if s.get("chg1d") is not None else None for s in rows])
        r3 = rank_pct([s.get("turnover") for s in rows])
        for s, a, b, c in zip(rows, r1, r2, r3):
            s["hotScore"] = round((0.45 * a + 0.35 * b + 0.2 * c) * 100, 1)
        hot[mkt] = [s["symbol"] for s in sorted(rows, key=lambda x: -x["hotScore"])]

    by_sym = {s["symbol"]: s for s in stocks}
    themes = []
    for name, members in THEMES.items():
        rows = [by_sym[m] for m in members if m in by_sym]
        if not rows:
            continue

        def avg(k):
            vals = [r[k] for r in rows if r.get(k) is not None]
            return sum(vals) / len(vals) if vals else None

        best = max(rows, key=lambda r: r.get("chg5d") or -999)
        themes.append({
            "name": name, "members": [r["symbol"] for r in rows],
            "chg1d": avg("chg1d"), "chg5d": avg("chg5d"), "chg1m": avg("chg1m"), "chg3m": avg("chg3m"),
            "above20": sum(1 for r in rows if r.get("ma20") and r["price"] > r["ma20"]) / len(rows) * 100,
            "leader": best["symbol"],
        })
    themes.sort(key=lambda t: -(t["chg5d"] or -999))

    markets = {}
    idx_by = {i["symbol"]: i for i in indices}
    vix = idx_by.get("^VIX")
    tnx = idx_by.get("^TNX")
    for mkt in ("US", "JP", "HK"):
        rows = [s for s in stocks if s["market"] == mkt]
        idx = idx_by.get(MARKET_INDEX[mkt])
        n = len(rows) or 1
        bm = br.get(mkt)
        if bm:  # 指數成分股（較客觀）
            b20, b60, up, total, src = bm["breadth20"], bm["breadth60"], bm["up"], bm["total"], bm["source"]
        else:  # 退而求其次：App 追蹤股
            b20 = sum(1 for s in rows if s.get("ma20") and s["price"] > s["ma20"]) / n * 100
            b60 = sum(1 for s in rows if s.get("ma60") and s["price"] > s["ma60"]) / n * 100
            up = sum(1 for s in rows if (s.get("chg1d") or 0) > 0)
            total, src = len(rows), "App 追蹤股"
        score = (idx["trendScore"] if idx else 0) + (1 if b20 > 60 else -1 if b20 < 40 else 0) + (1 if b60 > 60 else -1 if b60 < 40 else 0)
        notes = []
        if idx:
            notes.append(f"{INDICES[MARKET_INDEX[mkt]][1]} 收 {idx['price']:,.0f}，日 {fmt(idx['chg1d'])}、週 {fmt(idx['chg5d'])}、月 {fmt(idx['chg1m'])}，趨勢「{idx['trend']}」。")
            if idx.get("rsi"):
                if idx["rsi"] > 70:
                    notes.append(f"指數 RSI {idx['rsi']:.0f} 進入過熱區，追高宜分批。")
                elif idx["rsi"] < 30:
                    notes.append(f"指數 RSI {idx['rsi']:.0f} 進入超賣區，留意反彈機會。")
            if idx.get("fromHigh") is not None:
                notes.append(f"距 52 週高點 {fmt(idx['fromHigh'])}。")
        notes.append(f"{src}中 {b20:.0f}% 站上月線、{b60:.0f}% 站上季線；最近交易日 {up}/{total} 檔上漲。")
        if mkt == "US" and vix:
            lvl = "偏高，市場情緒緊張" if vix["price"] > 25 else "偏低，情緒樂觀" if vix["price"] < 15 else "中性"
            notes.append(f"VIX {vix['price']:.1f}（{lvl}）。")
        if mkt == "US" and tnx and tnx.get("chg5d") is not None:
            notes.append(f"美10年債殖利率 {tnx['price']:.2f}%，週變動 {fmt(tnx['chg5d'])}。")
        if mkt == "JP":
            jpy = idx_by.get("JPY=X")
            if jpy:
                notes.append(f"美元/日圓 {jpy['price']:.1f}，月變動 {fmt(jpy['chg1m'])}（日圓走貶通常有利出口股）。")
        mts = [t for t in themes if any(STOCKS.get(m, ("",))[0] == mkt for m in t["members"])]
        if mts:
            notes.append(f"本週強勢題材：{mts[0]['name']}（{fmt(mts[0]['chg5d'])}）；弱勢：{mts[-1]['name']}（{fmt(mts[-1]['chg5d'])}）。")
        markets[mkt] = {
            "score": score,
            "view": "偏多" if score >= 3 else "中性偏多" if score >= 1 else "偏空" if score <= -3 else "中性偏空" if score <= -1 else "中性",
            "breadth20": b20, "breadth60": b60, "up": up, "total": total, "breadthSrc": src,
            "upRatio": up / max(total, 1) * 100, "rsiAvg": (bm or {}).get("rsi"), "notes": notes,
        }
    # 市場情緒 0（恐慌）～100（貪婪）：市場廣度、RSI、VIX、漲跌家數
    all_rsi = [x["rsi"] for x in stocks if x.get("rsi")]
    b20 = sum(1 for x in stocks if x.get("ma20") and x["price"] > x["ma20"]) / max(len(stocks), 1) * 100
    upr = sum(1 for x in stocks if (x.get("chg1d") or 0) > 0) / max(len(stocks), 1) * 100
    rsi_avg = sum(all_rsi) / len(all_rsi) if all_rsi else 50
    if br.get("US"):  # 美股情緒改用 S&P 500 成分股
        b20, upr, rsi_avg = br["US"]["breadth20"], br["US"]["upRatio"], br["US"]["rsi"] or rsi_avg
    vix_s = max(0, min(100, (35 - vix["price"]) / 23 * 100)) if vix else 50
    sentiment = round(0.35 * b20 + 0.25 * (rsi_avg - 20) / 60 * 100 + 0.25 * vix_s + 0.15 * upr)
    sentiment = max(0, min(100, sentiment))
    return {"indices": indices, "stocks": stocks, "hot": hot, "themes": themes, "markets": markets,
            "sentiment": {"score": sentiment, "breadth20": b20, "upRatio": upr, "rsi": rsi_avg,
                          "label": "極度恐慌" if sentiment < 20 else "恐慌" if sentiment < 40 else "中性" if sentiment <= 60 else "樂觀" if sentiment <= 80 else "極度樂觀"}}


def fmt(x):
    return "—" if x is None else f"{x:+.1f}%"


# ---------------------------------------------------------------- US screeners
def us_screens():
    out = {}
    for key in ("most_actives", "day_gainers", "day_losers", "most_shorted_stocks"):
        res = safe(lambda: yf.screen(key, count=15), {})
        rows = []
        for q in (res or {}).get("quotes", []):
            rows.append({
                "symbol": q.get("symbol"), "name": q.get("shortName") or q.get("longName"),
                "price": q.get("regularMarketPrice"), "chg1d": q.get("regularMarketChangePercent"),
                "volume": q.get("regularMarketVolume"), "marketCap": q.get("marketCap"),
            })
        out[key] = rows
        time.sleep(0.5)
    return out


# ---------------------------------------------------------------- per-stock details
INFO_KEYS = [
    "longName", "sector", "industry", "marketCap", "trailingPE", "forwardPE", "priceToBook",
    "pegRatio", "dividendYield", "beta", "profitMargins", "grossMargins", "operatingMargins",
    "revenueGrowth", "earningsGrowth", "returnOnEquity", "debtToEquity", "freeCashflow",
    "heldPercentInstitutions", "heldPercentInsiders", "shortPercentOfFloat", "shortRatio",
    "sharesShort", "sharesShortPriorMonth", "floatShares", "recommendationKey",
    "recommendationMean", "targetMeanPrice", "targetHighPrice", "targetLowPrice",
    "numberOfAnalystOpinions", "averageVolume", "averageVolume10days", "currency",
    "earningsTimestamp", "trailingEps", "forwardEps", "website",
]

FIN_ROWS = {
    "revenue": ["Total Revenue", "Operating Revenue"],
    "grossProfit": ["Gross Profit"],
    "operatingIncome": ["Operating Income"],
    "netIncome": ["Net Income", "Net Income Common Stockholders"],
    "eps": ["Diluted EPS", "Basic EPS"],
}


def financial_table(df: pd.DataFrame):
    if df is None or df.empty:
        return None
    cols = sorted(df.columns)[-8:]
    out = {"periods": [c.strftime("%Y-%m-%d") for c in cols]}
    for key, names in FIN_ROWS.items():
        for n in names:
            if n in df.index:
                out[key] = [None if pd.isna(df.at[n, c]) else float(df.at[n, c]) for c in cols]
                break
    return out


# ---------------------------------------------------------------- 新聞標題中譯（有快取）
TRANS_PATH = os.path.join(DATA, "translations.json")
TRANS = {}


def _gtx(texts):
    """一次翻譯多則標題（以換行分隔），回傳同長度的清單。"""
    import requests
    r = requests.post("https://translate.googleapis.com/translate_a/single",
                      params={"client": "gtx", "sl": "auto", "tl": "zh-TW", "dt": "t"},
                      data={"q": "\n".join(texts)}, timeout=20)
    r.raise_for_status()
    out = "".join(seg[0] for seg in r.json()[0] if seg and seg[0])
    lines = [x.strip() for x in out.split("\n")]
    if len(lines) != len(texts):
        raise ValueError(f"行數不符 {len(lines)}/{len(texts)}")
    return lines


def translate_news():
    """把所有個股新聞標題批次翻成繁中，寫回 details/*.json。失敗不影響其他資料。"""
    import glob
    files = glob.glob(os.path.join(DETAILS, "*.json"))
    docs = {}
    for f in files:
        with open(f, encoding="utf-8") as fh:
            docs[f] = json.load(fh)
    todo = sorted({n["title"].replace("\n", " ") for d in docs.values() for n in d.get("news", [])
                   if n.get("title") and n["title"] not in TRANS})
    print(f"待翻譯標題 {len(todo)} 則（快取 {len(TRANS)} 則）")
    batch, size, fails = [], 0, 0
    def flush(batch):
        nonlocal fails
        if not batch or fails >= 3:
            return
        for wait in (0, 30, 90):  # 被限流（429）時等一下再試同一批
            if wait:
                time.sleep(wait)
            try:
                for src, dst in zip(batch, _gtx(batch)):
                    TRANS[src] = dst
                break
            except Exception as e:  # noqa: BLE001
                print(f"  ! 翻譯失敗: {type(e).__name__}: {str(e)[:80]}")
        else:
            fails += 1
        time.sleep(3)
    for t in todo:
        if size + len(t) > 3500 or len(batch) >= 40:
            flush(batch)
            batch, size = [], 0
        batch.append(t)
        size += len(t) + 1
    flush(batch)
    for f, d in docs.items():
        for n in d.get("news", []):
            n["titleZh"] = TRANS.get((n.get("title") or "").replace("\n", " "))
        write_json(f, d)
    write_json(TRANS_PATH, dict(list(TRANS.items())[-5000:]))


def news_items(t):
    items = []
    for n in (t.news or [])[:8]:
        c = n.get("content", n)
        url = (c.get("canonicalUrl") or {}).get("url") if isinstance(c.get("canonicalUrl"), dict) else c.get("link")
        prov = c.get("provider")
        items.append({
            "title": c.get("title"),
            "publisher": prov.get("displayName") if isinstance(prov, dict) else c.get("publisher"),
            "time": c.get("pubDate") or c.get("providerPublishTime"),
            "url": url,
        })
    return [i for i in items if i["title"]]


def empty(v):
    return v is None or (isinstance(v, (dict, list, str)) and len(v) == 0)


def keep_old(d, path):
    """Yahoo 偶爾拒絕連線（Invalid Crumb），抓到空的欄位時沿用上一次的資料，避免個股頁區塊消失。"""
    if not os.path.exists(path):
        return d
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except Exception:  # noqa: BLE001
        return d
    kept = [k for k, v in old.items() if not empty(v) and empty(d.get(k))]
    for k in kept:
        d[k] = old[k]
    if kept:
        d.setdefault("stale", kept)
    return d


def details_for(sym, frame):
    t = yf.Ticker(sym)
    d = {"symbol": sym, "market": STOCKS[sym][0], "name": STOCKS[sym][1]}
    if frame is not None:
        f = frame.dropna(subset=["Close"]).tail(260)
        d["history"] = {"d": [x.strftime("%Y-%m-%d") for x in f.index], "c": [round(float(x), 4) for x in f["Close"]],
                        "v": [int(x) if not pd.isna(x) else 0 for x in f["Volume"]] if "Volume" in f else []}

    info = safe(lambda: t.info, {}) or {}
    d["info"] = {k: info.get(k) for k in INFO_KEYS if info.get(k) is not None}

    q = safe(lambda: t.quarterly_income_stmt)
    d["quarterly"] = safe(lambda: financial_table(q))
    a = safe(lambda: t.income_stmt)
    d["annual"] = safe(lambda: financial_table(a))

    ed = safe(lambda: t.get_earnings_dates(limit=8))
    if isinstance(ed, pd.DataFrame) and not ed.empty:
        d["earnings"] = [{"date": i.strftime("%Y-%m-%d"), "estimate": r.get("EPS Estimate"),
                          "actual": r.get("Reported EPS"), "surprise": r.get("Surprise(%)")}
                         for i, r in ed.iterrows()]
    cal = safe(lambda: t.calendar, {}) or {}
    if isinstance(cal, dict) and cal:
        dates = cal.get("Earnings Date") or []
        d["calendar"] = {"earningsDate": dates[0] if dates else None,
                         "epsAvg": cal.get("Earnings Average"), "revenueAvg": cal.get("Revenue Average")}

    rec = safe(lambda: t.recommendations_summary)
    if isinstance(rec, pd.DataFrame) and not rec.empty:
        d["recommendations"] = rec.head(4).to_dict("records")

    ud = safe(lambda: t.upgrades_downgrades)
    if isinstance(ud, pd.DataFrame) and not ud.empty:
        ud = ud.sort_index(ascending=False).head(8)
        d["ratings"] = [{"date": i.strftime("%Y-%m-%d"), **{k: r.get(k) for k in ("Firm", "ToGrade", "FromGrade", "Action")}}
                        for i, r in ud.iterrows()]

    mh = safe(lambda: t.major_holders)
    if isinstance(mh, pd.DataFrame) and not mh.empty:
        d["majorHolders"] = {str(k): (float(v.iloc[0]) if hasattr(v, "iloc") else v) for k, v in mh.iterrows()}

    ih = safe(lambda: t.institutional_holders)
    if isinstance(ih, pd.DataFrame) and not ih.empty:
        d["institutions"] = ih.head(10).to_dict("records")

    if d["market"] == "US":
        it = safe(lambda: t.insider_transactions)
        if isinstance(it, pd.DataFrame) and not it.empty:
            it = it.copy()
            it["Start Date"] = pd.to_datetime(it["Start Date"], errors="coerce")
            recent = it[it["Start Date"] >= pd.Timestamp.now() - pd.Timedelta(days=90)]
            txt = recent["Text"].fillna("").str.lower()
            d["insiderSummary"] = {
                "buyValue": float(recent.loc[txt.str.contains("purchase"), "Value"].fillna(0).sum()),
                "sellValue": float(recent.loc[txt.str.contains("sale"), "Value"].fillna(0).sum()),
                "buyCount": int(txt.str.contains("purchase").sum()),
                "sellCount": int(txt.str.contains("sale").sum()),
            }
            d["insiders"] = [{"date": r["Start Date"], "insider": r.get("Insider"), "position": r.get("Position"),
                              "text": r.get("Text"), "shares": r.get("Shares"), "value": r.get("Value")}
                             for _, r in it.head(10).iterrows()]

    d["news"] = safe(lambda: news_items(t), [])
    return d


def ok(x):
    return x is not None and not (isinstance(x, float) and math.isnan(x))


def inst13f(d):
    """前十大機構（SEC 13F 季報）持股變化彙總。只有美股有。"""
    rows = [r for r in d.get("institutions") or [] if ok(r.get("Shares")) and ok(r.get("pctChange"))]
    if not rows:
        return None
    net = sum(r["Shares"] - r["Shares"] / (1 + r["pctChange"]) for r in rows if r["pctChange"] > -1)
    held = sum(r["Shares"] for r in rows)
    val = sum(r["Value"] for r in rows if ok(r.get("Value")))
    prev = held - net
    out = {
        "date": str(rows[0].get("Date Reported", ""))[:10],
        "add": sum(1 for r in rows if r["pctChange"] > 0.0005),
        "cut": sum(1 for r in rows if r["pctChange"] < -0.0005),
        "n": len(rows),
        "netPct": net / prev * 100 if prev > 0 else None,
        "netValue": net / held * val if held and val else None,
    }
    # 每家都大增（例如全部 +300%）多半是股票分割或剛上市的首次申報，不是真的加碼
    if len(rows) >= 5 and min(r["pctChange"] for r in rows) > 0.5:
        out.update(add=0, cut=0, netPct=None, netValue=None, odd=1)
    cnt = (d.get("majorHolders") or {}).get("institutionsCount")
    if ok(cnt):
        out["count"] = int(cnt)
    return out


def summarize_details(d):
    """把個股詳細資料中，列表頁需要的欄位抽出來。"""
    info, q = d.get("info", {}), d.get("quarterly") or {}
    s = {k: info.get(k) for k in ("marketCap", "trailingPE", "forwardPE", "heldPercentInstitutions",
                                  "heldPercentInsiders", "shortPercentOfFloat", "shortRatio",
                                  "recommendationKey", "targetMeanPrice", "numberOfAnalystOpinions")}
    if info.get("sharesShort") and info.get("sharesShortPriorMonth"):
        s["shortChange"] = pct(info["sharesShort"], info["sharesShortPriorMonth"])
    rev, eps, per = q.get("revenue"), q.get("eps"), q.get("periods")
    # 取最近一個有營收的季度（Yahoo 最新一季常只有部分欄位）
    i = next((k for k in range(len(rev) - 1, -1, -1) if ok(rev[k])), None) if rev else None
    if i is not None:
        s["lastQuarter"] = per[i]
        s["lastRevenue"] = rev[i]
        if i >= 4 and ok(rev[i - 4]):
            s["revYoY"] = pct(rev[i], rev[i - 4])
        if eps and ok(eps[i]):
            s["lastEps"] = eps[i]
            if i >= 4 and ok(eps[i - 4]) and eps[i - 4] != 0:
                s["epsYoY"] = (eps[i] - eps[i - 4]) / abs(eps[i - 4]) * 100
    past = [e for e in d.get("earnings", []) if ok(e.get("actual"))]
    if past:
        s["lastSurprise"] = past[0].get("surprise") if ok(past[0].get("surprise")) else None
        s["lastReportDate"] = past[0]["date"]
    nxt = (d.get("calendar") or {}).get("earningsDate")
    if nxt:
        s["nextEarnings"] = clean(nxt)
    if d.get("insiderSummary"):
        s["insiderNet"] = d["insiderSummary"]["buyValue"] - d["insiderSummary"]["sellValue"]
    if d.get("market") == "US":
        f = inst13f(d)
        if f:
            s["inst13f"] = f
    return s


def tw_chains():
    """題材上下游概念股：台股報價（上市 .TW、上櫃 .TWO 自動判斷）。"""
    from chains import CHAINS, tw_codes
    codes = tw_codes()
    names = {c: n for tiers in CHAINS.values() for _, _, _, tw in tiers for c, n in tw}
    quotes = {}

    def r2(x):
        return None if x is None else round(float(x), 2)

    def take(raw, syms):
        for sym in syms:
            try:
                c = (raw[sym] if isinstance(raw.columns, pd.MultiIndex) else raw)["Close"].dropna()
            except KeyError:
                continue
            if len(c) >= 2:
                code = sym.split(".")[0]
                quotes[code] = {"sym": sym, "name": names[code], "price": round(float(c.iloc[-1]), 2),
                                "chg1d": r2(pct(c.iloc[-1], c.iloc[-2])),
                                "chg5d": r2(pct(c.iloc[-1], c.iloc[-6])) if len(c) >= 6 else None,
                                "date": c.index[-1].strftime("%Y-%m-%d")}

    for suffix in (".TW", ".TWO"):
        syms = [f"{c}{suffix}" for c in codes if c not in quotes]
        if not syms:
            break
        raw = safe(lambda: yf.download(syms, period="1mo", interval="1d", group_by="ticker",
                                       auto_adjust=True, threads=True, progress=False))
        if isinstance(raw, pd.DataFrame) and len(raw):
            take(raw, syms)
    lost = [c for c in codes if c not in quotes]
    print(f"台股概念股報價：{len(quotes)}/{len(codes)} 檔" + (f"，抓不到：{lost}" if lost else ""))
    themes = {t: [{"tier": a, "desc": b, "os": us, "tw": [c for c, _ in tw]} for a, b, us, tw in tiers]
              for t, tiers in CHAINS.items()}
    write_json(os.path.join(DATA, "chains.json"), {"themes": themes, "tw": quotes, "names": names,
                                                   "updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes")})


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-details", action="store_true", help="略過個股財報/籌碼（較快）")
    ap.add_argument("--only", nargs="*", help="只抓指定代號的個股詳細資料")
    ap.add_argument("--translate-only", action="store_true", help="只翻譯既有新聞標題")
    args = ap.parse_args()
    os.makedirs(DETAILS, exist_ok=True)
    if os.path.exists(TRANS_PATH):
        with open(TRANS_PATH, encoding="utf-8") as f:
            TRANS.update(json.load(f))
    if args.translate_only:
        translate_news()
        return

    started = time.time()
    frames = download(list(INDICES) + list(STOCKS))
    if len(frames) < len(STOCKS) * 0.5:
        print(f"只取得 {len(frames)} 檔資料，可能被限流，中止以免覆蓋舊資料。")
        sys.exit(1)
    import breadth as breadth_mod
    import quality
    br = safe(breadth_mod.breadth) or {}
    truth = quality.session_dates(br)
    market = build_market(frames, br)
    # 資料檢查：有股票不是最新交易日就重抓（最多兩輪），仍不過就在 App 上標示
    for attempt in range(1, 3):
        stale = quality.stale_symbols(market, truth)
        if not stale:
            break
        print(f"資料檢查第 {attempt} 輪：{len(stale)} 檔不是最新交易日，等 60 秒後重抓")
        time.sleep(60)
        if quality.refetch(frames, stale, merge_frame):
            market = build_market(frames, br)
    market["missing"] = [t for t in STOCKS if t not in frames]
    market["quality"] = quality.report(market, truth, len(STOCKS))
    print("資料檢查：", json.dumps(market["quality"], ensure_ascii=False)[:600])
    market["usScreens"] = us_screens()
    safe(tw_chains)

    # 個股詳細資料（財報、籌碼、新聞）
    summary_path = os.path.join(DATA, "fundamentals.json")
    summaries = {}
    if os.path.exists(summary_path):
        with open(summary_path, encoding="utf-8") as f:
            summaries = json.load(f)
    if not args.no_details:
        targets = args.only or list(STOCKS)
        for i, sym in enumerate(targets, 1):
            print(f"[{i}/{len(targets)}] {sym}")
            try:
                d = details_for(sym, frames.get(sym))
                d["updated"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes")
                d = keep_old(d, os.path.join(DETAILS, f"{sym}.json"))
                write_json(os.path.join(DETAILS, f"{sym}.json"), d)
                summaries[sym] = summarize_details(d)
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            time.sleep(0.4)
    for s in market["stocks"]:
        s.update({k: v for k, v in summaries.get(s["symbol"], {}).items()})

    # 未來 21 天內財報
    today = dt.date.today()
    upcoming = []
    for s in market["stocks"]:
        ne = s.get("nextEarnings")
        if ne:
            try:
                d0 = dt.date.fromisoformat(str(ne)[:10])
                if today - dt.timedelta(days=1) <= d0 <= today + dt.timedelta(days=45):
                    upcoming.append({"symbol": s["symbol"], "date": d0.isoformat()})
            except ValueError:
                pass
    market["earningsUpcoming"] = sorted(upcoming, key=lambda x: x["date"])
    market["updated"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes")

    write_json(summary_path, summaries)
    if not args.no_details:
        safe(translate_news)
    write_json(os.path.join(DATA, "market.json"), market)
    print(f"完成，用時 {time.time() - started:.0f} 秒；{len(market['stocks'])} 檔個股、{len(market['indices'])} 項指標。")


if __name__ == "__main__":
    main()
