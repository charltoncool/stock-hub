"""定期定額候選篩選：美股三種類型，計算長期指標與「每月投入 1 萬、過去 5 年」回測。

輸出 data/dca.json。只呈現數據與規則式篩選分數，不構成投資建議。
    python scripts/dca.py
"""
from __future__ import annotations

import datetime as dt
import json
import math
import os
import sys
import time

import numpy as np
import pandas as pd
import yfinance as yf

sys.path.insert(0, os.path.dirname(__file__))
from fetch import DATA, clean, safe, write_json  # noqa: E402

# 類型: div = 穩健配息型, growth = 產業成長型, etf = 核心 ETF
POOL = {
    "US": {
        "div": {"JNJ": "嬌生", "MRK": "默克", "MSFT": "微軟", "ADP": "ADP", "LMT": "洛克希德馬丁", "PG": "寶僑", "KO": "可口可樂", "PEP": "百事", "MCD": "麥當勞", "WMT": "沃爾瑪",
                "ABBV": "艾伯維", "XOM": "埃克森美孚", "CVX": "雪佛龍", "JPM": "摩根大通", "HD": "家得寶",
                "TXN": "德州儀器", "NEE": "NextEra能源", "O": "Realty Income", "CAT": "開拓重工", "CSCO": "思科"},
        "growth": {"NVDA": "輝達", "MSFT": "微軟", "AAPL": "蘋果", "GOOGL": "Alphabet", "AMZN": "亞馬遜",
                   "META": "Meta", "AVGO": "博通", "TSM": "台積電ADR", "ASML": "艾司摩爾", "LLY": "禮來",
                   "COST": "好市多", "NFLX": "Netflix", "ORCL": "甲骨文", "ANET": "Arista", "V": "Visa", "MA": "萬事達", "UNH": "聯合健康", "ISRG": "直覺手術", "NOW": "ServiceNow"},
        "etf": {"VOO": "VOO 標普500", "SPY": "SPY 標普500", "VTI": "VTI 全美股", "QQQ": "QQQ 那斯達克100",
                "SOXX": "SOXX 半導體", "SCHD": "SCHD 高股息", "VIG": "VIG 股息成長", "VYM": "VYM 高股息", "IVV": "IVV 標普500", "VGT": "VGT 資訊科技", "DGRO": "DGRO 股息成長", "SMH": "SMH 半導體"},
    },
}
MONTHLY = 10000  # 每月扣款新台幣 1 萬元（華南永豐複委託定期定額只有美股）


def cagr(first, last, years):
    try:
        if first is None or last is None or first <= 0 or last <= 0 or years <= 0:
            return None
        return ((last / first) ** (1 / years) - 1) * 100
    except Exception:  # noqa: BLE001
        return None


def backtest(close: pd.Series, fx: pd.Series, years=5):
    """每月第一個交易日投入新台幣 MONTHLY，依當日匯率換成美元買進（含息調整價＝股息再投入）。
    現值以最新匯率換回新台幣，所以報酬包含匯率變動；不含手續費。"""
    close = close.dropna()
    close.index = close.index.tz_localize(None)
    fx = fx.dropna()
    fx.index = fx.index.tz_localize(None)
    fxa = fx.reindex(close.index, method="ffill").bfill()
    start = close.index[-1] - pd.DateOffset(years=years)
    c = close[close.index >= start]
    if len(c) < 200:
        return None
    buys = c.groupby([c.index.year, c.index.month]).head(1)
    shares, invested, curve, flows = 0.0, 0.0, [], []
    for d, p in buys.items():
        shares += MONTHLY / float(fxa.loc[d]) / p
        invested += MONTHLY
        flows.append((d, -MONTHLY))
        curve.append({"d": d.strftime("%Y-%m"), "inv": invested, "val": shares * p * float(fxa.loc[d])})
    last = float(c.iloc[-1])
    value = shares * last * float(fxa.iloc[-1])
    curve.append({"d": c.index[-1].strftime("%Y-%m"), "inv": invested, "val": value})
    flows.append((c.index[-1], value))
    # 年化報酬（XIRR，二分法）
    t0 = flows[0][0]

    def npv(r):
        return sum(v / (1 + r) ** ((d - t0).days / 365.25) for d, v in flows)
    lo, hi = -0.99, 3.0
    irr = None
    if npv(lo) * npv(hi) < 0:
        for _ in range(100):
            mid = (lo + hi) / 2
            if npv(lo) * npv(mid) <= 0:
                hi = mid
            else:
                lo = mid
        irr = mid * 100
    vals = pd.Series([x["val"] for x in curve])
    port_dd = float(((vals / vals.cummax()) - 1).min() * 100)
    price_dd = float(((c / c.cummax()) - 1).min() * 100)
    mret = c.resample("ME").last().pct_change().dropna()
    return {
        "months": len(buys), "invested": invested, "value": value, "ret": (value / invested - 1) * 100,
        "irr": irr, "maxDD": price_dd, "portDD": port_dd,
        "vol": float(mret.std() * math.sqrt(12) * 100) if len(mret) > 6 else None,
        "curve": [{"d": x["d"], "inv": round(x["inv"]), "val": round(x["val"])} for x in curve],
    }


