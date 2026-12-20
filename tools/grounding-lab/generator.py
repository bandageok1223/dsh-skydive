"""Deterministic synthetic GUI screenshot generator for the grounding lab.

Everything is rendered from geometry, fonts, and seeded transforms. Every UI
dimension (fonts, rectangles, spacing, vector icons) is multiplied by the same
scale factor before supersampled rasterization and downsampling.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

from icons import ALL_ICONS, DISTRACTOR_ICONS, TARGET_ICONS, render_icon_mask

SCHEMA_VERSION = 1
SS = 2
CANVAS_LOGICAL = (1000, 660)
WINDOW_LOGICAL = (800, 500)
THEMES = ("light", "dark")
SCALES = (1.0, 1.25, 1.5, 2.0)
LANGUAGES = ("zh", "en")
QUALITIES = ("clean", "low_contrast", "noisy_blur", "occluded")
POSITIONS = (
    ("top_left", 24, 20),
    ("top_right", 176, 20),
    ("bottom_left", 24, 140),
    ("bottom_right", 176, 140),
    ("center", 100, 80),
    ("left_mid", 24, 80),
    ("right_mid", 176, 80),
    ("top_center", 100, 20),
)

FONT_DIR = Path(r"C:\Windows\Fonts")
FONT_FILES = {
    ("zh", False): FONT_DIR / "msyh.ttc",
    ("zh", True): FONT_DIR / "msyhbd.ttc",
    ("en", False): FONT_DIR / "segoeui.ttf",
    ("en", True): FONT_DIR / "segoeuib.ttf",
}

WALLPAPERS = {
    "light": (
        ((84, 113, 172), (209, 164, 179)),
        ((48, 123, 150), (233, 185, 144)),
        ((116, 110, 181), (163, 199, 222)),
    ),
    "dark": (
        ((16, 23, 52), (65, 31, 81)),
        ((8, 42, 55), (21, 66, 82)),
        ((28, 26, 62), (79, 42, 69)),
    ),
}

ACCENTS = {
    "light": (
        ("#3F5FE2", "#E7ECFF", "#2944BD", "#C6D1FF"),
        ("#0F766E", "#DBF3EF", "#0B625B", "#B2E3DA"),
        ("#7148D9", "#EDE5FF", "#5A32BB", "#D4C3FF"),
    ),
    "dark": (
        ("#4D6BE0", "#24325E", "#C2D0FF", "#3F559B"),
        ("#127E75", "#173F3D", "#9DE9DE", "#28645D"),
        ("#6F52D4", "#31265C", "#D9C8FF", "#554292"),
    ),
}

TEXT_LABELS: dict[str, dict[str, str]] = {
    "zh": {
        "window_title": "FlowBoard · 任务看板",
        "brand": "FlowBoard",
        "section_side": "工作区",
        "nav_overview": "工作台",
        "nav_tasks": "我的任务",
        "nav_projects": "项目归档",
        "nav_preferences": "偏好设置",
        "pulse_label": "本周进度",
        "pulse_value": "12 / 16 已完成",
        "pulse_caption": "保持节奏，继续推进",
        "new_project": "新建项目",
        "new_task": "新建任务",
        "board_title": "任务看板",
        "board_subtitle": "专注今天的重点，稳步推进每个里程碑",
        "toolbar_label": "视图与收藏",
        "save_changes": "保存更改",
        "save_draft": "保存草稿",
        "autosaved": "已自动保存",
        "card1_tag": "本周重点",
        "task_review": "完成设计评审",
        "card1_sub": "3 项子任务 · 进行中",
        "card2_tag": "待处理",
        "task_audit": "完成设计走查",
        "card2_sub": "明天 10:30 · 2 位成员",
        "recent": "最近活动",
        "view_all": "查看全部",
        "activity1": "Mia 更新了原型文件",
        "activity1_sub": "10 分钟前 · 设计",
        "activity1_tag": "设计",
        "activity2": "Kai 评论了发布计划",
        "activity2_sub": "32 分钟前 · 评审",
        "activity2_tag": "评审",
        "activity3": "Lin 完成了可用性测试",
        "activity3_sub": "1 小时前 · 研究",
        "view_detail": "查看详情",
        "desk_folder_left": "归档",
        "desk_doc_left": "草稿",
        "desk_folder_right": "项目",
        "desk_doc_right": "便签",
    },
    "en": {
        "window_title": "FlowBoard · Task board",
        "brand": "FlowBoard",
        "section_side": "WORKSPACE",
        "nav_overview": "Overview",
        "nav_tasks": "My tasks",
        "nav_projects": "Archived projects",
        "nav_preferences": "Preferences",
        "pulse_label": "WEEKLY PULSE",
        "pulse_value": "12 / 16 done",
        "pulse_caption": "Keep a steady pace",
        "new_project": "New project",
        "new_task": "New task",
        "board_title": "Task board",
        "board_subtitle": "Focus on today's priorities, one milestone at a time",
        "toolbar_label": "Views & favorites",
        "save_changes": "Save changes",
        "save_draft": "Save draft",
        "autosaved": "Autosaved",
        "card1_tag": "This week",
        "task_review": "Finish design review",
        "card1_sub": "3 subtasks · in progress",
        "card2_tag": "To do",
        "task_audit": "Finish design audit",
        "card2_sub": "Tomorrow 10:30 · 2 members",
        "recent": "Recent activity",
        "view_all": "View all",
        "activity1": "Mia updated the prototype",
        "activity1_sub": "10 min ago · Design",
        "activity1_tag": "Design",
        "activity2": "Kai commented on launch plan",
        "activity2_sub": "32 min ago · Review",
        "activity2_tag": "Review",
        "activity3": "Lin completed usability testing",
        "activity3_sub": "1 hr ago · Research",
        "view_detail": "View details",
        "desk_folder_left": "Archive",
        "desk_doc_left": "Drafts",
        "desk_folder_right": "Projects",
        "desk_doc_right": "Notes",
    },
}


@dataclass(frozen=True)
class Palette:
    window: str
    titlebar: str
    sidebar: str
    surface: str
    surface2: str
    border: str
    divider: str
    text: str
    muted: str
    subtle: str
    icon: str
    button_fill: str
    button_border: str
    active_fill: str
    active_border: str
    accent: str
    accent_soft: str
    accent_on_soft: str
    accent_border: str
    success: str
    success_soft: str
    success_text: str
    warning_soft: str
    warning_text: str
    warning_fill: str
    overlay_fill: str
    overlay_border: str
    avatar_fills: tuple[str, ...]
    avatar_text: str
    desktop_text: str
    desktop_shadow: str
    shadow_alpha: int


def make_palette(theme: str, accent_index: int) -> Palette:
    accent, soft, on_soft, accent_border = ACCENTS[theme][accent_index % len(ACCENTS[theme])]
    if theme == "light":
        return Palette(
            window="#F6F7FB",
            titlebar="#EEF1F8",
            sidebar="#E9EDF6",
            surface="#FFFFFF",
            surface2="#F1F4FA",
            border="#D4DAE8",
            divider="#E3E8F1",
            text="#1B2435",
            muted="#5D697E",
            subtle="#7B879B",
            icon="#394861",
            button_fill="#FFFFFF",
            button_border="#CDD5E5",
            active_fill="#E8EEFF",
            active_border="#AEBFFF",
            accent=accent,
            accent_soft=soft,
            accent_on_soft=on_soft,
            accent_border=accent_border,
            success="#12805C",
            success_soft="#E1F4EC",
            success_text="#0B6649",
            warning_soft="#FFF0D8",
            warning_text="#8A5206",
            warning_fill="#D18A1F",
            overlay_fill="#D8E0F0",
            overlay_border="#AAB8D1",
            avatar_fills=("#DCE6FF", "#FFE1DC", "#D9F2E8"),
            avatar_text="#283C69",
            desktop_text="#F8FAFF",
            desktop_shadow="#172036",
            shadow_alpha=34,
        )
    return Palette(
        window="#151A25",
        titlebar="#111621",
        sidebar="#0E131C",
        surface="#1C2433",
        surface2="#232D3F",
        border="#344159",
        divider="#2B374B",
        text="#F0F4FB",
        muted="#A0AFC5",
        subtle="#7F8FA8",
        icon="#C8D5EB",
        button_fill="#1E2839",
        button_border="#394A63",
        active_fill="#283A6C",
        active_border="#5471D4",
        accent=accent,
        accent_soft=soft,
        accent_on_soft=on_soft,
        accent_border=accent_border,
        success="#31B785",
        success_soft="#173A32",
        success_text="#8CE6C4",
        warning_soft="#3D2D16",
        warning_text="#FFD28B",
        warning_fill="#E8AB4B",
        overlay_fill="#36445F",
        overlay_border="#65799E",
        avatar_fills=("#2E3E6B", "#5B3B37", "#224B43"),
        avatar_text="#EAF1FF",
        desktop_text="#F2F6FF",
        desktop_shadow="#060A16",
        shadow_alpha=90,
    )


@lru_cache(maxsize=256)
def _load_font(path_str: str, size_px: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path_str, size=size_px)


def _require_fonts() -> None:
    missing = [str(p) for p in FONT_FILES.values() if not p.exists()]
    if missing:
        raise FileNotFoundError(f"required GUI fonts missing: {missing}")


def _font(language: str, bold: bool, size_px: int) -> ImageFont.FreeTypeFont:
    path = FONT_FILES[(language, bold)]
    return _load_font(str(path), int(size_px))


def _seed_for(seed: int, index: int) -> int:
    seq = np.random.SeedSequence([int(seed), int(index)])
    return int(seq.generate_state(1, dtype=np.uint32)[0])


def _rounded_box(
    draw: ImageDraw.ImageDraw,
    hs: float,
    ox: int,
    oy: int,
    x: float,
    y: float,
    w: float,
    h: float,
    *,
    radius: float,
    fill: str | tuple[int, ...] | None = None,
    outline: str | tuple[int, ...] | None = None,
    width: float = 1.0,
    corners: tuple[bool, bool, bool, bool] | None = None,
) -> tuple[int, int, int, int]:
    box = (
        int(round(ox + x * hs)),
        int(round(oy + y * hs)),
        int(round(ox + (x + w) * hs)),
        int(round(oy + (y + h) * hs)),
    )
    kwargs: dict[str, Any] = {
        "radius": int(round(radius * hs)),
        "fill": fill,
    }
    if outline is not None:
        kwargs["outline"] = outline
        kwargs["width"] = max(1, int(round(width * hs)))
    if corners is not None:
        kwargs["corners"] = corners
    draw.rounded_rectangle(box, **kwargs)
    return box


def _line(
    draw: ImageDraw.ImageDraw,
    hs: float,
    ox: int,
    oy: int,
    pts: tuple[tuple[float, float], ...],
    color: str,
    width: float = 1.0,
) -> None:
    hp = [(int(round(ox + x * hs)), int(round(oy + y * hs))) for x, y in pts]
    draw.line(hp, fill=color, width=max(1, int(round(width * hs))), joint="curve")


def _circle(
    draw: ImageDraw.ImageDraw,
    hs: float,
    ox: int,
    oy: int,
    cx: float,
    cy: float,
    radius: float,
    *,
    fill: str | tuple[int, ...] | None = None,
    outline: str | None = None,
    width: float = 1.0,
) -> None:
    box = (
        int(round(ox + (cx - radius) * hs)),
        int(round(oy + (cy - radius) * hs)),
        int(round(ox + (cx + radius) * hs)),
        int(round(oy + (cy + radius) * hs)),
    )
    draw.ellipse(
        box,
        fill=fill,
        outline=outline,
        width=max(1, int(round(width * hs))) if outline else 1,
    )


def _put_text(
    draw: ImageDraw.ImageDraw,
    hs: float,
    ox: int,
    oy: int,
    x: float,
    y: float,
    text: str,
    size: float,
    *,
    language: str,
    bold: bool = False,
    color: str = "#000000",
    align: str = "center",
) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
    """Draw text; return (typographic line box, tight ink box) in high-res px."""

    size_px = max(1, int(round(size * hs)))
    font = _font(language, bold, size_px)
    layout = font.getbbox(text)
    left, top, right, bottom = (int(v) for v in layout)
    if align == "center":
        pos_x = int(round(ox + x * hs - (left + right) / 2.0))
    elif align == "left":
        pos_x = int(round(ox + x * hs - left))
    elif align == "right":
        pos_x = int(round(ox + x * hs - right))
    else:
        raise ValueError(f"unknown alignment: {align}")
    pos_y = int(round(oy + y * hs - (top + bottom) / 2.0))
    draw.text((pos_x, pos_y), text, font=font, fill=color)

    pad = 3
    lw = max(1, right - left)
    lh = max(1, bottom - top)
    mask = Image.new("L", (lw + 2 * pad, lh + 2 * pad), 0)
    ImageDraw.Draw(mask).text((pad - left, pad - top), text, font=font, fill=255)
    ib = mask.getbbox()
    if ib is None:
        raise RuntimeError(f"empty glyph rasterization for {text!r}")
    ink_x0 = pos_x + ib[0] - pad + left
    ink_y0 = pos_y + ib[1] - pad + top
    ink_x1 = pos_x + ib[2] - pad + left
    ink_y1 = pos_y + ib[3] - pad + top
    layout_box = (pos_x + left, pos_y + top, pos_x + right, pos_y + bottom)
    return layout_box, (ink_x0, ink_y0, ink_x1, ink_y1)


def _text_width(text: str, size: float, *, language: str, bold: bool, hs: float) -> float:
    font = _font(language, bold, max(1, int(round(size * hs))))
    bb = font.getbbox(text)
    return (bb[2] - bb[0]) / hs


def _draw_desktop_icon(
    draw: ImageDraw.ImageDraw,
    hs: float,
    *,
    kind: str,
    x: float,
    y: float,
    caption: str,
    language: str,
    palette: Palette,
) -> None:
    # Folder / document glyphs are deliberately unlike the four target icons.
    if kind == "folder":
        _rounded_box(draw, hs, 0, 0, x - 14, y + 2, 32, 9, radius=3, fill="#E8B865")
        _rounded_box(draw, hs, 0, 0, x - 18, y + 7, 38, 26, radius=5, fill="#F2CA79")
        _rounded_box(draw, hs, 0, 0, x - 18, y + 13, 38, 4, radius=1, fill="#FFE2A5")
    else:
        _rounded_box(draw, hs, 0, 0, x - 15, y, 32, 38, radius=4, fill="#DFE9FA")
        draw.polygon(
            [
                (x + 7, y + 1),
                (x + 17, y + 11),
                (x + 7, y + 11),
            ],
            fill="#A8C2E8",
        )
        for line_y, start, end in ((y + 17, x - 9, x + 10), (y + 23, x - 9, x + 7), (y + 29, x - 9, x + 4)):
            _line(draw, hs, 0, 0, ((start, line_y), (end, line_y)), "#6F8EBF", 2.0)

    # Caption shadow + text for legibility against the wallpaper.
    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (1, 1)):
        _put_text(
            draw, hs, 0, 0, x + dx, y + 55 + dy, caption, 10.5,
            language=language, bold=False, color=palette.desktop_shadow,
        )
    _put_text(
        draw, hs, 0, 0, x, y + 55, caption, 10.5,
        language=language, bold=False, color=palette.desktop_text,
    )


def _make_wallpaper(
    final_w: int,
    final_h: int,
    hi_w: int,
    hi_h: int,
    *,
    theme: str,
    rng: np.random.Generator,
    language: str,
    palette: Palette,
    hs: float,
) -> tuple[Image.Image, int]:
    variant = int(rng.integers(0, len(WALLPAPERS[theme])))
    top, bottom = WALLPAPERS[theme][variant]
    yy = np.linspace(0.0, 1.0, final_h, dtype=np.float32)[:, None, None]
    xx = np.linspace(0.0, 1.0, final_w, dtype=np.float32)[None, :, None]
    c0 = np.array(top, dtype=np.float32)[None, None, :]
    c1 = np.array(bottom, dtype=np.float32)[None, None, :]
    grad = c0 * (1.0 - yy) + c1 * yy
    grad = grad + (0.5 - xx) * np.array([9.0, 5.0, -5.0], dtype=np.float32) * np.where(
        theme == "light", 1.0, -0.6
    )
    # Soft radial glow adds tonal variation behind the window.
    sx = float(rng.uniform(0.16, 0.84))
    sy = float(rng.uniform(0.12, 0.44))
    xg = np.linspace(0.0, 1.0, final_w, dtype=np.float32)[None, :]
    yg = np.linspace(0.0, 1.0, final_h, dtype=np.float32)[:, None]
    glow = np.exp(-(((xg - sx) / 0.28) ** 2 + ((yg - sy) / 0.30) ** 2))[..., None]
    grad = grad + glow * np.array([42.0, 35.0, 24.0] if theme == "light" else [23.0, 26.0, 36.0], dtype=np.float32)
    base = Image.fromarray(np.clip(grad, 0, 255).astype(np.uint8), "RGB").resize(
        (hi_w, hi_h), Image.Resampling.BICUBIC
    )

    overlay = Image.new("RGBA", (hi_w, hi_h), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    # Abstract wallpaper: sun disc, layered hills and a quiet dot grid.
    sun_r = (60.0 + 26.0 * float(rng.random())) * hs
    sun_cx = float(rng.uniform(0.14, 0.86)) * final_w * SS
    sun_cy = float(rng.uniform(0.10, 0.34)) * final_h * SS
    sun_color = (255, 234, 191, 58 if theme == "light" else 44)
    od.ellipse((sun_cx - sun_r, sun_cy - sun_r, sun_cx + sun_r, sun_cy + sun_r), fill=sun_color)

    hill_base = (33, 51, 82) if theme == "light" else (8, 15, 36)
    for k, (fx, fy, fw, fh, alpha) in enumerate(
        (
            (-0.06, 0.74, 0.72, 0.48, 70),
            (0.40, 0.79, 0.74, 0.42, 62),
            (0.18, 0.89, 0.76, 0.30, 48),
        )
    ):
        cx = (fx + fw * 0.5 + float(rng.uniform(-0.04, 0.04))) * hi_w
        cy = (fy + fh * 0.5) * hi_h
        rx = fw * 0.5 * hi_w
        ry = fh * 0.5 * hi_h
        od.ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=(*hill_base, alpha))
        _ = k
    dot_alpha = 26 if theme == "light" else 22
    dot_color = (255, 255, 255, dot_alpha)
    for gy in range(4, 10):
        for gx in range(1, 19):
            cx = gx / 20.0 * hi_w + (25.0 if gy % 2 else 0.0) * hs
            cy = gy / 11.0 * hi_h
            r = max(1.0, hs * 1.15)
            od.ellipse((cx - r, cy - r, cx + r, cy + r), fill=dot_color)
    base = Image.alpha_composite(base.convert("RGBA"), overlay).convert("RGB")
    d = ImageDraw.Draw(base)
    labels = TEXT_LABELS[language]
    desktop_icons = (
        ("folder", 26.0, 34.0, labels["desk_folder_left"]),
        ("doc", 26.0, 104.0, labels["desk_doc_left"]),
        ("folder", 974.0, 34.0, labels["desk_folder_right"]),
        ("doc", 974.0, 104.0, labels["desk_doc_right"]),
    )
    for kind, dx, dy, cap in desktop_icons:
        _draw_desktop_icon(
            d, hs, kind=kind, x=dx, y=dy, caption=cap, language=language, palette=palette
        )
    return base, variant


def _draw_window(
    canvas: Image.Image,
    *,
    hs: float,
    wx_h: int,
    wy_h: int,
    theme: str,
    language: str,
    palette: Palette,
    rng: np.random.Generator,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Draw the window; return text targets, icon targets, icon distractors."""

    labels = TEXT_LABELS[language]
    ox, oy = wx_h, wy_h
    draw = ImageDraw.Draw(canvas)

    # Window body and chrome.
    _rounded_box(
        draw, hs, ox, oy, 0, 0, 800, 500, radius=16,
        fill=palette.window, outline=palette.border, width=1.0,
    )
    _rounded_box(
        draw, hs, ox, oy, 0.5, 0.5, 799, 34, radius=15,
        fill=palette.titlebar, corners=(True, True, False, False),
    )
    _circle(draw, hs, ox, oy, 17, 17.5, 4.6, fill="#EF6A67")
    _circle(draw, hs, ox, oy, 33, 17.5, 4.6, fill="#F2BD50")
    _circle(draw, hs, ox, oy, 49, 17.5, 4.6, fill="#57BE79")
    _put_text(
        draw, hs, ox, oy, 400, 17.5, labels["window_title"], 10.5,
        language=language, bold=True, color=palette.muted,
    )

    _rounded_box(
        draw, hs, ox, oy, 0.5, 34, 167, 465.5, radius=15,
        fill=palette.sidebar, corners=(False, False, True, False),
    )
    _line(draw, hs, ox, oy, ((167.5, 34), (167.5, 500)), palette.divider, 1.0)

    # Brand and sidebar.
    _rounded_box(draw, hs, ox, oy, 16, 49, 28, 28, radius=8, fill=palette.accent)
    _line(draw, hs, ox, oy, ((22, 64), (27.5, 69), (37.5, 57.5)), "#FFFFFF", 2.8)
    _put_text(
        draw, hs, ox, oy, 52, 63, labels["brand"], 16,
        language=language, bold=True, color=palette.text, align="left",
    )
    _put_text(
        draw, hs, ox, oy, 18, 103, labels["section_side"], 9.5,
        language=language, bold=True, color=palette.subtle, align="left",
    )

    nav_keys = ("nav_overview", "nav_tasks", "nav_projects", "nav_preferences")
    for i, key in enumerate(nav_keys):
        cy = 130 + i * 33
        selected = i == 0
        if selected:
            _rounded_box(
                draw, hs, ox, oy, 12, cy - 14, 143, 28, radius=8,
                fill=palette.accent_soft, outline=palette.accent_border, width=0.8,
            )
        icon_color = palette.accent_on_soft if selected else palette.muted
        # Fixed small vertical offset per glyph; _draw_sidebar_icon draws at y=0.
        _draw_sidebar_safe(draw, hs, ox, oy, i, icon_color, cy - 3.5)
        _put_text(
            draw, hs, ox, oy, 49, cy, labels[key], 11.5,
            language=language, bold=selected, color=palette.accent_on_soft if selected else palette.text,
            align="left",
        )

    # Weekly pulse card.
    _rounded_box(
        draw, hs, ox, oy, 14, 282, 140, 142, radius=11,
        fill=palette.surface2, outline=palette.border, width=0.8,
    )
    _put_text(
        draw, hs, ox, oy, 25, 299, labels["pulse_label"], 9.5,
        language=language, bold=True, color=palette.muted, align="left",
    )
    _put_text(
        draw, hs, ox, oy, 25, 324, labels["pulse_value"], 13.5,
        language=language, bold=True, color=palette.text, align="left",
    )
    _rounded_box(draw, hs, ox, oy, 25, 346, 116, 6, radius=3, fill=palette.divider)
    _rounded_box(draw, hs, ox, oy, 25, 346, 82, 6, radius=3, fill=palette.accent)
    _put_text(
        draw, hs, ox, oy, 25, 371, labels["pulse_caption"], 10,
        language=language, bold=False, color=palette.muted, align="left",
    )
    # Three tiny decorative activity bars, not benchmark targets.
    for k in range(3):
        bar_h = (8, 14, 20)[k] * (0.8 + 0.4 * float(rng.random()))
        _rounded_box(
            draw, hs, ox, oy, 113 + k * 6, 405 - bar_h, 4, bar_h, radius=1.5,
            fill=palette.accent if k != 2 else palette.success,
        )
        _ = bar_h
    _put_text(
        draw, hs, ox, oy, 25, 392, "72%", 9.5,
        language=language, bold=True, color=palette.accent_on_soft, align="left",
    )

    # Sidebar bottom action (text target, distractor of New task).
    proj_container = (
        int(round(ox + 14 * hs)), int(round(oy + 442 * hs)),
        int(round(ox + 152 * hs)), int(round(oy + 475 * hs)),
    )
    _rounded_box(
        draw, hs, ox, oy, 14, 442, 138, 33, radius=9,
        fill=palette.accent_soft, outline=palette.accent_border, width=0.9,
    )
    proj_layout, proj_ink = _put_text(
        draw, hs, ox, oy, 83, 458.5, labels["new_project"], 12.5,
        language=language, bold=True, color=palette.accent_on_soft,
    )

    # Main header.
    _put_text(
        draw, hs, ox, oy, 184, 58, labels["board_title"], 22,
        language=language, bold=True, color=palette.text, align="left",
    )
    _put_text(
        draw, hs, ox, oy, 184, 81, labels["board_subtitle"], 10.5,
        language=language, bold=False, color=palette.muted, align="left",
    )
    task_container = (
        int(round(ox + 666 * hs)), int(round(oy + 51 * hs)),
        int(round(ox + 784 * hs)), int(round(oy + 86 * hs)),
    )
    _rounded_box(
        draw, hs, ox, oy, 666, 51, 118, 35, radius=10,
        fill=palette.accent,
    )
    task_layout, task_ink = _put_text(
        draw, hs, ox, oy, 725, 68.5, labels["new_task"], 13,
        language=language, bold=True, color="#FFFFFF",
    )

    # Toolbar and vector icon strip.
    _rounded_box(
        draw, hs, ox, oy, 184, 96, 600, 40, radius=11,
        fill=palette.surface2, outline=palette.border, width=0.8,
    )
    _put_text(
        draw, hs, ox, oy, 198, 116, labels["toolbar_label"], 11,
        language=language, bold=True, color=palette.muted, align="left",
    )
    icon_buttons: list[tuple[str, tuple[int, int, int, int]]] = []
    icon_size_hs = max(4, int(round(20 * hs)))
    for i, icon_name in enumerate(ALL_ICONS):
        bx = 480 + i * 36
        by = 100
        active = i == 0
        _rounded_box(
            draw, hs, ox, oy, bx, by, 32, 32, radius=9,
            fill=palette.active_fill if active else palette.button_fill,
            outline=palette.active_border if active else palette.button_border,
            width=1.0,
        )
        cx = bx + 16.0
        cy = by + 16.0
        left_h = int(round(ox + cx * hs - icon_size_hs / 2.0))
        top_h = int(round(oy + cy * hs - icon_size_hs / 2.0))
        mask = render_icon_mask(icon_name, icon_size_hs, ss=2)
        canvas.paste(palette.icon, (left_h, top_h), mask)
        icon_buttons.append(
            (icon_name, (left_h, top_h, left_h + icon_size_hs, top_h + icon_size_hs))
        )

    # Primary / secondary action buttons.
    save_container = (
        int(round(ox + 184 * hs)), int(round(oy + 148 * hs)),
        int(round(ox + 324 * hs)), int(round(oy + 184 * hs)),
    )
    _rounded_box(draw, hs, ox, oy, 184, 148, 140, 36, radius=10, fill=palette.accent)
    save_layout, save_ink = _put_text(
        draw, hs, ox, oy, 254, 166, labels["save_changes"], 14,
        language=language, bold=True, color="#FFFFFF",
    )
    draft_container = (
        int(round(ox + 352 * hs)), int(round(oy + 148 * hs)),
        int(round(ox + 472 * hs)), int(round(oy + 184 * hs)),
    )
    _rounded_box(
        draw, hs, ox, oy, 352, 148, 120, 36, radius=10,
        fill=palette.surface, outline=palette.button_border, width=1.1,
    )
    draft_layout, draft_ink = _put_text(
        draw, hs, ox, oy, 412, 166, labels["save_draft"], 14,
        language=language, bold=True, color=palette.text,
    )
    # Non-target status readout on the far right.
    _circle(draw, hs, ox, oy, 689, 166, 3.0, fill=palette.success)
    _put_text(
        draw, hs, ox, oy, 784, 166, labels["autosaved"], 10.5,
        language=language, bold=False, color=palette.muted, align="right",
    )

    # Two task cards.
    for cx0 in (184, 490):
        _rounded_box(
            draw, hs, ox, oy, cx0, 196, 294, 106, radius=12,
            fill=palette.surface, outline=palette.border, width=0.8,
        )
    for (tag_text, tag_bg, tag_fg, tag_x, title_text, subtitle_text, pct) in (
        (
            labels["card1_tag"], palette.accent_soft, palette.accent_on_soft,
            200, labels["task_review"], labels["card1_sub"], 0.68,
        ),
        (
            labels["card2_tag"], palette.warning_soft, palette.warning_text,
            506, labels["task_audit"], labels["card2_sub"], 0.34,
        ),
    ):
        tw = _text_width(tag_text, 9.8, language=language, bold=True, hs=hs)
        _rounded_box(draw, hs, ox, oy, tag_x, 205, tw + 16, 18, radius=9, fill=tag_bg)
        _put_text(
            draw, hs, ox, oy, tag_x + (tw + 16) / 2.0, 214, tag_text, 9.8,
            language=language, bold=True, color=tag_fg,
        )
        title_layout, title_ink = _put_text(
            draw, hs, ox, oy, tag_x + 1, 245, title_text, 17,
            language=language, bold=True, color=palette.text, align="left",
        )
        _put_text(
            draw, hs, ox, oy, tag_x + 1, 270, subtitle_text, 10.5,
            language=language, bold=False, color=palette.muted, align="left",
        )
        _rounded_box(draw, hs, ox, oy, tag_x, 285, 258, 5, radius=2.5, fill=palette.divider)
        _rounded_box(
            draw, hs, ox, oy, tag_x, 285, 258 * pct, 5, radius=2.5,
            fill=palette.success if pct < 0.5 else palette.accent,
        )
        if tag_x == 200:
            review_boxes = (title_layout, title_ink)
        else:
            audit_boxes = (title_layout, title_ink)

    # Recent activity panel.
    _rounded_box(
        draw, hs, ox, oy, 184, 310, 600, 170, radius=12,
        fill=palette.surface, outline=palette.border, width=0.8,
    )
    _put_text(
        draw, hs, ox, oy, 200, 329, labels["recent"], 13,
        language=language, bold=True, color=palette.text, align="left",
    )
    view_all_container = (
        int(round(ox + 700 * hs)), int(round(oy + 317 * hs)),
        int(round(ox + 768 * hs)), int(round(oy + 341 * hs)),
    )
    _rounded_box(
        draw, hs, ox, oy, 700, 317, 68, 24, radius=8,
        fill=palette.accent_soft, outline=palette.accent_border, width=0.7,
    )
    view_all_layout, view_all_ink = _put_text(
        draw, hs, ox, oy, 734, 329, labels["view_all"], 12,
        language=language, bold=True, color=palette.accent_on_soft,
    )
    _line(draw, hs, ox, oy, ((200, 345), (768, 345)), palette.divider, 1.0)

    rows = (
        ("M", 365, labels["activity1"], labels["activity1_sub"], labels["activity1_tag"]),
        ("K", 399, labels["activity2"], labels["activity2_sub"], labels["activity2_tag"]),
        ("L", 449, labels["activity3"], labels["activity3_sub"], None),
    )
    for i, (initial, cy, main, sub, tag) in enumerate(rows):
        _circle(draw, hs, ox, oy, 216, cy, 12, fill=palette.avatar_fills[i])
        _put_text(
            draw, hs, ox, oy, 216, cy, initial, 10,
            language=language, bold=True, color=palette.avatar_text,
        )
        _put_text(
            draw, hs, ox, oy, 238, cy - 5, main, 12,
            language=language, bold=False, color=palette.text, align="left",
        )
        _put_text(
            draw, hs, ox, oy, 238, cy + 11, sub, 10,
            language=language, bold=False, color=palette.muted, align="left",
        )
        if tag is not None:
            tw = _text_width(tag, 9.5, language=language, bold=False, hs=hs)
            pw = tw + 16
            _rounded_box(
                draw, hs, ox, oy, 768 - pw, cy - 9, pw, 18, radius=9,
                fill=palette.surface2, outline=palette.border, width=0.6,
            )
            _put_text(
                draw, hs, ox, oy, 768 - pw / 2.0, cy, tag, 9.5,
                language=language, bold=False, color=palette.muted,
            )

    view_detail_container = (
        int(round(ox + 672 * hs)), int(round(oy + 439 * hs)),
        int(round(ox + 768 * hs)), int(round(oy + 467 * hs)),
    )
    _rounded_box(
        draw, hs, ox, oy, 672, 439, 96, 28, radius=9,
        fill=palette.surface2, outline=palette.border, width=0.9,
    )
    view_detail_layout, view_detail_ink = _put_text(
        draw, hs, ox, oy, 720, 453, labels["view_detail"], 12.5,
        language=language, bold=True, color=palette.accent_on_soft,
    )

    # Redraw the outer outline over child corner fills.
    _rounded_box(
        draw, hs, ox, oy, 0.5, 0.5, 799, 499, radius=16,
        outline=palette.border, width=1.0,
    )

    def final_box(box_h: tuple[int, int, int, int] | tuple[float, ...]) -> list[float]:
        return [round(float(v) / SS, 3) for v in box_h]

    def text_target(
        key: str,
        query: str,
        boxes_h: tuple[tuple[int, int, int, int], tuple[int, int, int, int]],
        container_h: tuple[int, int, int, int],
    ) -> dict[str, Any]:
        layout_h, ink_h = boxes_h
        return {
            "id": f"text:{key}",
            "key": key,
            "kind": "text",
            "query": query,
            "language": language,
            # Primary text GT is the typographic line box; tight visible-ink
            # bounds are retained as a secondary diagnostic.
            "bbox_xyxy": final_box(layout_h),
            "bbox_ink_xyxy": final_box(ink_h),
            "container_bbox_xyxy": final_box(container_h),
        }

    text_targets_raw = [
        text_target("save_changes", labels["save_changes"], (save_layout, save_ink), save_container),
        text_target("save_draft", labels["save_draft"], (draft_layout, draft_ink), draft_container),
        text_target("new_task", labels["new_task"], (task_layout, task_ink), task_container),
        text_target("new_project", labels["new_project"], (proj_layout, proj_ink), proj_container),
        text_target("task_review", labels["task_review"], review_boxes, (ox, oy, ox, oy)),
        text_target("task_audit", labels["task_audit"], audit_boxes, (ox, oy, ox, oy)),
        text_target("view_all", labels["view_all"], (view_all_layout, view_all_ink), view_all_container),
        text_target("view_detail", labels["view_detail"], (view_detail_layout, view_detail_ink), view_detail_container),
    ]
    # Card title containers (in high-res pixels).
    for t in text_targets_raw:
        if t["key"] == "task_review":
            t["container_bbox_xyxy"] = final_box(
                (int(round(ox + 184 * hs)), int(round(oy + 196 * hs)),
                 int(round(ox + 478 * hs)), int(round(oy + 302 * hs)))
            )
        elif t["key"] == "task_audit":
            t["container_bbox_xyxy"] = final_box(
                (int(round(ox + 490 * hs)), int(round(oy + 196 * hs)),
                 int(round(ox + 784 * hs)), int(round(oy + 302 * hs)))
            )

    icon_targets_raw: list[dict[str, Any]] = []
    icon_distractors_raw: list[dict[str, Any]] = []
    for icon_name, box_h in icon_buttons:
        rec = {
            "id": f"icon:{icon_name}",
            "key": icon_name,
            "kind": "icon",
            "icon_class": icon_name,
            "bbox_xyxy": final_box(box_h),
        }
        if icon_name in TARGET_ICONS:
            rec["query"] = icon_name.split("_")[0]
            rec["language"] = language
            icon_targets_raw.append(rec)
        else:
            icon_distractors_raw.append(rec)
    return text_targets_raw, icon_targets_raw, icon_distractors_raw


