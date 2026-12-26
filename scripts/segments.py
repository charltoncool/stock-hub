"""主營業務佔比：從美國證管會（SEC）最新年報（10-K／20-F）的 XBRL 資料擷取各業務營收。

只用公司實際揭露的數字，不估算；找不到可信的拆分就留空。
輸出 data/segments.json：{代號: {"fy": "2025-12-31", "form": "10-K", "items": [[英文名稱, 佔比%], ...]}}
"""
import json
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date

sys.path.insert(0, os.path.dirname(__file__))
from universe import STOCKS  # noqa: E402

DATA = os.path.join(os.path.dirname(__file__), "..", "data")
OUT = os.path.join(DATA, "segments.json")
UA = {"User-Agent": "HaiwaiRadar research script research-bot@example.com", "Accept-Encoding": "identity"}
REV = {"Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax",
       "SalesRevenueNet", "Revenue", "RevenueFromContractsWithCustomers", "RevenuesNetOfInterestExpense"}
PRODUCT_AXES = {"ProductOrServiceAxis", "ProductsAndServicesAxis"}
SEGMENT_AXES = {"StatementBusinessSegmentsAxis", "SegmentsAxis"}
SKIP_MEMBER = re.compile(r"Elimination|Intersegment|Consolidat|Reconcil|Corporate|Adjust", re.I)


INFO = {}


def get(url, binary=False):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                b = r.read()
            time.sleep(0.15)
            return b if binary else b.decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            if i == 2:
                raise
            print("  retry", url, e)
            time.sleep(2 + i * 3)


def local(tag):
    return tag.rsplit("}", 1)[-1]


def label(member):
    name = member.split(":")[-1]
    name = re.sub(r"Member$", "", name)
    name = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", name)
    return name.strip()


