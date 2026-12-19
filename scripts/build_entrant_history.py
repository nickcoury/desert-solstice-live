#!/usr/bin/env python3
"""Career-best performances for every Desert Solstice 2026 entrant -> data/entrant_history.json.

Sources (all lap/split-level, so each one draws a real pacing curve):
  * NSR research DB via consent.open_publishable() (consent-pending rows are structurally absent)
  * Aravaipa-hosted Desert Solstice editions already in data/ds_editions.json (2023-2025 lap data)

Selection — keep only performances that represent the runner near their best:
  * >= 20 split points (drawable curve)
  * 24h mark counts if the runner actually ran ~24h (>= 22.5h of data) AND
      distance >= 90% of their best 24h AND
      distance >= 80% of the 24h-equivalent of their best 100mi pace (drops "pulled the plug" 24h runs)
  * 100mi mark counts if time <= 108% of their best 100mi (and <= 18h)
  * A performance is kept if either mark counts; the mark that does not count is hidden in that mode
  * Max 5 per runner, ranked by closeness to their best
"""
from __future__ import annotations

import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import build_static_data as bsd  # noqa: E402

MILE_M = bsd.MILE_M
DAY_S = bsd.DAY_S
MIN_POINTS = 20
KEEP_24H_PCT_OF_BEST = 0.90
KEEP_24H_PCT_OF_100MI_EQUIV = 0.80
KEEP_100MI_PCT_OF_BEST = 1.08
MAX_PER_RUNNER = 5

SERIES_TAGS = [
    (r"desert solstice", "DS"),
    (r"dawn to dusk|\(d3\)", "D3"),
    (r"world championship", "Worlds"),
    (r"european championship", "Euros"),
    (r"jackpot", "Jackpot"),
    (r"six days in the dome|dome", "Dome"),
    (r"tunnel hill", "Tunnel Hill"),
    (r"perpetual motion", "PM24"),
    (r"athens", "Athens"),
    (r"albi", "Albi"),
    (r"neo24", "NEO24"),
    (r"stinger", "Stinger"),
    (r"brive", "Brive"),
]


NICKNAMES = {"matt": "matthew", "pete": "peter", "zach": "zachary", "bob": "robert",
             "steph": "stephanie", "mike": "michael", "phil": "philip", "jess": "jessica"}


def norm_tokens(s: str) -> frozenset[str]:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z\s-]", " ", s)
    return frozenset(NICKNAMES.get(t, t) for t in re.split(r"[\s-]+", s) if len(t) > 1)


def match_pid(name: str, key_to_pid: dict) -> int | None:
    """Exact token match, else entrant tokens contained in the DB name (e.g. 'Aoife Karen Mundow')."""
    t = norm_tokens(name)
    if t in key_to_pid:
        return key_to_pid[t]
    hits = {pid for k, pid in key_to_pid.items() if len(k) >= 2 and k <= t}
    return hits.pop() if len(hits) == 1 else None


def series_tag(series: str) -> str:
    low = (series or "").lower()
    for pat, tag in SERIES_TAGS:
        if re.search(pat, low):
            return tag
    return re.sub(r"\s*\[duv:\d+\]", "", series or "").split(" ")[0][:10]


def fmt_hms(sec: float) -> str:
    s = int(round(sec))
    return f"{s // 3600}:{(s % 3600) // 60:02d}:{s % 60:02d}"


def item_from_ds_edition(year: int, runner: dict, loop_m: float, display_name: str) -> dict | None:
    laps = runner.get("laps") or []
    if len(laps) < MIN_POINTS:
        return None
    pts = []
    last_t, last_d = -1.0, -1.0
    for lap, t in laps:
        d = float(lap) * loop_m
        t = float(t)
        if t > last_t and d > last_d and t > 0:
            pts.append([round(t, 1), round(d, 1)])
            last_t, last_d = t, d
    final_m = float(runner.get("final_m") or 0) or pts[-1][1]
    if 22.5 * 3600 <= pts[-1][0] < DAY_S and final_m >= pts[-1][1]:
        pts.append([DAY_S, round(final_m, 1)])
    has_24h = pts[-1][0] >= 22.5 * 3600 and final_m >= 100 * MILE_M * 0.99
    t100 = bsd.interpolate_100mi_s(pts)
    has_100 = t100 is not None and t100 <= 18 * 3600
    sp100 = bsd.compute_split_100mi_pct(pts, t100) if has_100 else None
    return {
        "id": f"hist_ds{year}_{runner['pid']}",
        "rid": None,
        "name": display_name,
        "year": year,
        "series": "Desert Solstice",
        "discipline": "24_hour",
        "sex": runner.get("sex"),
        "country": runner.get("country"),
        "place": runner.get("place"),
        "has_24h": has_24h,
        "has_100mi": has_100,
        "final_24h_m": round(final_m, 1) if has_24h else None,
        "final_24h_mi": round(final_m / MILE_M, 2) if has_24h else None,
        "t_100mi_s": t100 if has_100 else None,
        "split_24h_pct": None,
        "band_24h": None,
        "split_100mi_pct": sp100,
        "band_100mi": bsd.split_band(sp100),
        "pts": pts,
        "source": "aravaipa_live",
    }