def _draw_sidebar_safe(
    draw: ImageDraw.ImageDraw, hs: float, ox: int, oy: int, index: int, color: str, cy: float
) -> None:
    # _draw_sidebar_icon draws around y=0; shift its local origin to cy.
    _draw_sidebar_icon_at(draw, hs, ox, oy, index, color, cy)


def _draw_sidebar_icon_at(
    draw: ImageDraw.ImageDraw, hs: float, ox: int, oy: int, index: int, color: str, cy: float
) -> None:
    x = 27.0
    y = cy
    if index == 0:
        for dx in (0.0, 6.5):
            for dy in (0.0, 6.5):
                _rounded_box(draw, hs, ox, oy, x + dx - 2.0, y + dy - 1.5, 4.2, 4.2, radius=1.1, fill=color)
    elif index == 1:
        _rounded_box(draw, hs, ox, oy, x - 2.5, y - 5.0, 10.0, 10.0, radius=2.2, outline=color, width=1.4)
        _line(draw, hs, ox, oy, ((x + 0.0, y - 0.3), (x + 2.3, y + 2.0), (x + 6.0, y - 2.3)), color, 1.4)
    elif index == 2:
        _rounded_box(draw, hs, ox, oy, x - 3.0, y - 4.0, 11.0, 8.5, radius=2.0, outline=color, width=1.4)
        _line(draw, hs, ox, oy, ((x - 1.5, y - 1.0), (x + 6.5, y - 1.0)), color, 1.2)
    else:
        for j, knob in enumerate((1.5, 6.0, 3.5)):
            ly = y + j * 3.5 - 3.5
            _line(draw, hs, ox, oy, ((x - 3.0, ly), (x + 9.5, ly)), color, 1.3)
            _circle(draw, hs, ox, oy, x + knob, ly, 1.55, fill=color)