def dividend_stats(t, info):
    divs = safe(lambda: t.dividends)
    out = {"yield": info.get("dividendYield"), "payout": info.get("payoutRatio")}
    if divs is None or len(divs) == 0:
        return out
    yearly = divs.groupby(divs.index.year).sum()
    this_year = dt.date.today().year
    full = yearly[yearly.index < this_year]
    out["annual"] = [{"y": int(y), "v": float(v)} for y, v in full.tail(10).items()]
    # 以「每年最高單次配息」判斷是否調升，避免配息日跨年造成年度合計忽高忽低
    per = divs.groupby(divs.index.year).max()
    per = per[per.index < this_year]
    streak = 0
    vals = list(per.values)
    for i in range(len(vals) - 1, 0, -1):
        if vals[i] >= vals[i - 1] * 0.999:
            streak += 1
        else:
            break
    out["growthYears"] = streak
    out["paidYears"] = int((full > 0).sum())
    if len(full) >= 6:
        out["divCagr5"] = cagr(float(full.iloc[-6]), float(full.iloc[-1]), 5)
    return out


def growth_stats(t, info):
    out = {}
    inc = safe(lambda: t.income_stmt)
    if isinstance(inc, pd.DataFrame) and not inc.empty:
        cols = sorted(inc.columns)
        def row(*names):
            for n in names:
                if n in inc.index:
                    return [None if pd.isna(inc.at[n, c]) else float(inc.at[n, c]) for c in cols]
            return None
        rev, eps, gp = row("Total Revenue", "Operating Revenue"), row("Diluted EPS", "Basic EPS"), row("Gross Profit")
        out["years"] = [c.strftime("%Y") for c in cols]

        def span(vals):
            """第一個與最後一個有值的年度（Yahoo 最舊一年常是空白）。"""
            idx = [i for i, v in enumerate(vals or []) if v is not None]
            if len(idx) < 2:
                return None
            i, j = idx[0], idx[-1]
            return i, j, (cols[j] - cols[i]).days / 365.25
        if rev:
            out["revenue"] = rev
            sp = span(rev)
            if sp:
                out["revCagr"] = cagr(rev[sp[0]], rev[sp[1]], sp[2])
        if eps:
            out["eps"] = eps
            sp = span(eps)
            if sp:
                out["epsCagr"] = cagr(eps[sp[0]], eps[sp[1]], sp[2])
        ni = row("Net Income Common Stockholders", "Net Income")
        if out.get("epsCagr") is None and ni:  # Yahoo 年度 EPS 常缺，改用淨利成長
            out["netIncome"] = ni
            sp = span(ni)
            if sp:
                out["epsCagr"] = cagr(ni[sp[0]], ni[sp[1]], sp[2])
                out["profitBasis"] = "淨利"
        if rev and gp:
            both = [i for i in range(len(cols)) if rev[i] and gp[i] is not None]
            if len(both) >= 2:
                out["gmFirst"], out["gmLast"] = gp[both[0]] / rev[both[0]] * 100, gp[both[-1]] / rev[both[-1]] * 100
    out["fcf"] = info.get("freeCashflow")
    out["debtToEquity"] = info.get("debtToEquity")
    out["roe"] = info.get("returnOnEquity")
    return out


