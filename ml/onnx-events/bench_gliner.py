"""Benchmark zero-shot GLiNER entity extraction latency and accuracy on PhotoScout SQLite events."""

from __future__ import annotations

import argparse
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

from common import format_event_text

ENTITY_LABELS = ["event_name", "date", "time", "venue", "address", "price"]


def _load_events(db_path: Path, limit: int) -> list[dict[str, Any]]:
    if not db_path.exists():
        raise SystemExit(f"Events DB not found: {db_path}")

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        cols = {row[1] for row in conn.execute('PRAGMA table_info("events")').fetchall()}
        wanted = [
            "id",
            "title",
            "description",
            "venue_name",
            "venue",
            "address",
            "price_text",
            "source",
            "vehicles",
            "disciplines",
        ]
        select_cols = [c for c in wanted if c in cols]
        if not select_cols:
            return []
        query = f"SELECT {', '.join(select_cols)} FROM events WHERE title IS NOT NULL LIMIT ?"
        rows = conn.execute(query, (limit,)).fetchall()
        return [{k: r[k] for k in r.keys()} for r in rows]
    finally:
        conn.close()


def _fuzzy_match(expected: str | None, extracted: list[str]) -> bool | None:
    if not expected or not expected.strip():
        return None
    exp = expected.strip().lower()
    for cand in extracted:
        c = cand.strip().lower()
        if c and (c in exp or exp in c):
            return True
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark GLiNER zero-shot entity extraction on PhotoScout events.")
    parser.add_argument("--db", default="../../data/events/event-scout.db", help="Path to event-scout.db")
    parser.add_argument("--limit", type=int, default=25, help="Max events to benchmark")
    parser.add_argument("--model", default="urchade/gliner_small-v2.1", help="GLiNER HuggingFace model ID")
    args = parser.parse_args()

    try:
        from gliner import GLiNER
    except ImportError:
        print(
            "GLiNER is not installed in the active environment.\n"
            "Run with the optional extra:\n"
            "  uv run --extra gliner bench_gliner.py\n"
            "or install it into the virtualenv:\n"
            "  uv sync --extra gliner",
            file=sys.stderr,
        )
        raise SystemExit(1)

    db_path = Path(args.db).resolve()
    events = _load_events(db_path, args.limit)
    if not events:
        raise SystemExit(f"No events found in {db_path}")

    print(f"[gliner] Loading {args.model} on CPU...")
    model = GLiNER.from_pretrained(args.model)

    latencies_ms: list[float] = []
    comparisons: dict[str, list[bool]] = {"venue": [], "address": [], "price": []}
    samples: list[dict[str, Any]] = []

    for idx, row in enumerate(events):
        text = format_event_text(row)
        t0 = time.perf_counter()
        entities = model.predict_entities(text, ENTITY_LABELS, threshold=0.35)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        latencies_ms.append(elapsed_ms)

        grouped: dict[str, list[str]] = {label: [] for label in ENTITY_LABELS}
        for ent in entities:
            label = ent.get("label")
            val = (ent.get("text") or "").strip()
            if label in grouped and val and val not in grouped[label]:
                grouped[label].append(val)

        venue_gt = row.get("venue_name") or row.get("venue")
        for field, gt_val in (
            ("venue", venue_gt),
            ("address", row.get("address")),
            ("price", row.get("price_text")),
        ):
            hit = _fuzzy_match(gt_val, grouped[field])
            if hit is not None:
                comparisons[field].append(hit)

        if idx < 5:
            samples.append(
                {
                    "title": row.get("title"),
                    "latencyMs": round(elapsed_ms, 1),
                    "groundTruth": {
                        "venue": venue_gt or "",
                        "address": row.get("address") or "",
                        "price": row.get("price_text") or "",
                    },
                    "extracted": grouped,
                }
            )

    arr = np.array(latencies_ms, dtype=np.float64)
    p50 = float(np.percentile(arr, 50))
    p95 = float(np.percentile(arr, 95))

    print("=== GLiNER Benchmark Results ===")
    print(f"Model         : {args.model}")
    print(f"Events tested : {len(events)}")
    print(f"CPU latency   : p50={p50:.1f} ms/event, p95={p95:.1f} ms/event, mean={float(arr.mean()):.1f} ms/event")
    for field, hits in comparisons.items():
        if hits:
            acc = sum(hits) / len(hits) * 100.0
            print(f"Match ({field:7s}): {sum(hits)}/{len(hits)} ({acc:.1f}%)")
        else:
            print(f"Match ({field:7s}): 0 non-empty DB ground-truth rows")

    print("\n=== Sample Extractions ===")
    for i, s in enumerate(samples, start=1):
        print(f"[{i}] {s['title']} ({s['latencyMs']} ms)")
        print(f"    DB       : {s['groundTruth']}")
        print(f"    Extracted: {s['extracted']}")


if __name__ == "__main__":
    main()
