"""Export PhotoScout SQLite event & crawler data into train/val JSONL datasets."""

from __future__ import annotations

import argparse
import json
import random
import sqlite3
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from common import (
    ALL_CATEGORIES,
    CATEGORY_TO_ID,
    NOT_EVENT_REASON_KEYS,
    NOT_EVENT_REASON_TO_ID,
    format_event_text,
    infer_not_event_reason,
    is_positive_vet_value,
    normalize_category,
    score_to_bucket,
)

BOOTSTRAP_NEGATIVE_TEMPLATES: list[dict[str, str]] = [
    {
        "title": "Privacy Policy & Cookie Preferences",
        "venue_name": "",
        "address": "",
        "source": "websearch",
        "description": "We use essential and analytics cookies to improve your browsing experience. Manage consent settings or read our full privacy policy and terms of service.",
        "reason": "other",
    },
    {
        "title": "Terms of Use & Website Disclaimer",
        "venue_name": "",
        "address": "",
        "source": "websearch",
        "description": "By accessing this site you agree to our terms and conditions, copyright notice, and acceptable use guidelines.",
        "reason": "other",
    },
    {
        "title": "General Admission & VIP Ticket Tiers Now On Sale",
        "venue_name": "Ticketing Portal",
        "address": "Sydney NSW",
        "source": "eventbrite",
        "description": "Early bird ticket release opens Friday at 9:00 AM. Compare Bronze, Silver, and Gold VIP hospitality tiers and booking fees before tickets sell out.",
        "reason": "tickets",
    },
    {
        "title": "Driver Registrations Open for 2026 Championship",
        "venue_name": "Online Entry System",
        "address": "Bathurst NSW",
        "source": "websearch",
        "description": "Competitor entries and pit garage allocations are now open online. Submit your licence number and entry fee before the cutoff date.",
        "reason": "tickets",
    },
    {
        "title": "Pre-Sale Pass Allocation & Waitlist Registration",
        "venue_name": "Box Office",
        "address": "Melbourne VIC",
        "source": "ticketmaster",
        "description": "Sign up for member presale access codes and ticketing FAQ. General public ticket release follows next Tuesday.",
        "reason": "tickets",
    },
    {
        "title": "Thank You for Coming to Our Autumn Market!",
        "venue_name": "Showground Pavilion",
        "address": "Orange NSW",
        "source": "facebook",
        "description": "What a huge weekend! Thank you to all stallholders, volunteers, and visitors who made last Sunday unforgettable. Check out the recap photo gallery.",
        "reason": "recap",
    },
    {
        "title": "2025 Nationals Highlights & Post-Event Recap",
        "venue_name": "Eastern Creek",
        "address": "Sydney NSW",
        "source": "websearch",
        "description": "Relive all the best moments from last month's race weekend. Read our full event recap, behind-the-scenes wrap, and photographer highlights.",
        "reason": "recap",
    },
    {
        "title": "Weekend Festival Wrap-Up & Lost Property Notice",
        "venue_name": "Civic Park",
        "address": "Newcastle NSW",
        "source": "facebook",
        "description": "Thanks everyone for attending yesterday's festival. If you lost keys or sunglasses near the main stage, email our office.",
        "reason": "recap",
    },
    {
        "title": "Official Round 4 Race Results & Championship Standings",
        "venue_name": "Motorsport Newsroom",
        "address": "Brisbane QLD",
        "source": "websearch",
        "description": "Full lap times, podium winners, and updated championship points table following Round 4. Read the steward report and team statements.",
        "reason": "news",
    },
    {
        "title": "Annual Photography Awards Winners Announced",
        "venue_name": "Arts Council",
        "address": "Canberra ACT",
        "source": "websearch",
        "description": "Congratulations to this year's prize recipients and finalists. Read the judges' commentary and full list of winning entries.",
        "reason": "news",
    },
    {
        "title": "Event Postponed Due to Heavy Rain — New Date TBC",
        "venue_name": "Regional Arena",
        "address": "Goulburn NSW",
        "source": "facebook",
        "description": "Official announcement: due to waterlogged grounds, this weekend's fixture has been postponed. Stay tuned for news on rescheduled dates.",
        "reason": "news",
    },
    {
        "title": "2026 Tour Merchandise Bundle & Hoodie Pre-Order",
        "venue_name": "Official Merch Store",
        "address": "",
        "source": "websearch",
        "description": "Shop official tour tees, caps, and limited-edition posters. Use promo code EARLY10 at checkout for 10% off merchandise and travel packages.",
        "reason": "promo",
    },
    {
        "title": "Stallholder & Food Vendor Applications Now Open",
        "venue_name": "Event Management Office",
        "address": "Wollongong NSW",
        "source": "websearch",
        "description": "Calling local food trucks, artisans, and commercial exhibitors! Apply now for a vendor site and review stallholder insurance requirements.",
        "reason": "promo",
    },
    {
        "title": "VIP Travel & Accommodation Package Deals",
        "venue_name": "Travel Partner",
        "address": "Gold Coast QLD",
        "source": "websearch",
        "description": "Book hotel and flight packages with exclusive grandstand hospitality add-ons. Sponsored travel advert.",
        "reason": "promo",
    },
    {
        "title": "2026 Full Season Calendar & Upcoming Events Guide",
        "venue_name": "Regional Tourism",
        "address": "Hunter Valley NSW",
        "source": "websearch",
        "description": "Browse what's on across the entire year: 28 concerts, markets, food festivals, and race meetings listed in our 2026 seasonal schedule.",
        "reason": "season",
    },
    {
        "title": "Winter Term Program — Multiple Workshops & Classes",
        "venue_name": "Community Arts Centre",
        "address": "Ballarat VIC",
        "source": "websearch",
        "description": "See our complete timetable of weekly pottery, life drawing, and youth theatre sessions running from June through August.",
        "reason": "season",
    },
    {
        "title": "2026 Speedway Season Schedule (All 14 Rounds)",
        "venue_name": "State Speedway",
        "address": "Adelaide SA",
        "source": "websearch",
        "description": "Full calendar of every sprintcar, late model, and demolition derby round scheduled across the 2026 racing season.",
        "reason": "season",
    },
    {
        "title": "About Our Venue — Corporate Hire & Contact Us",
        "venue_name": "Heritage Function Centre",
        "address": "Parramatta NSW",
        "source": "websearch",
        "description": "Discover our historic function rooms for weddings, conferences, and private dining. Contact our venue coordinator for floorplans and pricing.",
        "reason": "other",
    },
]


