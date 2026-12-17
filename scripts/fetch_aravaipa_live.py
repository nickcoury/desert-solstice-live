#!/usr/bin/env python3
"""Fetch and clean-reconstruct live or historical Desert Solstice lap data from Aravaipa Live.

Implements the Two-Rule Clean-Lap Reconstruction verified against DUV and RaceResult
(see negative-split-research-paper/docs/timer_recipes/aravaipa.md):
  1. Gun-anchored elapsed time: elapsed_s = timestamp - race.startTime (NEVER participant.st).
  2. Lap-mat identification by distance (>100m max split distance), validCrossing == True,
     deduped by loopId keeping earliest timestamp, with lap number = loopId + 1.

Usage:
  python3 scripts/fetch_aravaipa_live.py --slug desert_solstice-2026 --out data/ds_2026_init.json
  python3 scripts/fetch_aravaipa_live.py --slug desert_solstice-2025 --verify
  python3 scripts/fetch_aravaipa_live.py --slug desert_solstice-2026 --out live/desert_solstice-2026.json --watch --interval 30 --push
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API_BASE = "https://live.aravaiparunning.com/api/v1"
HEADERS = {
    "Accept": "application/json",
    "x-live-ver": "200",
    "User-Agent": "Mozilla/5.0 (compatible; DesertSolsticeLiveViz/1.0)",
}

KNOWN_SLUGS = {
    "desert_solstice-2026": 571,
    "desert_solstice-2025": 464,
    "desert_solstice-2024": 374,
    "desert_solstice-2023": 296,
    "desert_solstice-2022": 230,
    "desert_solstice-2021": 162,
}


def fetch_json(url: str, attempts: int = 4, timeout: float = 30.0) -> dict | list:
    last_err: Exception | None = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw)
        except Exception as exc:
            last_err = exc
            if attempt < attempts - 1:
                time.sleep(min(8.0, 1.5 ** attempt))
    raise RuntimeError(f"Failed fetching {url}: {last_err}")


def parse_iso(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    dt = datetime.fromisoformat(ts)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def resolve_event_id(slug: str) -> int:
    if slug in KNOWN_SLUGS:
        return KNOWN_SLUGS[slug]
    q = urllib.parse.urlencode({"slug": slug})
    rows = fetch_json(f"{API_BASE}/race_events/live?{q}")
    if isinstance(rows, list):
        for row in rows:
            if row.get("slug") == slug:
                return int(row["id"])
    raise RuntimeError(f"Could not resolve Aravaipa event slug: {slug}")


def select_race(ev: dict, race_hint: str = "24") -> dict:
    races = ev.get("races") or []
    for r in races:
        if r.get("isTimed") and race_hint.lower() in (r.get("name") or "").lower():
            return r
    for r in races:
        if r.get("isTimed"):
            return r
    if races:
        return races[0]
    raise RuntimeError(f"No races found for event {ev.get('id')}")


def parse_clean_laps(
    crossings: list[dict],
    lap_split_ids: set[int],
    gun_dt: datetime,
) -> tuple[list[list[float | int]], int]:
    """Return ([[lap_num, elapsed_s], ...], dropped_pre_gun_count)."""
    by_loop: dict[int, datetime] = {}
    pre_gun_ignored = 0
    for c in crossings or []:
        if c.get("splitId") not in lap_split_ids:
            continue
        if not c.get("validCrossing"):
            continue
        lid = c.get("loopId")
        if lid is None:
            continue
        try:
            lid_int = int(lid)
        except (TypeError, ValueError):
            continue
        if lid_int < 0:
            continue
        ts = c.get("timestamp")
        if not ts:
            continue
        t = parse_iso(ts)
        if (t - gun_dt).total_seconds() <= 0:
            pre_gun_ignored += 1
            continue
        if lid_int not in by_loop or t < by_loop[lid_int]:
            by_loop[lid_int] = t

    laps: list[list[float | int]] = []
    for lid_int, t in sorted(by_loop.items()):
        elapsed = (t - gun_dt).total_seconds()
        laps.append([lid_int + 1, round(elapsed, 2)])
    return laps, pre_gun_ignored


def fetch_event_snapshot(
    event_id: int | None = None,
    slug: str | None = None,
    race_hint: str = "24",
    workers: int = 4,
) -> dict:
    if event_id is None:
        if not slug:
            raise ValueError("Provide --event-id or --slug")
        event_id = resolve_event_id(slug)

    ev = fetch_json(f"{API_BASE}/race_events/{event_id}?live")
    race = select_race(ev, race_hint=race_hint)
    gun_str = race["startTime"]
    gun_dt = parse_iso(gun_str)

    lap_splits = [
        s for s in (race.get("splits") or [])
        if s.get("id") is not None and float(s.get("distance") or 0) > 100
    ]
    if not lap_splits:
        raise RuntimeError(f"No lap-mat split (>100m) found for event {event_id}")
    max_dist = max(float(s["distance"]) for s in lap_splits)
    lap_split_ids = {
        int(s["id"]) for s in lap_splits if abs(float(s["distance"]) - max_dist) < 1.0
    }

    participants = [
        p for p in (ev.get("participants") or []) if p.get("raceId") == race.get("id")
    ]

    def load_one(p: dict) -> dict:
        pid = int(p["id"])
        # Fetch participant crossings; skip network call only if race hasn't started and lapCount is 0?
        # Always fetch crossings endpoint or detail endpoint so early/live updates are never missed.
        crossings = fetch_json(f"{API_BASE}/race_events/{event_id}/participants/{pid}/crossings?live")
        if isinstance(crossings, dict) and "crossings" in crossings:
            crossings = crossings["crossings"]
        laps, pre_gun = parse_clean_laps(crossings, lap_split_ids, gun_dt)
        name = f"{(p.get('firstName') or '').strip()} {(p.get('lastName') or '').strip()}".strip()
        row = {
            "pid": pid,
            "bib": str(p.get("bib") or "").strip(),
            "name": name,
            "sex": p.get("gender") or None,
            "age": p.get("age"),
            "ag": p.get("ag") or None,
            "country": p.get("country") or None,
            "place": p.get("overallPlace"),
            "status": p.get("status"),
            "last_seen_at": p.get("lastSeenAt"),
            "laps": laps,
        }
        if pre_gun:
            row["pre_gun_ignored"] = pre_gun
        return row

    runners: list[dict] = []
    if participants:
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            runners = list(pool.map(load_one, participants))

    def sort_key(r: dict):
        laps = r["laps"]
        last_lap = laps[-1][0] if laps else 0
        last_t = laps[-1][1] if laps else 1e12
        bib_num = int(r["bib"]) if r["bib"].isdigit() else 9999
        return (-last_lap, last_t, bib_num, r["name"])

    runners.sort(key=sort_key)

    return {
        "format": "aravaipa-ds-live-2",
        "event_id": int(ev.get("id", event_id)),
        "slug": ev.get("slug") or slug,
        "name": ev.get("name") or "Desert Solstice",
        "race_id": int(race["id"]),
        "race_name": race.get("name") or "24hrs",
        "gun": gun_str,
        "cutoff": race.get("cutoff"),
        "loop_m": max_dist,
        "lap_split_ids": sorted(lap_split_ids),
        "fetched_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "runners": runners,
    }


def write_snapshot(snapshot: dict, out_path: Path, only_if_changed: bool = False) -> bool:
    """Write snapshot JSON; returns True if runner lap payloads changed compared to existing file."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    changed = True
    if out_path.exists():
        try:
            old = json.loads(out_path.read_text(encoding="utf-8"))
            if old.get("runners") == snapshot.get("runners") and old.get("gun") == snapshot.get("gun"):
                changed = False
        except Exception:
            changed = True
    if only_if_changed and not changed and out_path.exists():
        return False
    out_path.write_text(json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return changed


def git_push_snapshot(out_path: Path, slug: str) -> None:
    repo_root = Path(__file__).resolve().parent.parent
    rel = out_path.resolve().relative_to(repo_root)
    subprocess.run(["git", "add", str(rel)], cwd=repo_root, check=True)
    diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=repo_root)
    if diff.returncode == 0:
        return
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")
    subprocess.run(
        ["git", "commit", "-m", f"Live sync {slug} ({ts})"],
        cwd=repo_root,
        check=True,
    )
    subprocess.run(["git", "push"], cwd=repo_root, check=True)


