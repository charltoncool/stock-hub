"""市場廣度：用指數成分股（S&P 500、日經 225、恆生指數）計算站上月線比例、上漲家數與平均 RSI。

成分股名單每週更新一次，存在 data/constituents.json；抓不到新名單時沿用舊的。
"""
import datetime as dt
import io
import json
import os
import re
import time
import urllib.request

import pandas as pd
import yfinance as yf

DATA = os.path.join(os.path.dirname(__file__), "..", "data")
PATH = os.path.join(DATA, "constituents.json")
UA = {"User-Agent": "Mozilla/5.0 (compatible; stock-hub/1.0)"}
LABEL = {"US": "S&P 500 成分股", "JP": "日經 225 成分股", "HK": "恆生指數成分股"}
MIN = {"US": 450, "JP": 200, "HK": 60}


def _get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def _tables(url):
    return pd.read_html(io.StringIO(_get(url)))


def sp500():
    try:
        df = pd.read_csv(io.StringIO(_get("https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv")))
        syms = df["Symbol"].dropna().astype(str).tolist()
    except Exception as e:  # noqa: BLE001
        print("S&P 500 CSV 失敗：", e)
        syms = []
    if len(syms) < MIN["US"]:
        for t in _tables("https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"):
            if "Symbol" in t.columns:
                syms = t["Symbol"].dropna().astype(str).tolist()
                break
    return sorted({s.strip().replace(".", "-") for s in syms if s.strip()})


def nikkei225():
    codes = set()
    for url in ("https://indexes.nikkei.co.jp/en/nkave/index/component?idx=nk225",
                "https://en.wikipedia.org/wiki/Nikkei_225"):
        try:
            if "wikipedia" in url:
                html = _get(url)
                # 維基頁面以「TYO: 7203」或 4 碼代號列出成分股
                codes = set(re.findall(r"TYO:\s*([0-9]{3}[0-9A-Z])\b", html))
            else:
                for t in _tables(url):
                    col = next((c for c in t.columns if str(c).strip().lower() == "code"), None)
                    if col is not None:
                        codes |= {str(v).strip() for v in t[col].dropna() if re.fullmatch(r"[0-9]{3}[0-9A-Z]", str(v).strip())}
        except Exception as e:  # noqa: BLE001
            print("日經 225 名單來源失敗：", url, e)
        if len(codes) >= MIN["JP"]:
            break
    return sorted(f"{c}.T" for c in codes)


def hsi():
    codes = set()
    try:
        for t in _tables("https://en.wikipedia.org/wiki/Hang_Seng_Index"):
            cols = [c for c in t.columns if re.search(r"ticker|code|symbol", str(c), re.I)]
            for c in cols:
                for v in t[c].dropna().astype(str):
                    m = re.search(r"(\d{1,5})", v)
                    if m:
                        codes.add(int(m.group(1)))
            if len(codes) >= MIN["HK"]:
                break
    except Exception as e:  # noqa: BLE001
        print("恆生指數名單失敗：", e)
    return sorted(f"{c:04d}.HK" for c in codes)


def constituents():
    old = {}
    if os.path.exists(PATH):
        with open(PATH, encoding="utf-8") as f:
            old = json.load(f)
    fresh = old.get("updated") and dt.date.fromisoformat(old["updated"]) > dt.date.today() - dt.timedelta(days=7)
    if fresh and all(len(old.get(m, [])) >= MIN[m] for m in MIN):
        return old
    out = {"updated": dt.date.today().isoformat()}
    for m, fn in (("US", sp500), ("JP", nikkei225), ("HK", hsi)):
        try:
            got = fn()
        except Exception as e:  # noqa: BLE001
            print(m, "名單失敗：", e)
            got = []
        out[m] = got if len(got) >= MIN[m] else old.get(m, got)
        print(f"{LABEL[m]}：{len(got)} 檔（採用 {len(out[m])} 檔）")
    with open(PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    return out


def _rsi(c, n=14):
    d = c.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    rs = up / dn
    v = 100 - 100 / (1 + rs.iloc[-1])
    return float(v) if pd.notna(v) else None


def breadth():
    """回傳 {市場: {total, up, down, breadth20, breadth60, upRatio, rsi, date, source}}。"""
    lists = constituents()
    res = {}
    for m in ("US", "JP", "HK"):
        syms = lists.get(m) or []
        if not syms:
            continue
        t0 = time.time()
        raw = yf.download(syms, period="6mo", interval="1d", auto_adjust=True, threads=True,
                          progress=False, group_by="ticker")
        closes = {}
        for s in syms:
            try:
                c = raw[s]["Close"].dropna() if isinstance(raw.columns, pd.MultiIndex) else raw["Close"].dropna()
            except KeyError:
                continue
            if len(c) >= 21:
                closes[s] = c
        if not closes:
            continue
        # 以「至少八成成分股都有報價」的最新一天為準；個別股票多出盤中或少了最後一天都不影響
        ends = sorted((c.index[-1] for c in closes.values()), reverse=True)
        last = ends[min(len(ends) - 1, int(len(ends) * 0.8))]
        rows = {s: c[c.index <= last] for s, c in closes.items()}
        rows = {s: c for s, c in rows.items() if len(c) >= 21 and c.index[-1] == last}
        if len(rows) < len(syms) * 0.5:
            print(f"{LABEL[m]} 有效樣本只有 {len(rows)} 檔，不採用")
            continue
        up = sum(1 for c in rows.values() if c.iloc[-1] > c.iloc[-2])
        down = sum(1 for c in rows.values() if c.iloc[-1] < c.iloc[-2])
        b20 = sum(1 for c in rows.values() if c.iloc[-1] > c.iloc[-20:].mean())
        r60 = [c for c in rows.values() if len(c) >= 60]
        b60 = sum(1 for c in r60 if c.iloc[-1] > c.iloc[-60:].mean())
        rsis = [r for r in (_rsi(c) for c in rows.values()) if r is not None]
        n = len(rows)
        res[m] = {"total": n, "listed": len(syms), "up": up, "down": down,
                  "breadth20": b20 / n * 100, "breadth60": b60 / max(len(r60), 1) * 100,
                  "upRatio": up / n * 100, "rsi": sum(rsis) / len(rsis) if rsis else None,
                  "date": last.date().isoformat(), "source": LABEL[m]}
        print(f"{LABEL[m]} 廣度：{n}/{len(syms)} 檔，上漲 {up}，站上月線 {b20 / n * 100:.0f}%（{time.time() - t0:.0f} 秒）")
    return res


if __name__ == "__main__":
    print(json.dumps(breadth(), ensure_ascii=False, indent=1))