def _get_table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    rows = conn.execute(f'PRAGMA table_info("{table}")').fetchall()
    return {row[1] for row in rows}


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    ).fetchone()
    return row is not None


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


def _has_value(val: Any) -> bool:
    if val is None:
        return False
    if isinstance(val, str):
        return bool(val.strip())
    return True


def _resolve_event_record(row: dict[str, Any]) -> dict[str, Any]:
    """Apply label precedence and sample weighting for one DB event row."""
    has_gold = any(
        _has_value(row.get(k))
        for k in ("manual_vet", "edit_category", "edit_photo_score")
    )
    has_teacher = any(
        _has_value(row.get(k))
        for k in ("llm_vet_note", "llm_category", "llm_photo_score")
    )

    # 1. Vet / is_event precedence: manual_vet > llm_vet_note / not_event > default event
    manual_vet_flag = is_positive_vet_value(row.get("manual_vet"))
    llm_vet_raw = row.get("llm_vet_note")
    if not _has_value(llm_vet_raw):
        llm_vet_raw = row.get("not_event")
    llm_vet_flag = is_positive_vet_value(llm_vet_raw)

    if manual_vet_flag is not None:
        is_event = 1 if manual_vet_flag else 0
        reason = "event" if is_event else infer_not_event_reason(str(row.get("manual_vet")))
    elif llm_vet_flag is not None:
        is_event = 1 if llm_vet_flag else 0
        reason = "event" if is_event else infer_not_event_reason(str(llm_vet_raw))
    else:
        is_event = 1
        reason = "event"

    # 2. Category precedence: edit_category > llm_category > category
    if _has_value(row.get("edit_category")):
        raw_cat = str(row["edit_category"])
    elif _has_value(row.get("llm_category")):
        raw_cat = str(row["llm_category"])
    else:
        raw_cat = str(row.get("category") or "")
    category = normalize_category(raw_cat)

    # 3. Photo appeal precedence: edit_photo_score > llm_photo_score > photo_score
    if _has_value(row.get("edit_photo_score")):
        raw_score = row["edit_photo_score"]
    elif _has_value(row.get("llm_photo_score")):
        raw_score = row["llm_photo_score"]
    else:
        raw_score = row.get("photo_score")
    photo_appeal = 0 if is_event == 0 else score_to_bucket(raw_score, default=2)

    # 4. Disagreement with event_onnx
    onnx_disagreed = False
    if row.get("onnx_present"):
        onnx_is_event = is_positive_vet_value(row.get("onnx_is_event"))
        if llm_vet_flag is not None and onnx_is_event is not None:
            if bool(llm_vet_flag) != bool(onnx_is_event):
                onnx_disagreed = True
        if _has_value(row.get("llm_category")) and _has_value(row.get("onnx_category")):
            if normalize_category(str(row["llm_category"])) != normalize_category(str(row["onnx_category"])):
                onnx_disagreed = True
        if _has_value(row.get("llm_photo_score")) and _has_value(row.get("onnx_photo_appeal")):
            llm_bucket = score_to_bucket(row["llm_photo_score"])
            try:
                onnx_bucket = int(row["onnx_photo_appeal"])
                if abs(llm_bucket - onnx_bucket) >= 1:
                    onnx_disagreed = True
            except (TypeError, ValueError):
                pass
        elif _has_value(row.get("llm_photo_score")) and _has_value(row.get("onnx_photo_score")):
            if score_to_bucket(row["llm_photo_score"]) != score_to_bucket(row["onnx_photo_score"]):
                onnx_disagreed = True

    weight = 2.0 if (has_gold or onnx_disagreed) else 1.0
    label_source = "gold" if has_gold else ("teacher" if has_teacher else "scraped")

    return {
        "id": str(row.get("id") or ""),
        "text": format_event_text(row),
        "is_event": is_event,
        "not_event_reason": reason,
        "not_event_reason_id": NOT_EVENT_REASON_TO_ID[reason],
        "category": category,
        "category_id": CATEGORY_TO_ID[category],
        "photo_appeal": photo_appeal,
        "weight": weight,
        "label_source": label_source,
    }