def main() -> int:
    ap = argparse.ArgumentParser(description="Fetch Desert Solstice lap data from Aravaipa Live.")
    ap.add_argument("--slug", default="desert_solstice-2026", help="Aravaipa event slug")
    ap.add_argument("--event-id", type=int, default=None, help="Aravaipa numeric event id")
    ap.add_argument("--race-hint", default="24", help="Race name substring hint")
    ap.add_argument("--workers", type=int, default=4, help="Concurrent participant requests")
    ap.add_argument("--out", type=Path, default=None, help="Output JSON file path")
    ap.add_argument("--verify", action="store_true", help="Print summary verification stats")
    ap.add_argument("--watch", action="store_true", help="Poll repeatedly in a loop")
    ap.add_argument("--interval", type=int, default=30, help="Seconds between polls in --watch mode")
    ap.add_argument("--push", action="store_true", help="Git commit & push --out file when changed (watch mode)")
    ap.add_argument("--only-if-changed", action="store_true", help="Skip rewriting --out when runner laps are unchanged")
    args = ap.parse_args()

    while True:
        snap = fetch_event_snapshot(
            event_id=args.event_id,
            slug=args.slug,
            race_hint=args.race_hint,
            workers=args.workers,
        )
        total_laps = sum(len(r["laps"]) for r in snap["runners"])
        active = sum(1 for r in snap["runners"] if r["laps"])

        if args.out:
            changed = write_snapshot(snap, args.out, only_if_changed=args.only_if_changed)
            print(
                f"[{snap['fetched_at']}] {snap['slug']} (id={snap['event_id']}): "
                f"{len(snap['runners'])} entrants, {active} with laps, {total_laps} total laps "
                f"(changed={changed}) -> {args.out}"
            )
            if args.push and changed:
                git_push_snapshot(args.out, snap["slug"])
        else:
            print(
                f"[{snap['fetched_at']}] {snap['slug']} (id={snap['event_id']}): "
                f"{len(snap['runners'])} entrants, {active} with laps, {total_laps} total laps"
            )

        if args.verify:
            for r in snap["runners"][:10]:
                laps = r["laps"]
                last_lap = laps[-1][0] if laps else 0
                last_t = laps[-1][1] if laps else 0.0
                mi = (last_lap * snap["loop_m"]) / 1609.344
                h = int(last_t // 3600)
                m = int((last_t % 3600) // 60)
                s = last_t % 60
                print(
                    f"  Bib {r['bib']:>3} {r['name']:<22} | laps={last_lap:>3} (pts={len(laps):>3}) "
                    f"| {mi:6.2f} mi | last={h}:{m:02d}:{s:05.2f}"
                )

        if not args.watch:
            break
        time.sleep(max(10, args.interval))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
