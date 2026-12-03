"""Shared constants, label mappings, and text formatting for PhotoScout event models."""

from __future__ import annotations

import re
from typing import Any

NOT_EVENT_REASON_KEYS: list[str] = [
    "event",
    "tickets",
    "recap",
    "news",
    "promo",
    "season",
    "other",
]

NOT_EVENT_REASONS: dict[str, str] = {
    "event": "An actual upcoming event people can attend at the stated time",
    "tickets": "tickets or registrations opening",
    "recap": "a recap or thank-you for a past event",
    "news": "results, awards, news or announcement",
    "promo": "merchandise, travel package or advert",
    "season": "a season or list of multiple events",
    "other": "not an event",
}

ALL_CATEGORIES: list[str] = [
    "Motorsport",
    "Cars & bikes",
    "Live music",
    "Nightlife",
    "Festivals",
    "Markets",
    "Country & agricultural",
    "Sport",
    "Arts & culture",
    "Food & drink",
    "Community",
    "Heritage & machinery",
    "Seasonal",
    "Event",
]

PHOTO_APPEAL_LEVELS: list[str] = [
    "Webinars, online-only events, classes, courses, AGMs or trivia (0-15)",
    "Talks, tours, presentations, award nights or club meetings (20-40)",
    "Community fairs, museum open days, small markets or indoor exhibitions (45-65)",
    "Car and bike shows, live bands, rodeos or big outdoor markets (70-85)",
    "Fireworks, air shows, parades, festivals of light or motorsport on track (90-100)",
]

CATEGORY_TO_ID: dict[str, int] = {cat: idx for idx, cat in enumerate(ALL_CATEGORIES)}
NOT_EVENT_REASON_TO_ID: dict[str, int] = {key: idx for idx, key in enumerate(NOT_EVENT_REASON_KEYS)}

_CATEGORY_LOWER_MAP: dict[str, str] = {cat.lower(): cat for cat in ALL_CATEGORIES}
_POSITIVE_VET_VALUES = {"1", "true", "yes", "event", "ok", "keep", "valid", "good"}

_REASON_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "tickets",
        re.compile(r"\b(ticket|tickets|registration|registrations|entries\s+open|early\s+bird|presale|on\s+sale|box\s+office)\b", re.I),
    ),
    (
        "recap",
        re.compile(r"\b(recap|thank[\s-]?you|thanks\s+for\s+coming|highlights\s+from|past\s+event|wrapped\s+up|photo\s+gallery\s+from)\b", re.I),
    ),
    (
        "news",
        re.compile(r"\b(results|winners?|awards?|announcement|announced|press\s+release|news|update|postponed|cancelled)\b", re.I),
    ),
    (
        "promo",
        re.compile(r"\b(merch|merchandise|travel\s+package|advert|sponsored|promo|discount\s+code|shop\s+now|vendor\s+application|stallholder)\b", re.I),
    ),
    (
        "season",
        re.compile(r"\b(season|calendar|schedule\s+of\s+events|upcoming\s+events|full\s+lineup|what'?s\s+on|multiple\s+events)\b", re.I),
    ),
]


def format_event_text(row: dict[str, Any]) -> str:
    """Format an event row dict into the canonical classifier input string."""
    lines = [
        f"Title: {(row.get('title') or '').strip()}",
        f"Venue: {(row.get('venue_name') or row.get('venue') or '(none)').strip() or '(none)'}",
        f"Address: {(row.get('address') or '(none)').strip() or '(none)'}",
        f"Source: {(row.get('source') or 'unknown').strip()}",
    ]
    if row.get("vehicles"):
        lines.append(f"Vehicles: {row['vehicles']}")
    if row.get("disciplines"):
        lines.append(f"Disciplines: {row['disciplines']}")
    desc = (row.get("description") or "").strip()[:1500] or "(none)"
    lines.append(f"Description: {desc}")
    return "\n".join(lines)


def normalize_category(category: str | None) -> str:
    """Map a category string to an exact entry in ALL_CATEGORIES, defaulting to 'Event'."""
    if not category:
        return "Event"
    cleaned = category.strip()
    if not cleaned:
        return "Event"
    return _CATEGORY_LOWER_MAP.get(cleaned.lower(), "Event")


def score_to_bucket(score: float | int | None, default: int = 2) -> int:
    """Map a 0..100 photo appeal score to a 5-level ordinal bucket 0..4."""
    if score is None:
        return default
    try:
        numeric = float(score)
    except (TypeError, ValueError):
        return default
    return min(4, max(0, round(numeric / 25.0)))


def infer_not_event_reason(reason_or_text: str | None) -> str:
    """Map a free-text rejection note or key to one of NOT_EVENT_REASON_KEYS (never 'event')."""
    if not reason_or_text:
        return "other"
    lowered = str(reason_or_text).strip().lower()
    if lowered in NOT_EVENT_REASON_TO_ID and lowered != "event":
        return lowered
    for key, desc in NOT_EVENT_REASONS.items():
        if key != "event" and desc.lower() == lowered:
            return key
    for key, pattern in _REASON_PATTERNS:
        if pattern.search(lowered):
            return key
    return "other"


def is_positive_vet_value(value: Any) -> bool | None:
    """Interpret a vet column value as True (event), False (not event), or None (unset)."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(int(value))
    text = str(value).strip().lower()
    if not text:
        return None
    if text in _POSITIVE_VET_VALUES:
        return True
    return False
