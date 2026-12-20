"""Pure text normalization, matching, and geometry helpers for OCR grounding."""

from __future__ import annotations

import difflib
import unicodedata
from typing import Any


def normalize_text(text: str) -> str:
    """Case-fold, NFKC-normalize, and keep only Unicode letters/digits.

    Spaces and punctuation are removed because OCR engines vary in how they
    insert word separators and punctuation, especially around CJK/Latin text.
    """

    normalized = unicodedata.normalize("NFKC", str(text)).lower()
    return "".join(ch for ch in normalized if ch.isalnum())


def text_similarity(query: str, candidate: str) -> float:
    a = normalize_text(query)
    b = normalize_text(candidate)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    return float(difflib.SequenceMatcher(None, a, b, autojunk=False).ratio())


def select_text_detection(
    detections: list[dict[str, Any]],
    query: str,
    *,
    threshold: float = 0.62,
) -> dict[str, Any] | None:
    """Return the top candidate whose normalized similarity clears threshold.

    Ranking is (similarity, OCR confidence, -input_index): ties favor higher
    OCR confidence and then the earlier detection in OCR reading order.
    """

    best: dict[str, Any] | None = None
    best_key: tuple[float, float, int] | None = None
    for idx, det in enumerate(detections):
        sim = text_similarity(query, str(det.get("text", "")))
        if sim < threshold:
            continue
        key = (sim, float(det.get("score", 0.0)), -idx)
        if best_key is None or key > best_key:
            best_key = key
            best = {
                **det,
                "similarity": round(sim, 6),
                "selected_by": "text_similarity",
            }
    return best


def bbox_iou(a: list[float] | tuple[float, ...], b: list[float] | tuple[float, ...]) -> float:
    x0, y0 = max(float(a[0]), float(b[0])), max(float(a[1]), float(b[1]))
    x1, y1 = min(float(a[2]), float(b[2])), min(float(a[3]), float(b[3]))
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    area_a = max(0.0, float(a[2]) - float(a[0])) * max(0.0, float(a[3]) - float(a[1]))
    area_b = max(0.0, float(b[2]) - float(b[0])) * max(0.0, float(b[3]) - float(b[1]))
    return inter / max(1e-9, area_a + area_b - inter)


def bbox_center(box: list[float] | tuple[float, ...]) -> tuple[float, float]:
    return (float(box[0]) + float(box[2])) / 2.0, (float(box[1]) + float(box[3])) / 2.0


def center_hit(pred_box: list[float] | tuple[float, ...], gt_box: list[float] | tuple[float, ...]) -> bool:
    cx, cy = bbox_center(pred_box)
    return float(gt_box[0]) <= cx <= float(gt_box[2]) and float(gt_box[1]) <= cy <= float(gt_box[3])