def _add_shadow(canvas: Image.Image, hs: float, wx_h: int, wy_h: int, palette: Palette) -> Image.Image:
    w, h = canvas.size
    shadow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    for level in range(10, 0, -1):
        grow = level * hs * 0.8
        dy = level * hs * 1.05 + 4.0 * hs
        alpha = int(max(2, palette.shadow_alpha * (11 - level) / 10))
        sd.rounded_rectangle(
            (
                int(round(wx_h - grow)),
                int(round(wy_h + dy - grow)),
                int(round(wx_h + 800 * hs + grow)),
                int(round(wy_h + 500 * hs + dy + grow)),
            ),
            radius=int(round((16 + level * 0.8) * hs)),
            fill=(5, 12, 28, alpha),
        )
    return Image.alpha_composite(canvas.convert("RGBA"), shadow).convert("RGB")


def _apply_occlusion_overlay(
    canvas: Image.Image,
    target: dict[str, Any],
    *,
    palette: Palette,
    hs: float,
    final_w: int,
    final_h: int,
    rng: np.random.Generator,
) -> tuple[list[float], float]:
    """Draw a small floating badge over an edge of ``target``; return bbox + covered fraction."""

    bx0, by0, bx1, by1 = target["bbox_xyxy"]
    bw = bx1 - bx0
    bh = by1 - by0
    frac = float(rng.uniform(0.24, 0.34))
    extend = max(7.0, 0.20 * bw)
    pad_y = max(2.0, 0.10 * bh)
    ovx0 = max(0.0, bx1 - frac * bw)
    ovx1 = min(float(final_w), bx1 + extend)
    ovy0 = max(0.0, by0 - pad_y)
    ovy1 = min(float(final_h), by1 + pad_y)
    ix0, iy0 = max(bx0, ovx0), max(by0, ovy0)
    ix1, iy1 = min(bx1, ovx1), min(by1, ovy1)
    covered = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0) / max(1e-9, bw * bh)
    hbox = (
        int(round(ovx0 * SS)), int(round(ovy0 * SS)),
        int(round(ovx1 * SS)), int(round(ovy1 * SS)),
    )
    d = ImageDraw.Draw(canvas)
    radius = max(3.0, min((ovy1 - ovy0) * 0.34, 8.0))
    d.rounded_rectangle(
        hbox, radius=int(round(radius * SS)), fill=palette.overlay_fill,
        outline=palette.overlay_border, width=max(1, int(round(hs * 0.8))),
    )
    # Small sync-dot motif so the occluder reads as a floating UI badge.
    dot_x = hbox[0] + (hbox[2] - hbox[0]) * 0.28
    dot_y = (hbox[1] + hbox[3]) / 2.0
    dot_r = max(2.0 * SS, min(hbox[3] - hbox[1], hbox[2] - hbox[0]) * 0.13)
    d.ellipse(
        (dot_x - dot_r, dot_y - dot_r, dot_x + dot_r, dot_y + dot_r),
        fill=palette.accent_on_soft,
    )
    return [round(float(v), 3) for v in (ovx0, ovy0, ovx1, ovy1)], round(float(covered), 4)


