#!/usr/bin/env python3
"""Build static Desert Solstice editions and curated historical benchmark JSONs.

MUST use consent.open_publishable() from negative-split-research-paper so
consent-pending sources (e.g. Lake Saroma) are structurally excluded.
"""
from __future__ import annotations

import json
import re
import sqlite3
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
NSR_ROOT = Path("/home/nick/Repos/nickcoury/negative-split-research-paper")
DB_PATH = NSR_ROOT / "db" / "negative_split.db"

sys.path.insert(0, str(NSR_ROOT / "scripts" / "normalize"))
import consent  # noqa: E402

sys.path.insert(0, str(ROOT / "scripts"))
import fetch_aravaipa_live  # noqa: E402

MILE_M = 1609.344
DAY_S = 86400.0
EVEN_PCT = 1.0
NEAR_EVEN_PCT = 3.0

# Curated result_ids with explicit tags, badges, and clean metadata overrides.
CURATED_BENCHMARKS: dict[int, dict] = {
    # --- 24h World & International Records / Benchmarks ---
    1589: {
        "name": "Aleksandr Sorokin", "sex": "M", "country": "LTU",
        "categories": ["world_record", "national_record"],
        "badges": ["24h WR (198.60 mi)", "100mi En-Route (11:08:19)"],
    },
    3606: {
        "name": "Aleksandr Sorokin", "sex": "M", "country": "LTU",
        "categories": ["world_record", "negative_split"],
        "badges": ["2021 Pabianice (191.92 mi)", "100mi -0.45% Neg"],
    },
    115: {
        "name": "Aleksandr Sorokin", "sex": "M", "country": "LTU",
        "categories": ["world_record"],
        "badges": ["2023 World Champ (187.52 mi)"],
    },
    1590: {
        "name": "Andrzej Piotrowski", "sex": "M", "country": "POL",
        "categories": ["national_record", "negative_split"],
        "badges": ["POL NR (187.57 mi)", "100mi -0.07% Neg"],
    },
    1211: {
        "name": "Andrii Tkachuk", "sex": "M", "country": "UKR",
        "categories": ["national_record"],
        "badges": ["2025 World Champ (182.72 mi)", "UKR NR"],
    },
    3607: {
        "name": "Andrii Tkachuk", "sex": "M", "country": "UKR",
        "categories": ["national_record"],
        "badges": ["2021 Pabianice (183.34 mi)"],
    },
    82: {
        "name": "Fotios Zisimopoulos", "sex": "M", "country": "GRE",
        "categories": ["national_record"],
        "badges": ["GRE NR (181.60 mi)"],
    },
    1591: {
        "name": "Marco Visintini", "sex": "M", "country": "ITA",
        "categories": ["national_record"],
        "badges": ["ITA NR (179.23 mi)"],
    },
    1212: {
        "name": "Jo Inge Norum", "sex": "M", "country": "NOR",
        "categories": ["national_record"],
        "badges": ["NOR NR (177.13 mi)", "+1.60% Near-Even"],
    },
    599: {
        "name": "Elov Olsson", "sex": "M", "country": "SWE",
        "categories": ["national_record"],
        "badges": ["SWE NR (176.89 mi)"],
    },
    1213: {
        "name": "Matti Jonkka", "sex": "M", "country": "FIN",
        "categories": ["national_record"],
        "badges": ["FIN NR (176.20 mi)", "+1.76% Near-Even"],
    },
    3910: {
        "name": "Felix Weber", "sex": "M", "country": "GER",
        "categories": ["national_record", "negative_split"],
        "badges": ["GER (172.94 mi)", "+0.75% Even Split"],
    },
    1215: {
        "name": "Sarah Webster", "sex": "F", "country": "GBR",
        "categories": ["world_record", "national_record", "negative_split"],
        "badges": ["Women's 24h WR (172.47 mi)", "100mi +0.71% Even"],
    },
    1218: {
        "name": "Holly Ranson", "sex": "F", "country": "AUS",
        "categories": ["national_record"],
        "badges": ["AUS Women's NR (169.67 mi)"],
    },
    1219: {
        "name": "Miho Nakata", "sex": "F", "country": "JPN",
        "categories": ["national_record"],
        "badges": ["JPN Women's NR (168.74 mi)"],
    },
    106: {
        "name": "Miho Nakata", "sex": "F", "country": "JPN",
        "categories": ["world_record", "national_record"],
        "badges": ["2023 World Champ (168.00 mi)"],
    },
    1973: {
        "name": "Camille Herron", "sex": "F", "country": "USA",
        "categories": ["national_record"],
        "badges": ["USA Women's 24h NR (167.84 mi)", "Hourly Splits"],
    },
    3650: {
        "name": "Patrycja Bereznowska", "sex": "F", "country": "POL",
        "categories": ["national_record", "negative_split"],
        "badges": ["2017 World Champ (161.55 mi)", "100mi -0.25% Neg"],
    },
    1683: {
        "name": "Patrycja Bereznowska", "sex": "F", "country": "POL",
        "categories": ["national_record"],
        "badges": ["POL Women (159.23 mi)", "+1.61% Near-Even"],
    },
    3665: {
        "name": "Eoin Keith", "sex": "M", "country": "IRL",
        "categories": ["national_record"],
        "badges": ["IRL Men Ref (154.37 mi)", "+1.51% Near-Even"],
    },
    1828: {
        "name": "Erik Clavery", "sex": "M", "country": "FRA",
        "categories": ["national_record"],
        "badges": ["FRA Men Ref (169.15 mi)", "Hourly Splits"],
    },
    1214: {
        "name": "Tamás Bódis", "sex": "M", "country": "HUN",
        "categories": ["national_record", "negative_split"],
        "badges": ["HUN (173.40 mi)", "100mi +0.65% Even"],
    },
    1827: {
        "name": "Olivier Leblond", "sex": "M", "country": "USA",
        "categories": ["national_record", "negative_split"],
        "badges": ["2019 Worlds (171.18 mi)", "+0.30% Even Split"],
    },
    3647: {
        "name": "Johan Steene", "sex": "M", "country": "SWE",
        "categories": ["negative_split"],
        "badges": ["2017 Worlds (165.60 mi)", "+0.65% Even Split"],
    },
    3244: {
        "name": "Jari Soikkeli", "sex": "M", "country": "FIN",
        "categories": ["negative_split"],
        "badges": ["2020 Tapiola (157.80 mi)", "-0.20% Neg Split"],
    },
    3245: {
        "name": "Ed McGroarty", "sex": "M", "country": "IRL",
        "categories": ["negative_split"],
        "badges": ["IRL (155.19 mi)", "-0.49% Neg Split"],
    },
    1264: {
        "name": "Kaylee Frederick", "sex": "F", "country": "USA",
        "categories": ["negative_split"],
        "badges": ["2025 Worlds (147.30 mi)", "-0.78% Neg Split"],
    },
    3686: {
        "name": "Julia Fatton", "sex": "F", "country": "GER",
        "categories": ["negative_split"],
        "badges": ["2017 Worlds (146.76 mi)", "+0.80% Even Split"],
    },

    # --- USA & Desert Solstice Benchmarks ---
    929: {
        "name": "Nick Coury", "sex": "M", "country": "USA",
        "categories": ["national_record", "desert_solstice", "negative_split"],
        "badges": ["USA 24h NR (173.02 mi)", "DS Course Record", "-1.03% Neg Split"],
    },
    1031: {
        "name": "Nick Coury", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2020 DS Win (155.41 mi)", "100mi -0.48% Neg"],
    },
    1488: {
        "name": "Pete Kostelnick", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2015 DS Win (163.55 mi)"],
    },
    24855: {
        "name": "Scott Traer", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2023 DS Win (161.50 mi)", "100mi -0.52% Neg"],
    },
    930: {
        "name": "Jacob Jackson", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2021 DS #2 (157.33 mi)"],
    },
    1049: {
        "name": "Marisa Lizak", "sex": "F", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["DS Women's CR (156.76 mi)"],
    },
    24869: {
        "name": "Marisa Lizak", "sex": "F", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2024 DS (152.08 mi)"],
    },
    1495: {
        "name": "Joe Fejes", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2012 DS Win (156.59 mi)"],
    },
    24876: {
        "name": "Piotr Chadovich", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2025 DS Win (155.65 mi)"],
    },
    24859: {
        "name": "Don Reichelt", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2024 DS Win (154.34 mi)"],
    },
    24862: {
        "name": "Megan Eckert", "sex": "F", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2024 DS (153.42 mi)"],
    },
    1518: {
        "name": "Katalin Nagy", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2014 DS (151.37 mi)", "100mi -0.28% Neg"],
    },
    3664: {
        "name": "Katalin Nagy", "sex": "F", "country": "USA",
        "categories": ["national_record"],
        "badges": ["2017 Worlds (154.70 mi)"],
    },
    1506: {
        "name": "Olivier Leblond", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2013 DS (152.36 mi)", "100mi +0.34% Even"],
    },

    # --- 100-Mile World, National & Desert Solstice Benchmarks ---
    1001: {
        "name": "Zach Bitter", "sex": "M", "country": "USA",
        "categories": ["world_record", "national_record", "negative_split"],
        "badges": ["USA 100mi Track NR (11:19:09)", "-0.01% Neg Split"],
    },
    1511: {
        "name": "Zach Bitter", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["DS 100mi CR (11:47:22)"],
    },
    1204: {
        "name": "Zach Bitter", "sex": "M", "country": "USA",
        "categories": ["national_record", "ds2026_entrant_pb"],
        "badges": ["2024 Dome 100mi (11:51:36)"],
    },
    25972: {
        "name": "Elov Olsson", "sex": "M", "country": "SWE",
        "categories": ["national_record"],
        "badges": ["2023 Tunnel Hill 100 (11:26:19)"],
    },
    25799: {
        "name": "Rajpaul Pannu", "sex": "M", "country": "USA",
        "categories": ["national_record"],
        "badges": ["2026 Jackpot 100mi (11:38:56)"],
    },
    25800: {
        "name": "Ashley Paulson", "sex": "F", "country": "USA",
        "categories": ["national_record"],
        "badges": ["2026 Jackpot 100mi (12:19:34)"],
    },
    26156: {
        "name": "Caitríona Jennings", "sex": "F", "country": "IRL",
        "categories": ["national_record"],
        "badges": ["IRL Women's 100mi NR (12:37:03)"],
    },
    26246: {
        "name": "Camille Herron", "sex": "F", "country": "USA",
        "categories": ["national_record"],
        "badges": ["2017 Tunnel Hill 100 (12:42:40)"],
    },
    1125: {
        "name": "Camille Herron", "sex": "F", "country": "USA",
        "categories": ["national_record"],
        "badges": ["2023 Raven 100mi (12:52:13)"],
    },
    1063: {
        "name": "Camille Herron", "sex": "F", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["DS Women's 100mi CR (13:02:17)"],
    },
    944: {
        "name": "Camille Herron", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2021 DS 100mi (13:21:15)", "-0.45% Neg Split"],
    },
    1504: {
        "name": "Jon Olsen", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2012 DS 100mi (12:30:59)"],
    },
    943: {
        "name": "David Laney", "sex": "M", "country": "USA",
        "categories": ["desert_solstice"],
        "badges": ["2021 DS 100mi (12:34:29)"],
    },
    1046: {
        "name": "Olivier Leblond", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2020 DS 100mi (12:41:24)", "+0.46% Even"],
    },
    1502: {
        "name": "Michael Arnstein", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2012 DS 100mi (12:58:45)", "-1.55% Neg Split"],
    },
    26069: {
        "name": "Julie Hamulecki", "sex": "F", "country": "CAN",
        "categories": ["national_record"],
        "badges": ["CAN Women (13:32:07)"],
    },
    1022: {
        "name": "Nick Coury", "sex": "M", "country": "USA",
        "categories": ["negative_split"],
        "badges": ["2021 Dome 100mi (13:21:07)", "-3.12% Neg Split"],
    },
    1512: {
        "name": "Pam Smith", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "negative_split"],
        "badges": ["2013 DS 100mi (14:12:54)", "-0.13% Neg Split"],
    },

    # --- 2026 Desert Solstice Entrants' PBs / Recent Benchmarks ---
    1684: {
        "name": "Stéphanie Gicquel", "sex": "F", "country": "FRA",
        "categories": ["national_record", "ds2026_entrant_pb"],
        "badges": ["FRA Women's Ref (157.57 mi)", "2026 DS Entrant PB"],
    },
    1234: {
        "name": "Matthew Urbanski", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2025 Worlds (158.48 mi)", "2026 DS Entrant PB"],
    },
    1032: {
        "name": "Ryan Montgomery", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2020 DS (154.70 mi)", "2026 DS Entrant PB"],
    },
    24863: {
        "name": "Lauren Jones", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2024 DS Win (154.05 mi)", "2026 DS Entrant PB"],
    },
    25756: {
        "name": "Lauren Jones", "sex": "F", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2024 Jackpot 100mi (14:46:13)", "2026 DS Entrant PB"],
    },
    1070: {
        "name": "Bob Hearn", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2019 D3 (150.12 mi)", "2026 DS Entrant PB"],
    },
    1489: {
        "name": "Bob Hearn", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2015 DS (149.13 mi)"],
    },
    24877: {
        "name": "Bob Hearn", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2025 DS M60 (130.56 mi)"],
    },
    1270: {
        "name": "Jian Springer", "sex": "F", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2025 Worlds (146.36 mi)", "2026 DS Entrant PB"],
    },
    24866: {
        "name": "Jian Springer", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2024 DS (141.92 mi)"],
    },
    25808: {
        "name": "Jian Springer", "sex": "F", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2026 Jackpot 100mi (15:40:48)"],
    },
    2748: {
        "name": "Aoife Mundow", "sex": "F", "country": "IRL",
        "categories": ["national_record", "ds2026_entrant_pb"],
        "badges": ["IRL Ref (143.77 mi)", "2026 DS Entrant PB"],
    },
    1033: {
        "name": "Jordan Camastro", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2020 DS (143.62 mi)", "2026 DS Entrant PB"],
    },
    25801: {
        "name": "Scott Munson", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2026 Jackpot 100mi (13:37:03)", "2026 DS Entrant PB"],
    },
    25803: {
        "name": "Pete Kostelnick", "sex": "M", "country": "USA",
        "categories": ["negative_split", "ds2026_entrant_pb"],
        "badges": ["2026 Jackpot 100mi (13:57:21)", "+0.85% Even"],
    },
    24857: {
        "name": "Laura Sheridan", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2024 DS (132.64 mi)", "2026 DS Entrant PB"],
    },
    815: {
        "name": "Philip Sebastiani", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2023 Perpetual Motion (131.17 mi)", "2026 DS Entrant PB"],
    },
    1071: {
        "name": "Micah Morgan", "sex": "F", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2019 D3 (130.74 mi)", "2026 DS Entrant PB"],
    },
    751: {
        "name": "Cole Crosby", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2026 D3 (127.51 mi)", "2026 DS Entrant PB"],
    },
    24873: {
        "name": "Mark Marzen", "sex": "M", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2025 DS (120.05 mi)", "2026 DS Entrant PB"],
    },
    974: {
        "name": "Sage Canaday", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2025 D3 (116.07 mi)", "2026 DS Entrant PB"],
    },
    26157: {
        "name": "Jordan Buck", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2025 Tunnel Hill 100 (14:22:25)", "2026 DS Entrant PB"],
    },
    24872: {
        "name": "Joyce Payne-Monsanto", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2025 DS (100.66 mi)", "2026 DS Entrant PB"],
    },
    24854: {
        "name": "Sierra DeGroff", "sex": "F", "country": "USA",
        "categories": ["desert_solstice", "ds2026_entrant_pb"],
        "badges": ["2023 DS (100.16 mi)", "2026 DS Entrant PB"],
    },
    25813: {
        "name": "Jessica McBride", "sex": "F", "country": "CAN",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2026 Jackpot 100mi (17:01:12)", "2026 DS Entrant PB"],
    },
    25865: {
        "name": "Zach Bitter", "sex": "M", "country": "USA",
        "categories": ["ds2026_entrant_pb"],
        "badges": ["2021 Tunnel Hill 100 (12:47:49)"],
    },
}