def _load_events_from_db(db_path: Path) -> list[dict[str, Any]]:
    if not db_path.exists():
        print(f"[warn] Events DB not found at {db_path}; continuing with 0 DB event rows.")
        return []

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        if not _table_exists(conn, "events"):
            print(f"[warn] Table 'events' not found in {db_path}.")
            return []

        event_cols = _get_table_columns(conn, "events")
        wanted_event_cols = [
            "id",
            "title",
            "description",
            "venue_name",
            "venue",
            "address",
            "source",
            "category",
            "photo_score",
            "manual_vet",
            "edit_category",
            "edit_photo_score",
            "llm_vet_note",
            "llm_category",
            "llm_photo_score",
            "not_event",
            "vehicles",
            "disciplines",
        ]
        select_parts = [f'e."{col}" AS "{col}"' for col in wanted_event_cols if col in event_cols]
        if not select_parts:
            return []

        has_onnx = _table_exists(conn, "event_onnx")
        join_sql = ""
        if has_onnx:
            onnx_cols = _get_table_columns(conn, "event_onnx")
            join_key = "event_id" if "event_id" in onnx_cols else ("id" if "id" in onnx_cols else None)
            if join_key and "id" in event_cols:
                select_parts.append(f'(o."{join_key}" IS NOT NULL) AS "onnx_present"')
                for col, alias in [
                    ("is_event", "onnx_is_event"),
                    ("not_event_reason", "onnx_not_event_reason"),
                    ("category", "onnx_category"),
                    ("photo_appeal", "onnx_photo_appeal"),
                    ("photo_score", "onnx_photo_score"),
                ]:
                    if col in onnx_cols:
                        select_parts.append(f'o."{col}" AS "{alias}"')
                join_sql = f'LEFT JOIN event_onnx o ON o."{join_key}" = e.id'

        query = f"SELECT {', '.join(select_parts)} FROM events e {join_sql}"
        rows = conn.execute(query).fetchall()
        records: list[dict[str, Any]] = []
        for row in rows:
            d = _row_to_dict(row)
            if not (d.get("title") or d.get("description")):
                continue
            records.append(_resolve_event_record(d))
        return records
    finally:
        conn.close()