def _apply_quality(
    image: Image.Image, quality: str, *, scale: float, seed: int
) -> tuple[Image.Image, dict[str, Any]]:
    if quality == "clean":
        return image, {"kind": "clean"}
    if quality == "low_contrast":
        contrast = 0.42
        color = 0.78
        out = ImageEnhance.Color(image).enhance(color)
        out = ImageEnhance.Contrast(out).enhance(contrast)
        return out, {"kind": "low_contrast", "contrast_factor": contrast, "saturation_factor": color}
    if quality == "noisy_blur":
        radius = 0.55 * scale
        blurred = image.filter(ImageFilter.GaussianBlur(radius=radius))
        arr = np.asarray(blurred, dtype=np.float32)
        rng = np.random.default_rng(seed)
        sigma = 5.2
        noise = rng.normal(0.0, sigma, size=arr.shape).astype(np.float32)
        out = Image.fromarray(np.clip(arr + noise, 0, 255).astype(np.uint8), "RGB")
        return out, {"kind": "gaussian_blur_noise", "blur_radius_px": radius, "noise_sigma_8bit": sigma}
    if quality == "occluded":
        return image, {"kind": "partial_overlays"}
    raise ValueError(f"unknown quality: {quality!r}")


def render_scene(
    *,
    split: str,
    index: int,
    theme: str,
    scale: float,
    language: str,
    quality: str,
    position_name: str,
    pos_x: float,
    pos_y: float,
    seed: int,
) -> tuple[Image.Image, dict[str, Any]]:
    _require_fonts()
    rng = np.random.default_rng(_seed_for(seed, index))
    final_w = int(round(CANVAS_LOGICAL[0] * scale))
    final_h = int(round(CANVAS_LOGICAL[1] * scale))
    hi_w, hi_h = final_w * SS, final_h * SS
    hs = scale * SS
    accent_index = int(rng.integers(0, len(ACCENTS[theme])))
    palette = make_palette(theme, accent_index)
    wallpaper, wp_variant = _make_wallpaper(
        final_w, final_h, hi_w, hi_h, theme=theme, rng=rng,
        language=language, palette=palette, hs=hs,
    )
    wx_h = int(round(pos_x * hs))
    wy_h = int(round(pos_y * hs))
    canvas = _add_shadow(wallpaper, hs, wx_h, wy_h, palette)
    text_targets, icon_targets, icon_distractors = _draw_window(
        canvas, hs=hs, wx_h=wx_h, wy_h=wy_h, theme=theme,
        language=language, palette=palette, rng=rng,
    )

    for target in text_targets + icon_targets + icon_distractors:
        target["occluded"] = False
        target["occlusion_bbox_xyxy"] = None
        target["occlusion_covered_fraction"] = 0.0

    if quality == "occluded":
        # One text target and one icon target get a partially covering badge.
        text_choice = text_targets[int(rng.integers(0, len(text_targets)))]
        icon_choice = icon_targets[int(rng.integers(0, len(icon_targets)))]
        for target in (text_choice, icon_choice):
            ov_box, covered = _apply_occlusion_overlay(
                canvas, target, palette=palette, hs=hs,
                final_w=final_w, final_h=final_h, rng=rng,
            )
            target["occluded"] = True
            target["occlusion_bbox_xyxy"] = ov_box
            target["occlusion_covered_fraction"] = covered
            for collection in (icon_distractors,):
                for item in collection:
                    if item["id"] == target["id"]:
                        item["occluded"] = True
                        item["occlusion_bbox_xyxy"] = ov_box
                        item["occlusion_covered_fraction"] = covered

    final_img = canvas.resize((final_w, final_h), Image.Resampling.LANCZOS)
    final_img, distortion = _apply_quality(
        final_img, quality, scale=scale, seed=_seed_for(seed + 17, index)
    )

    # Attach similar distractors (pairs are both real, queryable targets for text).
    text_pairs = {
        "save_changes": "save_draft", "save_draft": "save_changes",
        "new_task": "new_project", "new_project": "new_task",
        "task_review": "task_audit", "task_audit": "task_review",
        "view_all": "view_detail", "view_detail": "view_all",
    }
    tex_by_key = {t["key"]: t for t in text_targets}
    for t in text_targets:
        mate = tex_by_key[text_pairs[t["key"]]]
        t["similar_distractors"] = [
            {"id": mate["id"], "label": mate["query"], "bbox_xyxy": mate["bbox_xyxy"]}
        ]
    distractor_by_name = {d["icon_class"]: d for d in icon_distractors}
    icon_pairs = {
        "heart_filled": "heart_outline",
        "smile": "neutral_face",
        "gear": "sun",
        "magnifier": "magnifier_plus",
    }
    for t in icon_targets:
        mate = distractor_by_name[icon_pairs[t["icon_class"]]]
        t["similar_distractors"] = [
            {"id": mate["id"], "label": mate["icon_class"], "bbox_xyxy": mate["bbox_xyxy"]}
        ]

    used_fonts = {
        "zh_regular": {"path": str(FONT_FILES[("zh", False)]), "name": _font("zh", False, 20).getname()},
        "zh_bold": {"path": str(FONT_FILES[("zh", True)]), "name": _font("zh", True, 20).getname()},
        "en_regular": {"path": str(FONT_FILES[("en", False)]), "name": _font("en", False, 20).getname()},
        "en_bold": {"path": str(FONT_FILES[("en", True)]), "name": _font("en", True, 20).getname()},
    }
    wb = [round(wx_h / SS, 3), round(wy_h / SS, 3), round((wx_h + 800 * hs) / SS, 3), round((wy_h + 500 * hs) / SS, 3)]
    scene = {
        "id": f"{split}_{theme}_{int(round(scale * 100)):03d}_{language}_{quality}_{index:02d}",
        "split": split,
        "file": "",
        "width": final_w,
        "height": final_h,
        "theme": theme,
        "scale": scale,
        "scale_percent": int(round(scale * 100)),
        "language": language,
        "quality": quality,
        "position": position_name,
        "window_bbox_xyxy": wb,
        "wallpaper_variant": wp_variant,
        "accent_variant": accent_index,
        "distortion": distortion,
        "targets": text_targets + icon_targets,
        "icon_distractors": icon_distractors,
    }
    _ = used_fonts
    return final_img, scene