ENTRANT_NAME_KEYS_2026 = {
    "stephanie gicquel": 695588,
    "jordan buck": 695578,
    "sage canaday": 695591,
    "cole crosby": 695590,
    "philip sebastiani": 695580,
    "jian springer": 695584,
    "zach bitter": 695592,
    "laura sheridan": 695576,
    "ryan montgomery": 695585,
    "scott munson": 695595,
    "dylan hayes": 695593,
    "joyce payne-monsanto": 695587,
    "joyce payne": 695587,
    "lauren jones": 695577,
    "micah morgan": 695598,
    "matthew urbanski": 695596,
    "mark marzen": 695586,
    "sierra degroff": 695599,
    "pete kostelnick": 695589,
    "bob hearn": 695597,
    "jordan camastro": 695582,
    "jessica mcbride": 695581,
    "aoife ni mhaoileoin": 695579,
    "aoife mundow": 695594,
}


def norm_name(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode("ascii")
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"[^a-zA-Z0-9\s-]", " ", s).lower()
    return " ".join(s.split())


def token_set(s: str) -> set[str]:
    return {t for t in re.split(r"[\s-]+", norm_name(s)) if len(t) > 1}


def split_band(pct: float | None) -> str | None:
    if pct is None:
        return None
    if pct < 0:
        return "negative"
    if pct <= EVEN_PCT:
        return "even"
    if pct <= NEAR_EVEN_PCT:
        return "near-even"
    return "positive"


