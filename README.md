# Desert Solstice Live — Pacing & Record Watch

Interactive broadcast visualization workbench for **Aravaipa Running's Desert Solstice 24-Hour & 100-Mile Invitational** (`https://live.aravaiparunning.com/#/desert_solstice-2026`).

**Live site:** https://nickcoury.github.io/desert-solstice-live/

## Features

- **Live Desert Solstice 2026 + 11 Historical Editions (2012–2025)**:
  - Hybrid zero-CORS live transport combining automatic 5-minute full-history snapshots on the `live-data` branch with real-time browser ActionCable WebSocket updates (`wss://live.aravaiparunning.com/cable`).
  - Replay Scrubber (`0.5h`–`24.0h`) and `▶ Play` animation to simulate mid-race commentary on any past edition (e.g. DS 2025 or Nick Coury's 2021 American Record).
- **24-Hour & 100-Mile Dual Modes**:
  - Set any **Target Finish** (miles in 24-Hour mode, `H:MM:SS` in 100-Mile mode, or per-athlete overrides) with 1-click presets for World, National, and Course Records.
- **4 Visualizations**:
  1. **Foresight (Ahead / Behind Target)**: Average pace from gun up to each point projected to finish (`Relative` to Target / Final or `Absolute Projected Finish` with reversed 100-mile time axis).
  2. **Banked Cushion & Required Closing Pace**: Distance/minutes banked vs an even-split target schedule, plus exact closing pace needed to hit Target.
  3. **Rolling Pace & Pit-Stop Detector**: 1/3/5-mile rolling pace (moving vs elapsed) with automated stop markers.
  4. **Head-to-Head Milestone Splits**: Sticky responsive comparison across `50km`, `50mi`, `6h`, `100km`, `12h`, `100mi`, `18h`, `200km`, `24h`, and 1st/2nd half split percentages.
- **86 Curated Benchmarks & 6 Commentary Storylines**:
  - World Records (Sorokin `198.60 mi`, Webster `172.47 mi`), National Records (Coury `173.02 mi -1.03%`, Bitter `11:19:18`, Herron `167.84 mi`, Jennings `12:37:03 IRL`, Nakata, Ranson, Piotrowski, Tkachuk, Zisimopoulos), Desert Solstice history, Negative/Even split legends, and 2026 entrants' historical PBs.

## Optional High-Frequency Race-Day Polling

GitHub Actions syncs `live-data` every 5 minutes, while the browser listens to `wss://live.aravaiparunning.com/cable` continuously. If you also want sub-minute snapshot commits during live commentary:

```bash
# On a checkout of the live-data branch (or pushing to live-data):
python3 scripts/fetch_aravaipa_live.py --slug desert_solstice-2026 --out live/desert_solstice-2026.json --only-if-changed --watch --interval 25 --push
```

## Rebuilding Static Historical Data

Requires local access to `negative-split-research-paper/db/negative_split.db` (opened strictly through `scripts/normalize/consent.open_publishable()`):

```bash
python3 scripts/build_static_data.py
```