def _load_crawler_negatives(crawler_db_path: Path) -> list[dict[str, Any]]:
    if not crawler_db_path.exists():
        return []

    conn = sqlite3.connect(str(crawler_db_path))
    conn.row_factory = sqlite3.Row
    negatives: list[dict[str, Any]] = []
    try:
        for table in ("finds", "pages"):
            if not _table_exists(conn, table):
                continue
            cols = _get_table_columns(conn, table)
            if "bad" not in cols:
                continue
            select_cols = [
                c
                for c in (
                    "id",
                    "url",
                    "title",
                    "name",
                    "description",
                    "snippet",
                    "text",
                    "content",
                    "venue",
                    "venue_name",
                    "address",
                    "source",
                    "reason",
                    "bad_reason",
                    "bad",
                )
                if c in cols
            ]
            query = f'SELECT {", ".join(select_cols)} FROM "{table}" WHERE bad > 0'
            for idx, row in enumerate(conn.execute(query).fetchall()):
                d = _row_to_dict(row)
                title = (d.get("title") or d.get("name") or d.get("url") or f"crawler-{table}-{idx}").strip()
                desc = (d.get("description") or d.get("snippet") or d.get("text") or d.get("content") or "").strip()
                if not title and not desc:
                    continue
                reason_hint = d.get("bad_reason") or d.get("reason") or f"{title} {desc}"
                reason = infer_not_event_reason(str(reason_hint))
                formatted_row = {
                    "title": title,
                    "venue_name": d.get("venue_name") or d.get("venue") or "",
                    "address": d.get("address") or "",
                    "source": d.get("source") or f"crawler:{table}",
                    "description": desc,
                }
                negatives.append(
                    {
                        "id": f"crawler:{table}:{d.get('id', idx)}",
                        "text": format_event_text(formatted_row),
                        "is_event": 0,
                        "not_event_reason": reason,
                        "not_event_reason_id": NOT_EVENT_REASON_TO_ID[reason],
                        "category": "Event",
                        "category_id": CATEGORY_TO_ID["Event"],
                        "photo_appeal": 0,
                        "weight": 1.0,
                        "label_source": "crawler_bad",
                    }
                )
        return negatives
    finally:
        conn.close()


def _make_bootstrap_negatives() -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for idx, tpl in enumerate(BOOTSTRAP_NEGATIVE_TEMPLATES):
        reason = tpl["reason"]
        records.append(
            {
                "id": f"bootstrap-neg-{idx:03d}",
                "text": format_event_text(tpl),
                "is_event": 0,
                "not_event_reason": reason,
                "not_event_reason_id": NOT_EVENT_REASON_TO_ID[reason],
                "category": "Event",
                "category_id": CATEGORY_TO_ID["Event"],
                "photo_appeal": 0,
                "weight": 1.0,
                "label_source": "bootstrap",
            }
        )
    return records