def interpolate_100mi_s(pts: list[list[float]]) -> float | None:
    if not pts:
        return None
    prev_t, prev_d = 0.0, 0.0
    for t, d in pts:
        if d >= 100.0 * MILE_M - 250.0 and d >= 100.0 * MILE_M:
            if d == prev_d:
                return float(t)
            frac = (100.0 * MILE_M - prev_d) / (d - prev_d)
            return round(prev_t + frac * (t - prev_t), 1)
        prev_t, prev_d = float(t), float(d)
    # If stopped within 150m of 100mi (like 160,800m on 400m track = 402 laps), scale linearly
    if pts[-1][1] >= 160750.0:
        return round(pts[-1][0] * (100.0 * MILE_M / pts[-1][1]), 1)
    return None


SPECIAL_NAME_FIXES = {
    "Coury Nick": "Nick Coury",
}


def clean_runner_name(name: str) -> str:
    raw = " ".join((name or "").strip().split())
    if not raw:
        return raw
    if raw in SPECIAL_NAME_FIXES:
        return SPECIAL_NAME_FIXES[raw]
    if "," in raw:
        parts = [p.strip() for p in raw.split(",", 1)]
        if len(parts) == 2 and parts[0] and parts[1]:
            raw = f"{parts[1]} {parts[0]}"
    tokens = raw.split()
    if len(tokens) == 2 and tokens[0].isupper() and len(tokens[0]) > 1 and not tokens[1].isupper():
        raw = f"{tokens[1]} {tokens[0].title()}"
    elif any(t.isupper() and len(t) > 2 for t in tokens):
        raw = " ".join(t.title() if (t.isupper() and len(t) > 2) else t for t in tokens)
    return SPECIAL_NAME_FIXES.get(raw, raw)


