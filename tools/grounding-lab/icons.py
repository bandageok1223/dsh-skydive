"""Vector icon masks shared by the synthetic GUI generator and icon backend.

The icons are drawn from geometry only (no external icon font or model files).
Coverage is returned as an antialiased 8-bit alpha mask in a square viewbox.
"""

from __future__ import annotations

import math
from functools import lru_cache

import numpy as np
from PIL import Image, ImageDraw

TARGET_ICONS = ("heart_filled", "smile", "gear", "magnifier")
DISTRACTOR_ICONS = ("heart_outline", "neutral_face", "sun", "magnifier_plus")
ALL_ICONS = (
    "heart_filled",
    "heart_outline",
    "smile",
    "neutral_face",
    "gear",
    "sun",
    "magnifier",
    "magnifier_plus",
)


def _dot(draw: ImageDraw.ImageDraw, x: float, y: float, radius: float, fill: int) -> None:
    draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=fill)


def _round_line(
    draw: ImageDraw.ImageDraw,
    p0: tuple[float, float],
    p1: tuple[float, float],
    width: int,
    fill: int = 255,
) -> None:
    draw.line((p0[0], p0[1], p1[0], p1[1]), fill=fill, width=width)
    r = width / 2.0
    _dot(draw, p0[0], p0[1], r, fill)
    _dot(draw, p1[0], p1[1], r, fill)


def _heart_points(d: float) -> list[tuple[float, float]]:
    t = np.linspace(0.0, 2.0 * math.pi, 160, endpoint=False)
    x = 16.0 * np.sin(t) ** 3
    y = -(13.0 * np.cos(t) - 5.0 * np.cos(2 * t) - 2.0 * np.cos(3 * t) - np.cos(4 * t))
    rx = float(x.max() - x.min())
    ry = float(y.max() - y.min())
    scale = 0.88 * d / max(rx, ry)
    cx = d / 2.0
    cy = d / 2.0
    x = (x - (x.max() + x.min()) / 2.0) * scale + cx
    y = (y - (y.max() + y.min()) / 2.0) * scale + cy
    return [(float(a), float(b)) for a, b in zip(x, y)]


def _draw_icon(name: str, draw: ImageDraw.ImageDraw, d: float) -> None:
    stroke = max(1, int(round(d * 0.09)))
    if name in {"heart_filled", "heart_outline"}:
        pts = _heart_points(d)
        if name == "heart_filled":
            draw.polygon(pts, fill=255)
        else:
            draw.line(pts + [pts[0]], fill=255, width=stroke, joint="curve")
            # Closing the thick contour with small disks avoids a seam at the cusp.
            for px, py in (pts[0], pts[len(pts) // 4], pts[len(pts) // 2]):
                _dot(draw, px, py, stroke / 2.0, 255)
        return

    if name in {"smile", "neutral_face"}:
        draw.ellipse((0.06 * d, 0.06 * d, 0.94 * d, 0.94 * d), outline=255, width=stroke)
        eye_r = 0.052 * d
        _dot(draw, 0.345 * d, 0.395 * d, eye_r, 255)
        _dot(draw, 0.655 * d, 0.395 * d, eye_r, 255)
        if name == "smile":
            draw.arc(
                (0.275 * d, 0.30 * d, 0.725 * d, 0.745 * d),
                start=22,
                end=158,
                fill=255,
                width=stroke,
            )
        else:
            _round_line(draw, (0.34 * d, 0.665 * d), (0.66 * d, 0.665 * d), stroke)
        return

    if name == "gear":
        cx = cy = 0.5 * d
        teeth = 8
        period = 2.0 * math.pi / teeth
        r_inner = 0.345 * d
        r_outer = 0.475 * d
        pts: list[tuple[float, float]] = []
        for k in range(teeth):
            c = k * period
            profile = (
                (c - 0.50 * period, r_inner),
                (c - 0.27 * period, r_inner),
                (c - 0.19 * period, r_outer),
                (c + 0.19 * period, r_outer),
                (c + 0.27 * period, r_inner),
            )
            for ang, r in profile:
                pts.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
        draw.polygon(pts, fill=255)
        hole = 0.145 * d
        draw.ellipse((cx - hole, cy - hole, cx + hole, cy + hole), fill=0)
        return

    if name == "sun":
        cx = cy = 0.5 * d
        r = 0.215 * d
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=255, width=stroke)
        for k in range(8):
            ang = k * math.pi / 4.0
            p0 = (cx + 0.335 * d * math.cos(ang), cy + 0.335 * d * math.sin(ang))
            p1 = (cx + 0.465 * d * math.cos(ang), cy + 0.465 * d * math.sin(ang))
            _round_line(draw, p0, p1, stroke)
        return

    if name in {"magnifier", "magnifier_plus"}:
        cx = cy = 0.405 * d
        r = 0.275 * d
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=255, width=stroke)
        handle_w = max(1, int(round(d * 0.105)))
        _round_line(draw, (0.62 * d, 0.62 * d), (0.875 * d, 0.875 * d), handle_w)
        if name == "magnifier_plus":
            plus_w = max(1, int(round(d * 0.068)))
            _round_line(draw, (0.295 * d, cy), (0.515 * d, cy), plus_w)
            _round_line(draw, (cx, 0.295 * d), (cx, 0.515 * d), plus_w)
        return

    raise ValueError(f"unknown icon: {name!r}")


@lru_cache(maxsize=512)
def render_icon_mask(name: str, size: int, ss: int = 4) -> Image.Image:
    """Return an ``L`` alpha mask of ``size`` x ``size`` pixels."""

    if name not in ALL_ICONS:
        raise ValueError(f"unknown icon: {name!r}")
    size = int(size)
    if size <= 0:
        raise ValueError("icon size must be positive")
    ss = max(1, int(ss))
    d = size * ss
    tile = Image.new("L", (d, d), 0)
    _draw_icon(name, ImageDraw.Draw(tile), float(d))
    if ss > 1:
        tile = tile.resize((size, size), Image.Resampling.LANCZOS)
    return tile