def generate_dataset(
    out_dir: Path,
    *,
    seed: int = 20261218,
    split: str = "eval",
    limit: int | None = None,
) -> dict[str, Any]:
    out_dir = Path(out_dir)
    images_dir = out_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    # Remove stale PNGs from an earlier run so manifest and folder stay consistent.
    for old in images_dir.glob("*.png"):
        old.unlink()
    screenshots: list[dict[str, Any]] = []
    index = 0
    for theme in THEMES:
        for scale in SCALES:
            for language in LANGUAGES:
                for quality in QUALITIES:
                    if limit is not None and len(screenshots) >= limit:
                        break
                    pos_idx = (THEMES.index(theme) * 3 + SCALES.index(scale) * 5
                               + LANGUAGES.index(language) * 2 + QUALITIES.index(quality) + index // 8) % len(POSITIONS)
                    pos_name, pos_x, pos_y = POSITIONS[pos_idx]
                    img, scene = render_scene(
                        split=split, index=index, theme=theme, scale=scale,
                        language=language, quality=quality, position_name=pos_name,
                        pos_x=pos_x, pos_y=pos_y, seed=seed,
                    )
                    rel_file = f"images/{scene['id']}.png"
                    scene["file"] = rel_file
                    img.save(out_dir / rel_file, format="PNG", optimize=False)
                    screenshots.append(scene)
                    index += 1
                if limit is not None and len(screenshots) >= limit:
                    break
            if limit is not None and len(screenshots) >= limit:
                break
        if limit is not None and len(screenshots) >= limit:
            break

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "generator": "tools/grounding-lab/generator.py",
        "split": split,
        "seed": int(seed),
        "supersample": SS,
        "canvas_logical": list(CANVAS_LOGICAL),
        "window_logical": list(WINDOW_LOGICAL),
        "themes": list(THEMES),
        "scales": list(SCALES),
        "languages": list(LANGUAGES),
        "qualities": list(QUALITIES),
        "positions": [p[0] for p in POSITIONS],
        "fonts": {
            f"{lang}_{'bold' if bold else 'regular'}": {
                "path": str(path),
                "name": _font(lang, bold, 20).getname(),
            }
            for (lang, bold), path in FONT_FILES.items()
        },
        "text_query_pairs": [
            ["save_changes", "save_draft"], ["new_task", "new_project"],
            ["task_review", "task_audit"], ["view_all", "view_detail"],
        ],
        "icon_query_pairs": [
            ["heart_filled", "heart_outline"], ["smile", "neutral_face"],
            ["gear", "sun"], ["magnifier", "magnifier_plus"],
        ],
        "screenshot_count": len(screenshots),
        "target_count": sum(len(s["targets"]) for s in screenshots),
        "text_target_count": sum(
            1 for s in screenshots for t in s["targets"] if t["kind"] == "text"
        ),
        "icon_target_count": sum(
            1 for s in screenshots for t in s["targets"] if t["kind"] == "icon"
        ),
        "screenshots": screenshots,
    }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def _parse_args() -> argparse.Namespace:
    root = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=root / "out" / "dataset")
    parser.add_argument("--seed", type=int, default=20261218)
    parser.add_argument("--split", default="eval", choices=["eval", "dev"])
    parser.add_argument("--limit", type=int, default=None)
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    manifest = generate_dataset(args.out, seed=args.seed, split=args.split, limit=args.limit)
    print(json.dumps({
        "manifest": str((args.out / "manifest.json").resolve()),
        "screenshots": manifest["screenshot_count"],
        "targets": manifest["target_count"],
        "text_targets": manifest["text_target_count"],
        "icon_targets": manifest["icon_target_count"],
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
