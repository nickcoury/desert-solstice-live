#!/usr/bin/env python3
"""Benchmarks sourced from public timing systems outside the NSR research DB.

Currently:
  * Aleksandr Sorokin — 100 mile World Record, 10:51:39 (en route in the 12h at
    Spartanion, Tel Aviv, 2022-01-06). Lap-by-lap chip data from Mobii Timing
    (official Spartanion timer): https://live.mobii.com/Result/Photo?id=13a08459-14c3-48d6-a79c-0c0eb9d138df

    The official, ratified 100 mi time (10:51:39) is the timing-mat crossing at the
    end of lap 111. We therefore anchor lap 111 = 160,934.4 m so the trace finishes
    exactly on the record time (each lap ~= 1,449.9 m). Laps after 111 are dropped:
    this entry is a 100 mi benchmark only.

Usage:
  python3 scripts/external_benchmarks.py            # refresh cache from Mobii + merge into data/benchmarks.json
  python3 scripts/external_benchmarks.py --offline  # merge from the cached raw JSON only
"""
from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
EXT_DIR = DATA_DIR / "external"
MILE_M = 1609.344
TARGET_100MI_M = 100.0 * MILE_M

SOROKIN_WR = {
    "id": "ext_sorokin_100mi_wr_2022",
    "cpid": "13a08459-14c3-48d6-a79c-0c0eb9d138df",
    "cache": EXT_DIR / "spartanion_2022_sorokin_mobii.json",
    "official_100mi_lap": 111,
    "official_100mi_s": 39099,  # 10:51:39 ratified
}

MOBII_API = "https://live.mobii.com/api/Results/GetUserResultPage?courseParticipantId={cpid}"


def split_band(pct: float | None) -> str | None:
    if pct is None:
        return None
    if pct < 0:
        return "negative"
    if pct <= 1.0:
        return "even"
    if pct <= 3.0:
        return "near-even"
    return "positive"


def split_100mi_pct(pts: list[list[float]], t100: float) -> float | None:
    half = 50.0 * MILE_M
    prev_t, prev_d = 0.0, 0.0
    for t, d in pts:
        if d >= half:
            t50 = prev_t + ((half - prev_d) / (d - prev_d)) * (t - prev_t)
            return round(((t100 - t50) - t50) / t100 * 100.0, 2)
        prev_t, prev_d = t, d
    return None


def load_mobii(spec: dict, offline: bool) -> dict:
    cache: Path = spec["cache"]
    if not offline:
        req = urllib.request.Request(
            MOBII_API.format(cpid=spec["cpid"]),
            headers={"Accept": "application/json", "User-Agent": "Mozilla/5.0 (DesertSolsticeLiveViz)"},
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")
    return json.loads(cache.read_text(encoding="utf-8"))


def build_sorokin_wr(offline: bool) -> dict:
    spec = SOROKIN_WR
    ur = load_mobii(spec, offline)["userResult"]
    start_ms = int(ur["sti"])
    tods = [int(x) for x in ur["todb"].split(",") if x]
    n = spec["official_100mi_lap"]
    if len(tods) < n:
        raise RuntimeError(f"Mobii returned {len(tods)} laps; need {n}")
    lap_m = TARGET_100MI_M / n
    pts = [[round((tods[i] - start_ms) / 1000.0, 1), round((i + 1) * lap_m, 1)] for i in range(n)]
    t100 = pts[-1][0]
    if abs(t100 - spec["official_100mi_s"]) > 2:
        raise RuntimeError(f"Lap {n} crossing {t100}s does not match official {spec['official_100mi_s']}s")
    pct = split_100mi_pct(pts, t100)
    return {
        "id": spec["id"],
        "rid": None,
        "name": "Aleksandr Sorokin",
        "year": 2022,
        "series": "Spartanion 12h, Tel Aviv (100mi WR split)",
        "discipline": "100_mile",
        "sex": "M",
        "country": "LTU",
        "place": 1,
        "categories": ["world_record", "national_record"],
        "badges": ["100mi WR (10:51:39)", "Mobii lap data (111 laps)"],
        "has_24h": False,
        "has_100mi": True,
        "final_24h_m": None,
        "final_24h_mi": None,
        "t_100mi_s": t100,
        "split_24h_pct": None,
        "band_24h": None,
        "split_100mi_pct": pct,
        "band_100mi": split_band(pct),
        "entrant_2026_pid": None,
        "source": "mobii_timing",
        "short_label": "Sorokin WR '22",
        "pts": pts,
    }


def merge_into(payload: dict, offline: bool = True) -> dict:
    """Upsert external benchmarks + preset wiring into a benchmarks payload (in place)."""
    ext = [build_sorokin_wr(offline)]
    ext_ids = {b["id"] for b in ext}
    payload["benchmarks"] = [b for b in payload["benchmarks"] if b["id"] not in ext_ids] + ext
    for p in payload.get("presets", []):
        if p.get("id") == "mens_100mi_records":
            ids = [i for i in p["benchmark_ids"] if i != SOROKIN_WR["id"]]
            p["benchmark_ids"] = [SOROKIN_WR["id"]] + ids
            p["target_100mi_s"] = SOROKIN_WR["official_100mi_s"]
            p["desc"] = ("Compare vs Sorokin 100mi WR (10:51:39), Sorokin 2022 24h WR split, "
                         "Bitter 2019 US NR (-0.01%), Bitter 2013 DS CR, Olsson & Pannu")
    return payload


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true", help="Use cached raw JSON only")
    args = ap.parse_args()
    path = DATA_DIR / "benchmarks.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    merge_into(payload, offline=args.offline)
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    b = next(x for x in payload["benchmarks"] if x["id"] == SOROKIN_WR["id"])
    print(f"Merged {b['id']}: {len(b['pts'])} pts, t_100mi={b['t_100mi_s']}s, split={b['split_100mi_pct']}% ({b['band_100mi']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