def compute_split_100mi_pct(pts: list[list[float]], t100: float | None) -> float | None:
    if not pts or not t100 or t100 <= 0:
        return None
    half_d = 50.0 * MILE_M
    prev_t, prev_d = 0.0, 0.0
    t50 = None
    for t, d in pts:
        if d >= half_d:
            if d > prev_d:
                t50 = prev_t + ((half_d - prev_d) / (d - prev_d)) * (t - prev_t)
            else:
                t50 = t
            break
        prev_t, prev_d = float(t), float(d)
    if t50 is None or t50 <= 0 or t100 <= t50:
        return None
    t_second = t100 - t50
    return round((t_second - t50) / t100 * 100.0, 2)


def fetch_db_splits(cur: sqlite3.Cursor, rid: int) -> list[list[float]]:
    cur.execute(
        "SELECT elapsed_time_s, cumulative_distance_m FROM splits WHERE result_id=? ORDER BY sequence_num, elapsed_time_s",
        (rid,),
    )
    pts: list[list[float]] = []
    last_t = -1.0
    last_d = -1.0
    for t, d in cur.fetchall():
        if t is None or d is None or t <= 0 or d <= 0:
            continue
        tf = round(float(t), 1)
        df = round(float(d), 1)
        if tf > last_t and df >= last_d:
            pts.append([tf, df])
            last_t, last_d = tf, df
    return pts