def clip01(x, lo, hi):
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return None
    return max(0.0, min(1.0, (x - lo) / (hi - lo)))


def score(kind, r):
    """規則式篩選分數 0–100；缺資料的項目不計入（以其餘項目等比例換算）。"""
    bt, dv, gr = r.get("backtest") or {}, r.get("div") or {}, r.get("growth") or {}
    parts = []
    if kind == "div":
        y = dv.get("yield")
        parts = [
            (30, clip01(dv.get("growthYears"), 0, 25)),
            (20, None if y is None else (1.0 if 2 <= y <= 6 else 0.6 if 1 <= y < 2 or 6 < y <= 8 else 0.2)),
            (15, None if dv.get("payout") is None else (1.0 if 0 < dv["payout"] <= 0.6 else 0.5 if dv["payout"] <= 0.8 else 0.1)),
            (10, None if gr.get("fcf") is None else (1.0 if gr["fcf"] > 0 else 0.0)),
            (15, None if bt.get("vol") is None else 1 - clip01(bt["vol"], 12, 40)),
            (10, clip01(bt.get("irr"), -5, 15)),
        ]
    elif kind == "growth":
        gm = None
        if gr.get("gmFirst") is not None and gr.get("gmLast") is not None:
            gm = clip01(gr["gmLast"] - gr["gmFirst"], -5, 5)
        parts = [
            (30, clip01(gr.get("revCagr"), 0, 30)),
            (25, clip01(gr.get("epsCagr"), 0, 35)),
            (15, gm),
            (20, clip01(bt.get("irr"), 0, 30)),
            (10, None if bt.get("maxDD") is None else 1 - clip01(-bt["maxDD"], 20, 70)),
        ]
    else:
        parts = [
            (40, clip01(bt.get("irr"), -5, 20)),
            (25, None if bt.get("maxDD") is None else 1 - clip01(-bt["maxDD"], 15, 60)),
            (20, None if bt.get("vol") is None else 1 - clip01(bt["vol"], 10, 35)),
            (15, clip01(dv.get("yield"), 0, 5)),
        ]
    have = [(w, v) for w, v in parts if v is not None]
    if not have:
        return None, 0
    w = sum(w for w, _ in have)
    return round(sum(w * v for w, v in have) / w * 100), round(w)


def build():
    out = {"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"), "monthly": MONTHLY,
           "currency": "TWD", "items": []}
    syms = [s for m in POOL.values() for k in m.values() for s in k]
    print(f"定期定額：下載 {len(syms)} 檔 6 年日線…")
    fx = yf.download("TWD=X", period="6y", interval="1d", auto_adjust=True, progress=False)["Close"].squeeze()
    raw = yf.download(syms, period="6y", interval="1d", group_by="ticker", auto_adjust=True,
                      threads=True, progress=False)
    for mkt, kinds in POOL.items():
        for kind, names in kinds.items():
            for sym, name in names.items():
                print(f"  {sym}")
                try:
                    close = raw[sym]["Close"].dropna() if sym in raw.columns.get_level_values(0) else pd.Series(dtype=float)
                    if close.empty:
                        close = safe(lambda: yf.Ticker(sym).history(period="6y", auto_adjust=True)["Close"].dropna(),
                                     pd.Series(dtype=float))
                    t = yf.Ticker(sym)
                    info = safe(lambda: t.info, {}) or {}
                    r = {"symbol": sym, "name": name, "market": mkt, "kind": kind,
                         "price": float(close.iloc[-1]) if len(close) else None,
                         "backtest": backtest(close, fx) if len(close) else None,
                         "div": dividend_stats(t, info)}
                    if kind != "etf":
                        r["growth"] = growth_stats(t, info)
                        r["sector"] = info.get("sector")
                    r["score"], r["coverage"] = score(kind, r)
                    out["items"].append(r)
                except Exception as e:  # noqa: BLE001
                    print(f"  ! {sym}: {e}")
                time.sleep(0.4)
    write_json(os.path.join(DATA, "dca.json"), out)
    print(f"定期定額完成：{len(out['items'])} 檔")


if __name__ == "__main__":
    build()