def main() -> int:
    conn, report = bsd.consent.open_publishable(bsd.DB_PATH)
    print(bsd.consent.describe(report))
    cur = conn.cursor()

    key_to_pid = {norm_tokens(k): pid for k, pid in bsd.ENTRANT_NAME_KEYS_2026.items()}
    editions = json.loads((bsd.DATA_DIR / "ds_editions.json").read_text(encoding="utf-8"))
    entrants = {int(r["pid"]): r for r in editions["2026"]["runners"]}

    candidates: dict[int, list[dict]] = {pid: [] for pid in entrants}

    # 1. NSR DB results
    rows = cur.execute(
        """
        SELECT r.result_id, a.full_name, e.edition_year, e.series_name,
               (SELECT COUNT(*) FROM splits s WHERE s.result_id = r.result_id)
        FROM results r JOIN athletes a ON a.athlete_id = r.athlete_id
        JOIN events e ON e.event_id = r.event_id
        WHERE e.discipline IN ('24_hour', '100_mile') AND COALESCE(r.dnf, 0) = 0 AND COALESCE(r.dq, 0) = 0
        """
    ).fetchall()
    for rid, raw_name, year, series, nsplits in rows:
        pid = match_pid(raw_name, key_to_pid)
        if pid is None or pid not in entrants or nsplits < MIN_POINTS:
            continue
        ent = entrants[pid]
        cfg = {"name": ent["name"], "sex": ent.get("sex"), "country": ent.get("country"),
               "categories": [], "badges": []}
        it = bsd.build_benchmark_item(cur, rid, cfg)
        it["id"] = f"hist_{rid}"
        it["source"] = "nsr_db"
        candidates[pid].append(it)

    # 2. Aravaipa DS editions (lap data) — skip years already covered by a DB curve
    for y, ed in editions.items():
        year = int(y)
        if year >= 2026 or ed.get("source") != "aravaipa_live":
            continue
        for r in ed["runners"]:
            pid = match_pid(r["name"], key_to_pid)
            if pid is None or pid not in entrants:
                continue
            if any(c["year"] == year and series_tag(c["series"]) == "DS" for c in candidates[pid]):
                continue
            it = item_from_ds_edition(year, r, float(ed.get("loop_m") or 400.0), entrants[pid]["name"])
            if it:
                candidates[pid].append(it)

    # 3. Selection
    out: dict[str, dict] = {}
    total = 0
    for pid, items in candidates.items():
        ent = entrants[pid]
        if not items:
            continue
        best100 = min((i["t_100mi_s"] for i in items if i["has_100mi"]), default=None)
        best24 = max((i["final_24h_mi"] for i in items if i["has_24h"]), default=None)
        equiv24 = (100.0 * DAY_S / best100) if best100 else None
        kept = []
        for it in items:
            q24 = bool(it["has_24h"] and best24 and it["final_24h_mi"] >= KEEP_24H_PCT_OF_BEST * best24
                       and (equiv24 is None or it["final_24h_mi"] >= KEEP_24H_PCT_OF_100MI_EQUIV * equiv24))
            q100 = bool(it["has_100mi"] and best100 and it["t_100mi_s"] <= KEEP_100MI_PCT_OF_BEST * best100)
            if not (q24 or q100):
                continue
            score = min(
                (best24 / it["final_24h_mi"]) if q24 else 9.0,
                (it["t_100mi_s"] / best100) if q100 else 9.0,
            )
            it = dict(it)
            it["has_24h"] = q24
            it["has_100mi"] = q100
            if not q24:
                it["final_24h_m"] = it["final_24h_mi"] = it["split_24h_pct"] = it["band_24h"] = None
            if not q100:
                it["t_100mi_s"] = it["split_100mi_pct"] = it["band_100mi"] = None
            last = ent["name"].split()[-1]
            tag = series_tag(it["series"])
            it["short_label"] = f"{last} {tag} '{str(it['year'])[-2:]}"
            badges = []
            if q24:
                badges.append(f"{it['final_24h_mi']:.2f} mi 24h" + (" · 24h PB" if it["final_24h_mi"] == best24 else ""))
            if q100:
                badges.append(f"100mi {fmt_hms(it['t_100mi_s'])}" + (" · 100mi PB" if it["t_100mi_s"] == best100 else ""))
            it["badges"] = badges
            it["categories"] = ["ds2026_entrant_history"]
            it["entrant_2026_pid"] = pid
            it["_score"] = score
            kept.append(it)
        kept.sort(key=lambda i: (i["_score"], -i["year"]))
        kept = kept[:MAX_PER_RUNNER]
        for i in kept:
            i.pop("_score", None)
        kept.sort(key=lambda i: -i["year"])
        if kept:
            out[str(pid)] = {"name": ent["name"], "best_24h_mi": best24, "best_100mi_s": best100, "items": kept}
            total += len(kept)

    path = bsd.DATA_DIR / "entrant_history.json"
    path.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {total} career performances for {len(out)}/{len(entrants)} entrants -> {path} ({path.stat().st_size / 1024:.1f} KB)")
    for pid, rec in sorted(out.items(), key=lambda kv: kv[1]["name"]):
        print(f"  {rec['name']:<22} " + " | ".join(f"{i['short_label']} [{', '.join(i['badges'])}]" for i in rec["items"]))
    missing = [entrants[p]["name"] for p in entrants if str(p) not in out]
    print("  (no split-level history):", ", ".join(missing) or "none")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