def build_benchmarks(conn: sqlite3.Connection) -> dict:
    cur = conn.cursor()
    items = []
    for rid, cfg in CURATED_BENCHMARKS.items():
        cur.execute(
            """
            SELECT r.result_id, e.edition_year, e.series_name, e.discipline,
                   a.full_name, a.country, r.sex_category,
                   r.final_distance_m, r.final_time_s, r.place_overall,
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='halves'),
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='100mi_within_24h')
            FROM results r
            JOIN events e ON e.event_id = r.event_id
            JOIN athletes a ON a.athlete_id = r.athlete_id
            WHERE r.result_id = ?
            """,
            (rid,),
        )
        row = cur.fetchone()
        if not row:
            raise RuntimeError(f"Curated result_id {rid} missing from publishable DB")
        _, year, series, disc, raw_name, db_country, db_sex, final_dm, final_ts, place, sp_halves, sp_100 = row
        pts = fetch_db_splits(cur, rid)
        if not pts:
            raise RuntimeError(f"No splits for curated result_id {rid}")

        name = cfg.get("name") or raw_name
        sex = cfg.get("sex") or db_sex
        country = cfg.get("country") or db_country

        if disc == "100_mile":
            final_100_s = float(final_ts) if final_ts else pts[-1][0]
            if pts[-1][1] < 100.0 * MILE_M - 10.0 or abs(pts[-1][0] - final_100_s) > 10.0:
                if final_100_s > pts[-1][0]:
                    pts.append([round(final_100_s, 1), round(100.0 * MILE_M, 1)])
            t_100mi_s = round(final_100_s, 1)
            has_24h = False
            has_100mi = True
            final_24h_m = None
            final_24h_mi = None
            split_24h_pct = None
            split_100mi_pct = round(float(sp_halves), 2) if sp_halves is not None else compute_split_100mi_pct(pts, t_100mi_s)
        else:
            # 24_hour
            official_m = float(final_dm) if final_dm else pts[-1][1]
            official_round = round(official_m, 1)
            last_t, last_d = pts[-1]
            # Clamp trailing 1-2min sensor overrun (e.g. 86401s) back to 24.0h
            if DAY_S < last_t <= DAY_S + 120:
                pts[-1][0] = DAY_S
                last_t = DAY_S
            # Rescale tiny over-count laps to official measured 24h distance
            if official_m < last_d <= official_m * 1.02 and last_d > 0:
                scale = official_m / last_d
                pts = [[t, round(d * scale, 1)] for t, d in pts]
                last_t, last_d = pts[-1]
            if last_t == DAY_S and abs(official_round - last_d) <= max(100.0, official_round * 0.01):
                pts[-1][1] = official_round
                last_d = official_round
            # Close out full-day races cleanly to 24.0h official distance when full day reached
            if official_round >= last_d - 0.5 and 22.5 * 3600 <= last_t < DAY_S:
                pts.append([DAY_S, official_round])
            last_t = pts[-1][0]
            has_24h = (official_m >= 100.0 * MILE_M * 0.99) and (last_t >= 22.5 * 3600)
            final_24h_m = round(official_m, 1) if has_24h else None
            final_24h_mi = round(official_m / MILE_M, 2) if has_24h else None
            split_24h_pct = round(float(sp_halves), 2) if (has_24h and sp_halves is not None) else None

            t_100mi_s = interpolate_100mi_s(pts)
            # Exclude 18h+ ultra-slow 100mi passes from fast 100mi benchmark set unless dedicated/competitive
            has_100mi = t_100mi_s is not None and t_100mi_s <= 18.0 * 3600
            if has_100mi:
                split_100mi_pct = round(float(sp_100), 2) if sp_100 is not None else compute_split_100mi_pct(pts, t_100mi_s)
            else:
                split_100mi_pct = None

        nk = norm_name(name)
        entrant_pid = ENTRANT_NAME_KEYS_2026.get(nk)

        items.append({
            "id": f"db_{rid}",
            "rid": rid,
            "name": name,
            "year": int(year),
            "series": series,
            "discipline": disc,
            "sex": sex,
            "country": country,
            "place": place,
            "categories": cfg["categories"],
            "badges": cfg["badges"],
            "has_24h": has_24h,
            "has_100mi": has_100mi,
            "final_24h_m": final_24h_m,
            "final_24h_mi": final_24h_mi,
            "t_100mi_s": t_100mi_s if has_100mi else None,
            "split_24h_pct": split_24h_pct,
            "band_24h": split_band(split_24h_pct),
            "split_100mi_pct": split_100mi_pct,
            "band_100mi": split_band(split_100mi_pct),
            "entrant_2026_pid": entrant_pid,
            "pts": pts,
        })

    # Sort nicely by 24h distance desc then 100mi time asc
    items.sort(key=lambda x: (-(x["final_24h_mi"] or 0), x["t_100mi_s"] or 999999, -x["year"]))

    presets = [
        {
            "id": "mens_24h_records",
            "label": "Men's 24h Record Watch",
            "desc": "Compare vs Coury 2021 US NR (-1.03%), Sorokin 2022 WR, Piotrowski POL NR & Kostelnick DS",
            "mode": "24h",
            "target_24h_mi": 173.02,
            "target_100mi_s": 40753,
            "benchmark_ids": ["db_929", "db_1589", "db_1590", "db_1488"],
        },
        {
            "id": "womens_24h_records",
            "label": "Women's 24h Record Watch",
            "desc": "Compare vs Webster 2025 WR, Nakata 2023, Herron 2019 US NR, Lizak DS CR, Gicquel & Lauren Jones",
            "mode": "24h",
            "target_24h_mi": 167.84,
            "target_100mi_s": 45671,
            "benchmark_ids": ["db_1215", "db_106", "db_1973", "db_1049", "db_1684", "db_24863"],
        },
        {
            "id": "mens_100mi_records",
            "label": "Men's 100mi Record Watch",
            "desc": "Compare vs Sorokin 100mi WR (10:51:39), Sorokin 2022 24h WR split, Bitter 2019 US NR (-0.01%), Bitter 2013 DS CR, Olsson & Pannu",
            "mode": "100mi",
            "target_24h_mi": 173.02,
            "target_100mi_s": 40749,
            "benchmark_ids": ["db_1589", "db_1001", "db_1511", "db_25972", "db_25799"],
        },
        {
            "id": "womens_100mi_records",
            "label": "Women's 100mi Record Watch",
            "desc": "Compare vs Paulson 2026, Jennings 2025 IRL NR, Herron 2017 TH, Herron DS CR & DS Neg Split",
            "mode": "100mi",
            "target_24h_mi": 167.84,
            "target_100mi_s": 46937,
            "benchmark_ids": ["db_25800", "db_26156", "db_26246", "db_1063", "db_944"],
        },
        {
            "id": "negative_split_legends",
            "label": "Negative & Even Split Masterclass",
            "desc": "Textbooks in conservative opening & strong closing: Coury -1.03%, Leblond +0.30%, Weber +0.75%, Sorokin 2021",
            "mode": "24h",
            "target_24h_mi": 160.0,
            "target_100mi_s": 43200,
            "benchmark_ids": ["db_929", "db_1827", "db_3910", "db_3606", "db_1264"],
        },
        {
            "id": "intl_masters_watch",
            "label": "2026 Nat'l & Masters Watch",
            "desc": "Storylines in the 2026 field: Gicquel (FRA), Mundow (IRL), Hearn (M60), Springer (F55), Urbanski",
            "mode": "24h",
            "target_24h_mi": 155.0,
            "target_100mi_s": 48600,
            "benchmark_ids": ["db_1684", "db_2748", "db_1070", "db_24877", "db_1270", "db_1234"],
        },
    ]

    return {"benchmarks": items, "presets": presets}