def latest_annual(cik):
    sub = json.loads(get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json"))
    r = sub["filings"]["recent"]
    for form, acc, doc, rep in zip(r["form"], r["accessionNumber"], r["primaryDocument"], r["reportDate"]):
        if form in ("10-K", "20-F", "40-F"):
            return form, acc, doc, rep
    return None


def labels(base, names):
    """讀公司自己的標籤檔（_lab.xml），把成員代號換成年報上的正式名稱。"""
    lab = [n for n in names if n.endswith("_lab.xml")]
    if not lab:
        return {}
    root = ET.fromstring(get(f"{base}/{lab[0]}", binary=True))
    loc, arcs, texts = {}, [], {}
    X = "{http://www.w3.org/1999/xlink}"
    for e in root.iter():
        t = local(e.tag)
        if t == "loc":
            loc[e.get(X + "label")] = e.get(X + "href", "").split("#")[-1]
        elif t == "labelArc":
            arcs.append((e.get(X + "from"), e.get(X + "to")))
        elif t == "label":
            role = e.get(X + "role", "")
            pri = 0 if role.endswith("/terseLabel") else 1 if role.endswith("/label") else 2
            texts.setdefault(e.get(X + "label"), []).append((pri, (e.text or "").strip()))
    out = {}
    for fr, to in arcs:
        el = loc.get(fr)
        if el and to in texts:
            best = sorted(texts[to])[0][1]
            if best and (el not in out or sorted(texts[to])[0][0] == 0):
                out[el] = best
    return out


def instance_url(cik, acc):
    base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{acc.replace('-', '')}"
    idx = json.loads(get(base + "/index.json"))
    names = [x["name"] for x in idx["directory"]["item"]]
    INFO["labels"] = lambda: labels(base, names)
    pick = [n for n in names if n.endswith("_htm.xml")]
    if not pick:
        pick = [n for n in names if n.endswith(".xml") and not re.search(r"(_cal|_def|_lab|_pre|FilingSummary|MetaLinks)", n, re.I)
                and not n.startswith("R")]
    return f"{base}/{pick[0]}" if pick else None


def complete_set(items, total, tol=0.015):
    """公司常同時標「大類」和「細項」（例如 產品＋服務，以及 iPhone、Mac…）。
    找出加總剛好等於總營收、且項目最多（最細）的一組，避免重複計算。"""
    names = sorted(items, key=lambda k: -items[k])[:16]
    best = None
    n = len(names)
    for mask in range(1, 1 << n):
        if bin(mask).count("1") < 2:
            continue
        s = sum(items[names[i]] for i in range(n) if mask >> i & 1)
        if abs(s - total) <= tol * total:
            k = bin(mask).count("1")
            if best is None or k > best[0]:
                best = (k, {names[i]: items[names[i]] for i in range(n) if mask >> i & 1})
    return best[1] if best else None


def breakdown(xml_bytes):
    root = ET.fromstring(xml_bytes)
    ctx = {}
    for c in root.iter():
        if local(c.tag) != "context":
            continue
        start = end = None
        dims = []
        for e in c.iter():
            t = local(e.tag)
            if t == "startDate":
                start = e.text.strip()
            elif t == "endDate":
                end = e.text.strip()
            elif t == "explicitMember":
                dims.append((e.get("dimension", "").split(":")[-1], e.text.strip()))
        if start and end:
            days = (date.fromisoformat(end) - date.fromisoformat(start)).days
            if 330 <= days <= 380:
                ctx[c.get("id")] = (end, dims)
    totals, parts = {}, {}
    for e in root.iter():
        t = local(e.tag)
        if t not in REV or e.get("contextRef") not in ctx or not (e.text or "").strip():
            continue
        try:
            v = float(e.text)
        except ValueError:
            continue
        end, dims = ctx[e.get("contextRef")]
        if not dims:
            totals.setdefault(end, {})[t] = v
        else:
            core = [d for d in dims if not (d[0] == "ConsolidationItemsAxis" and d[1].endswith("OperatingSegmentsMember"))]
            if len(core) == 1:
                axis, mem = core[0]
                key = (end, axis, t, len(dims) > 1)
                parts.setdefault(key, {})[mem] = v
    if not totals:
        return (None, None, None)
    fy = max(totals)
    best = None
    for (end, axis, t, _), mems in parts.items():
        if end != fy or not (axis in PRODUCT_AXES or axis in SEGMENT_AXES):
            continue
        total = totals[fy].get(t) or max(totals[fy].values())
        items = {m: v for m, v in mems.items() if not SKIP_MEMBER.search(m) and v > 0}
        if len(items) < 2 or total <= 0:
            continue
        items = complete_set(items, total)  # 各項加總要等於總營收，才是完整拆分
        if not items:
            continue
        rank = (0 if axis in PRODUCT_AXES and len(items) <= 12 else 1, -len(items))
        if best is None or rank < best[0]:
            top = sorted(items.items(), key=lambda kv: -kv[1])[:2]
            best = (rank, axis, [[m, round(v / total * 100, 1)] for m, v in top])
    return (fy, best[1], best[2]) if best else (fy, None, None)


# 在美國掛牌 ADR、向 SEC 申報 20-F 的日港股
ADR = {"9988.HK": "BABA", "9888.HK": "BIDU", "9618.HK": "JD", "9866.HK": "NIO", "9868.HK": "XPEV", "2015.HK": "LI",
       "6758.T": "SONY", "7203.T": "TM", "7267.T": "HMC", "8306.T": "MUFG", "8316.T": "SMFG", "0005.HK": "HSBC"}


def main(only=None):
    old = {}
    if os.path.exists(OUT):
        with open(OUT, encoding="utf-8") as f:
            old = json.load(f)
    tick = json.loads(get("https://www.sec.gov/files/company_tickers.json"))
    cik = {v["ticker"].upper(): int(v["cik_str"]) for v in tick.values()}
    out = dict(old)
    syms = only or [s for s, (m, _) in STOCKS.items() if m == "US"] + list(ADR)
    for s in syms:
        t = ADR.get(s, s)
        c = cik.get(t.replace("-", ".").upper()) or cik.get(t.upper())
        if not c:
            print(f"{s}: 無 SEC 代碼（ETF 或非 SEC 申報公司）")
            continue
        try:
            got = latest_annual(c)
            if not got:
                print(f"{s}: 找不到年報")
                continue
            form, acc, doc, rep = got
            if old.get(s, {}).get("manual"):
                continue
            if old.get(s, {}).get("acc") == acc and old[s].get("items") and old[s].get("v") == 2:
                continue
            url = instance_url(c, acc)
            if not url:
                print(f"{s}: 找不到 XBRL")
                continue
            fy, axis, items = breakdown(get(url, binary=True))
            if items:
                try:
                    labs = INFO["labels"]()
                except Exception as e:  # noqa: BLE001
                    print("  標籤檔失敗", e)
                    labs = {}
                items = [[re.sub(r"\s*\[Member\]$", "", labs.get(m.replace(":", "_"), "")) or label(m), p] for m, p in items]
                out[s] = {"v": 2, "fy": fy, "form": form, "acc": acc, "axis": axis, "items": items}
                print(f"{s}: {form} {fy} {axis} {items}")
            else:
                print(f"{s}: {form} {fy} 沒有可用的業務拆分")
                out.pop(s, None)
        except Exception as e:  # noqa: BLE001
            print(f"{s}: 失敗 {type(e).__name__} {str(e)[:120]}")
    from segment_zh import EXCLUDE, zh
    for s, v in out.items():
        if s in EXCLUDE:
            v["hide"] = True
        for it in v.get("items") or []:
            it[2:] = [zh(s, it[0])]
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=0)
    print(f"完成：{sum(1 for v in out.values() if v.get('items'))} 檔有業務佔比")


if __name__ == "__main__":
    main(sys.argv[1:] or None)
