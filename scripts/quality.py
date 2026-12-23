"""每次更新後的資料檢查：日期是否為最新交易日、漲跌幅是否異常、是否缺值、檔數是否足夠。"""
import datetime as dt
import math

import pandas as pd
import yfinance as yf

from universe import INDICES, MARKET_INDEX

TZ = {"US": "America/New_York", "JP": "Asia/Tokyo", "HK": "Asia/Hong_Kong"}
MK = {"US": "美股", "JP": "日股", "HK": "港股"}


def session_dates(br):
    """各市場「最新交易日」：取指數即時報價的日期與成分股資料日期中較新者（自動涵蓋假日）。"""
    out = {}
    for m, sym in MARKET_INDEX.items():
        best = None
        try:
            ts = (yf.Ticker(sym).info or {}).get("regularMarketTime")
            if ts:
                best = pd.Timestamp(ts, unit="s", tz="UTC").tz_convert(TZ[m]).date()
        except Exception as e:  # noqa: BLE001
            print(f"  ! 取 {sym} 報價時間失敗：{e}")
        d2 = (br.get(m) or {}).get("date")
        if d2:
            d2 = dt.date.fromisoformat(d2)
            best = max(best, d2) if best else d2
        if best:
            out[m] = best.isoformat()
    return out


def _mkt(row):
    return row.get("market") or row.get("group")


def stale_symbols(market, truth):
    rows = market["stocks"] + [i for i in market["indices"] if i.get("group") in truth]
    return [r["symbol"] for r in rows if _mkt(r) in truth and r.get("date") and r["date"] < truth[_mkt(r)]]


def refetch(frames, syms, merge):
    got = 0
    for t in syms:
        try:
            df = yf.Ticker(t).history(period="1mo", auto_adjust=True)
            df = df.dropna(subset=["Close"]) if isinstance(df, pd.DataFrame) else None
            if t in frames and df is not None and len(df) and df.index[-1].date() > frames[t].dropna(subset=["Close"]).index[-1].date():
                merge(frames, t, df)
                got += 1
        except Exception as e:  # noqa: BLE001
            print(f"  ! 重抓 {t} 失敗：{e}")
    print(f"重抓成功 {got}/{len(syms)} 檔")
    return got


def _bad(x):
    return x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x)))


def report(market, truth, expected_count):
    stocks, idx = market["stocks"], market["indices"]
    mk = {}
    for m in ("US", "JP", "HK"):
        rows = [s for s in stocks if s["market"] == m] + [i for i in idx if i.get("group") == m]
        exp = truth.get(m)
        old = [r["symbol"] for r in rows if exp and r.get("date") and r["date"] < exp]
        dates = sorted({r["date"] for r in rows if r.get("date")})
        mk[m] = {"expected": exp, "latest": dates[-1] if dates else None, "stale": old[:30], "staleCount": len(old),
                 "total": len(rows), "ok": not old}
    # 單日漲跌超過 ±25%（個股）或 ±8%（指數）列為「請核對」，不擋資料
    outliers = [{"symbol": s["symbol"], "chg1d": round(s["chg1d"], 1)} for s in stocks
                if s.get("chg1d") is not None and abs(s["chg1d"]) > 25]
    outliers += [{"symbol": i["symbol"], "chg1d": round(i["chg1d"], 1)} for i in idx
                 if i.get("group") in MK and i.get("symbol") != "^VIX" and i.get("chg1d") is not None and abs(i["chg1d"]) > 8]
    blanks = [s["symbol"] for s in stocks if _bad(s.get("price")) or _bad(s.get("chg1d"))]
    missing = market.get("missing", [])
    for m, v in (market.get("markets") or {}).items():
        if m in mk and v.get("breadthSrc") != "App 追蹤股" and v.get("total", 0) < 50:
            mk[m]["ok"] = False
            mk[m]["breadthBad"] = True
    ok = all(v["ok"] for v in mk.values()) and not blanks and len(stocks) >= expected_count * 0.9
    return {"checkedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"), "ok": ok, "markets": mk,
            "outliers": outliers, "blanks": blanks, "missing": missing, "count": len(stocks), "expectedCount": expected_count}