def match_db_runner(db_rows: list[dict], name: str) -> dict | None:
    nt = token_set(name)
    best = None
    best_score = 0
    for r in db_rows:
        rt = token_set(r["name"])
        if nt == rt:
            return r
        overlap = len(nt & rt)
        if overlap >= 2 and overlap > best_score:
            best = r
            best_score = overlap
    # Explicit nickname/surname match for Pam Smith / Proffitt Smith etc.
    for r in db_rows:
        rn = norm_name(r["name"])
        if "smith" in nt and "smith" in rn and ("pam" in nt or "pamela" in nt) and ("pam" in rn or "pamela" in rn):
            return r
    return best


def build_editions(conn: sqlite3.Connection) -> dict:
    cur = conn.cursor()
    editions = {}

    # 1. Aravaipa-hosted editions (2026 live + 2025, 2024, 2023)
    aravaipa_years = [
        (2026, "desert_solstice-2026", 571, True),
        (2025, "desert_solstice-2025", 464, False),
        (2024, "desert_solstice-2024", 374, False),
        (2023, "desert_solstice-2023", 296, False),
    ]

    for year, slug, eid, is_live in aravaipa_years:
        print(f"Fetching Aravaipa Live DS {year} (event_id={eid})...")
        snap = fetch_aravaipa_live.fetch_event_snapshot(event_id=eid, slug=slug)

        # Pull official DB rows for reconciliation on historical years
        cur.execute(
            """
            SELECT r.result_id, a.full_name, a.country, r.sex_category,
                   r.final_distance_m, r.place_overall,
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='halves'),
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='100mi_within_24h')
            FROM results r
            JOIN events e ON e.event_id = r.event_id
            JOIN athletes a ON a.athlete_id = r.athlete_id
            WHERE LOWER(e.series_name) LIKE '%solstice%' AND e.discipline = '24_hour' AND e.edition_year = ?
            """,
            (year,),
        )
        db_rows = [
            {
                "rid": row[0], "name": row[1], "country": row[2], "sex": row[3],
                "final_m": row[4], "place": row[5], "sp_24": row[6], "sp_100": row[7],
            }
            for row in cur.fetchall()
        ]

        loop_m = snap["loop_m"]
        runners_out = []
        for r in snap["runners"]:
            laps = r["laps"]
            pts = [[t, round(lap * loop_m, 1)] for lap, t in laps]
            m_db = match_db_runner(db_rows, r["name"]) if db_rows else None
            official_m = float(m_db["final_m"]) if (m_db and m_db["final_m"]) else (pts[-1][1] if pts else 0.0)
            note = None
            if m_db and m_db["final_m"] and pts and abs(m_db["final_m"] - pts[-1][1]) > 3 * loop_m:
                note = f"Feed crossings stopped at {pts[-1][1]/MILE_M:.2f} mi; official 24h finish {m_db['final_m']/MILE_M:.2f} mi"
            elif pts and official_m > pts[-1][1] and pts[-1][0] >= 23.0 * 3600:
                # Official partial-lap Restmetervermessung endpoint at 24:00:00
                pts.append([DAY_S, round(official_m, 1)])

            t100 = interpolate_100mi_s(pts)
            runners_out.append({
                "pid": r["pid"],
                "bib": r["bib"],
                "name": r["name"],
                "sex": r["sex"] or (m_db["sex"] if m_db else None),
                "age": r.get("age"),
                "ag": r.get("ag"),
                "country": r["country"] or (m_db["country"] if m_db else None),
                "place": r["place"],
                "final_m": round(official_m, 1) if official_m else 0.0,
                "t_100mi_s": t100,
                "split_24h_pct": round(float(m_db["sp_24"]), 2) if (m_db and m_db["sp_24"] is not None) else None,
                "split_100mi_pct": round(float(m_db["sp_100"]), 2) if (m_db and m_db["sp_100"] is not None) else compute_split_100mi_pct(pts, t100),
                "laps": laps,
                "note": note,
            })

        # Sort DS 2026 by bib for clean pre-race roster when no laps yet; past editions by final_m desc
        if is_live and all(len(x["laps"]) == 0 for x in runners_out):
            runners_out.sort(key=lambda x: (int(x["bib"]) if str(x["bib"]).isdigit() else 999, x["name"]))
        else:
            runners_out.sort(key=lambda x: (-x["final_m"], x["t_100mi_s"] or 999999, x["name"]))

        editions[str(year)] = {
            "year": year,
            "slug": slug,
            "event_id": eid,
            "race_id": snap["race_id"],
            "is_live": is_live,
            "source": "aravaipa_live",
            "gun": snap["gun"],
            "cutoff": snap["cutoff"],
            "loop_m": loop_m,
            "lap_split_ids": snap["lap_split_ids"],
            "fetched_at": snap["fetched_at"],
            "runners": runners_out,
        }

    # 2. Historical DB-backed editions (2022, 2021, 2020, 2019, 2015, 2014, 2013, 2012)
    for year in [2022, 2021, 2020, 2019, 2015, 2014, 2013, 2012]:
        cur.execute(
            """
            SELECT r.result_id, a.full_name, a.country, r.sex_category,
                   r.final_distance_m, r.place_overall, e.start_date, e.loop_distance_m,
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='halves'),
                   (SELECT sc.split_pct FROM split_classifications sc WHERE sc.result_id=r.result_id AND sc.method='100mi_within_24h')
            FROM results r
            JOIN events e ON e.event_id = r.event_id
            JOIN athletes a ON a.athlete_id = r.athlete_id
            WHERE LOWER(e.series_name) LIKE '%solstice%'
              AND e.discipline = '24_hour'
              AND e.edition_year = ?
              AND (SELECT COUNT(*) FROM splits s WHERE s.result_id = r.result_id) >= 20
            ORDER BY r.final_distance_m DESC
            """,
            (year,),
        )
        rows = cur.fetchall()
        if not rows:
            continue
        runners_out = []
        loop_m = float(rows[0][7] or 400.0)
        start_date = rows[0][6]
        for idx, (rid, name, country, sex, final_dm, place, _, _, sp_24, sp_100) in enumerate(rows, 1):
            name = clean_runner_name(name)
            pts = fetch_db_splits(cur, rid)
            if not pts:
                continue
            official_m = float(final_dm) if final_dm else pts[-1][1]
            if official_m > pts[-1][1] and pts[-1][0] < DAY_S and pts[-1][0] >= 23.0 * 3600:
                pts.append([DAY_S, round(official_m, 1)])
            t100 = interpolate_100mi_s(pts)
            # Fill canonical missing sex for DB historical records
            nk = norm_name(name)
            if not sex:
                if any(k in nk for k in ["camille herron", "pam smith", "marisa lizak", "katalin nagy", "traci falbo"]):
                    sex = "F"
                else:
                    sex = "M"
            runners_out.append({
                "pid": rid,
                "bib": str(place or idx),
                "name": name,
                "sex": sex,
                "country": country or "USA",
                "place": place or idx,
                "final_m": round(official_m, 1),
                "t_100mi_s": t100,
                "split_24h_pct": round(float(sp_24), 2) if sp_24 is not None else None,
                "split_100mi_pct": round(float(sp_100), 2) if sp_100 is not None else compute_split_100mi_pct(pts, t100),
                "pts": pts,
            })
        editions[str(year)] = {
            "year": year,
            "slug": f"desert_solstice-{year}",
            "event_id": None,
            "is_live": False,
            "source": "nsr_db",
            "gun": f"{start_date}T15:00:00.000Z" if start_date else None,
            "loop_m": loop_m,
            "runners": runners_out,
        }

    return editions


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn, report = consent.open_publishable(DB_PATH)
    print(consent.describe(report))

    bench_payload = build_benchmarks(conn)
    # Public-timer benchmarks not in the NSR DB (e.g. Sorokin 100mi WR, Mobii lap data)
    import external_benchmarks  # noqa: E402
    external_benchmarks.merge_into(bench_payload, offline=True)
    bench_path = DATA_DIR / "benchmarks.json"
    bench_path.write_text(json.dumps(bench_payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {len(bench_payload['benchmarks'])} benchmarks and {len(bench_payload['presets'])} presets -> {bench_path} ({bench_path.stat().st_size / 1024:.1f} KB)")

    editions_payload = build_editions(conn)
    ed_path = DATA_DIR / "ds_editions.json"
    ed_path.write_text(json.dumps(editions_payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"Wrote {len(editions_payload)} Desert Solstice editions -> {ed_path} ({ed_path.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
