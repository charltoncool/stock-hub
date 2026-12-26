"""每小時的資料新鮮度檢查（獨立於更新流程，所以能發現「更新根本沒跑」的情況）。

做法：查三大指數的即時報價時間，得到各市場最近一個「已收盤」的交易日（休市日自動略過），
再和網站上 data/market.json 的資料日期比對。收盤超過 75 分鐘、資料卻還是舊的，就觸發一次更新。
"""
import datetime as dt
import json
import os
import sys
import urllib.request

import pandas as pd
import yfinance as yf

sys.path.insert(0, os.path.dirname(__file__))
from universe import MARKET_INDEX  # noqa: E402

TZ = {"US": "America/New_York", "JP": "Asia/Tokyo", "HK": "Asia/Hong_Kong"}
CLOSE = {"US": (16, 0), "JP": (15, 30), "HK": (16, 10)}
GRACE = dt.timedelta(minutes=75)
REPO = os.environ.get("GITHUB_REPOSITORY", "charltoncool/stock-hub")
TOKEN = os.environ.get("GH_TOKEN", "")


def api(path, data=None):
    req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/{path}", method="POST" if data is not None else "GET",
                                 data=json.dumps(data).encode() if data is not None else None,
                                 headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read()
        return json.loads(body) if body else {}


def main():
    with open(os.path.join(os.path.dirname(__file__), "..", "data", "market.json"), encoding="utf-8") as f:
        m = json.load(f)
    have = {}
    for i in m["indices"]:
        if MARKET_INDEX.get(i.get("group")) == i["symbol"]:
            have[i["group"]] = i.get("date")
    now = pd.Timestamp.now(tz="UTC")
    stale = []
    for mk, sym in MARKET_INDEX.items():
        try:
            ts = (yf.Ticker(sym).info or {}).get("regularMarketTime")
        except Exception as e:  # noqa: BLE001
            print(f"{mk}: 取報價時間失敗 {e}")
            continue
        if not ts:
            continue
        last = pd.Timestamp(ts, unit="s", tz="UTC").tz_convert(TZ[mk])
        close = last.normalize() + pd.Timedelta(hours=CLOSE[mk][0], minutes=CLOSE[mk][1])
        session = last.date().isoformat()
        if now < close.tz_convert("UTC") + GRACE:
            print(f"{mk}: {session} 尚未收盤或剛收盤，不檢查（網站資料 {have.get(mk)}）")
            continue
        ok = have.get(mk) and have[mk] >= session
        print(f"{mk}: 最近已收盤交易日 {session}，網站資料 {have.get(mk)} → {'OK' if ok else '過期'}")
        if not ok:
            stale.append(mk)
    if not stale:
        return
    runs = api("actions/workflows/update.yml/runs?per_page=5").get("workflow_runs", [])
    if any(r["status"] in ("queued", "in_progress", "waiting", "pending") for r in runs):
        print("已有更新在進行中，不重複觸發")
        return
    inputs = {"details": "true", "dca": "true" if "US" in stale else "false"}
    api("actions/workflows/update.yml/dispatches", {"ref": "main", "inputs": inputs})
    print(f"資料過期（{', '.join(stale)}），已觸發更新：{inputs}")


if __name__ == "__main__":
    main()