def _stratified_split(
    records: list[dict[str, Any]], val_ratio: float, seed: int
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    rng = random.Random(seed)
    if val_ratio <= 0.0 or len(records) < 2:
        shuffled = list(records)
        rng.shuffle(shuffled)
        return shuffled, []

    buckets: dict[tuple[int, str, str], list[dict[str, Any]]] = defaultdict(list)
    for rec in records:
        key = (
            rec["is_event"],
            rec["category"] if rec["is_event"] == 1 else rec["not_event_reason"],
            rec["label_source"],
        )
        buckets[key].append(rec)

    train: list[dict[str, Any]] = []
    val: list[dict[str, Any]] = []
    for key in sorted(buckets.keys()):
        group = list(buckets[key])
        rng.shuffle(group)
        if len(group) == 1:
            train.extend(group)
            continue
        n_val = max(1, round(len(group) * val_ratio))
        if n_val >= len(group):
            n_val = len(group) - 1
        val.extend(group[:n_val])
        train.extend(group[n_val:])

    rng.shuffle(train)
    rng.shuffle(val)
    return train, val


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def _build_summary(
    all_rows: list[dict[str, Any]],
    train_rows: list[dict[str, Any]],
    val_rows: list[dict[str, Any]],
    args: argparse.Namespace,
) -> dict[str, Any]:
    positives = [r for r in all_rows if r["is_event"] == 1]
    negatives = [r for r in all_rows if r["is_event"] == 0]
    return {
        "totalRows": len(all_rows),
        "trainRows": len(train_rows),
        "valRows": len(val_rows),
        "positives": len(positives),
        "negatives": len(negatives),
        "valRatio": args.val_ratio,
        "seed": args.seed,
        "bootstrapNegativesUsed": any(r["label_source"] == "bootstrap" for r in all_rows),
        "labelSources": dict(Counter(r["label_source"] for r in all_rows)),
        "categories": dict(Counter(r["category"] for r in positives)),
        "notEventReasons": dict(Counter(r["not_event_reason"] for r in negatives)),
        "photoAppealBuckets": dict(sorted(Counter(str(r["photo_appeal"]) for r in positives).items())),
        "weightedRows": sum(1 for r in all_rows if r["weight"] > 1.0),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export PhotoScout SQLite tables to ONNX training JSONL datasets.")
    parser.add_argument("--db", default="../../data/events/event-scout.db", help="Path to event-scout.db")
    parser.add_argument("--crawler-db", default="../../data/crawler/crawler.db", help="Path to crawler.db")
    parser.add_argument("--out-dir", default="../../data/models/datasets", help="Output directory for JSONL & summary")
    parser.add_argument("--val-ratio", type=float, default=0.15, help="Validation split ratio (default: 0.15)")
    parser.add_argument(
        "--bootstrap-negatives",
        action="store_true",
        help="Synthesize realistic non-event negatives if DB + crawler have fewer than 15 negative rows",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed for deterministic split")
    args = parser.parse_args()

    db_path = Path(args.db).resolve()
    crawler_db_path = Path(args.crawler_db).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    records = _load_events_from_db(db_path)
    crawler_negs = _load_crawler_negatives(crawler_db_path)
    records.extend(crawler_negs)

    neg_count = sum(1 for r in records if r["is_event"] == 0)
    if args.bootstrap_negatives and neg_count < 15:
        boot = _make_bootstrap_negatives()
        records.extend(boot)
        print(f"[info] Added {len(boot)} synthetic bootstrap negatives (DB+crawler had {neg_count} < 15).")

    train_rows, val_rows = _stratified_split(records, args.val_ratio, args.seed)
    _write_jsonl(out_dir / "train.jsonl", train_rows)
    _write_jsonl(out_dir / "val.jsonl", val_rows)

    summary = _build_summary(records, train_rows, val_rows, args)
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    print("=== Dataset Export Summary ===")
    print(f"Output dir      : {out_dir}")
    print(f"Total rows      : {summary['totalRows']} (train={summary['trainRows']}, val={summary['valRows']})")
    print(f"Class balance   : positives={summary['positives']}, negatives={summary['negatives']}")
    print(f"Weighted (2.0x) : {summary['weightedRows']}")
    print(f"Label sources   : {summary['labelSources']}")
    print(f"Not-event reasons: {summary['notEventReasons']}")
    print(f"Photo buckets   : {summary['photoAppealBuckets']}")
    print("Categories (pos):")
    for cat in ALL_CATEGORIES:
        cnt = summary["categories"].get(cat, 0)
        if cnt:
            print(f"  - {cat}: {cnt}")
    if summary["negatives"] == 0:
        print("[warn] 0 negative rows exported. Re-run with --bootstrap-negatives for balanced is_event training.")


if __name__ == "__main__":
    main()
