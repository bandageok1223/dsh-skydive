"""Closed-set multi-scale normalized cross-correlation icon detector.

No pretrained model is used. Each canonical vector icon is rasterized to an
alpha template at several sizes. A single grayscale full-image pass computes
local zero-mean NCC (absolute value, so light-on-dark and dark-on-light both
score positively), keeps the best size per pixel/class, then performs local
peak extraction and IoU-based non-maximum suppression.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F

from icons import ALL_ICONS, render_icon_mask


@dataclass(frozen=True)
class IconDetectorConfig:
    sizes: tuple[int, ...] = (17, 19, 20, 22, 24, 25, 27, 30, 32, 34, 36, 38, 40, 43, 46, 49)
    threshold: float = 0.60
    nms_kernel: int = 13
    nms_iou: float = 0.35
    max_per_class: int = 12
    var_epsilon: float = 1e-6
    threads: int = 8
    preblur: bool = False

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["sizes"] = list(self.sizes)
        return d


def rgb_to_gray_array(rgb: np.ndarray) -> np.ndarray:
    """RGB uint8/float HxWx3 -> float32 luminance in [0, 1]."""

    arr = np.asarray(rgb, dtype=np.float32)
    if arr.ndim != 3 or arr.shape[2] < 3:
        raise ValueError("expected HxWx3 RGB image")
    if arr.max(initial=0.0) > 1.5:
        arr = arr / 255.0
    return arr[..., 0] * 0.299 + arr[..., 1] * 0.587 + arr[..., 2] * 0.114


class TemplateIconDetector:
    """Detect all known icon classes in one image pass."""

    def __init__(self, config: IconDetectorConfig | None = None) -> None:
        self.config = config or IconDetectorConfig()
        torch.set_num_threads(max(1, int(self.config.threads)))
        t0 = time.perf_counter()
        self._templates: dict[str, dict[int, torch.Tensor]] = {
            name: self._build_templates(name) for name in ALL_ICONS
        }
        self.init_ms = (time.perf_counter() - t0) * 1000.0
        self._smooth_kernel: torch.Tensor | None = None
        if self.config.preblur:
            k = torch.tensor([1.0, 2.0, 1.0], dtype=torch.float32)
            k = (k / k.sum())
            self._smooth_kernel = k

    def _build_templates(self, name: str) -> dict[int, torch.Tensor]:
        out: dict[int, torch.Tensor] = {}
        for k in self.config.sizes:
            mask = render_icon_mask(name, int(k), ss=4)
            # Normalize alpha coverage to [0,1]. Zero-mean + unit L2 gives NCC.
            arr = torch.from_numpy(np.asarray(mask, dtype=np.float32) / 255.0)
            arr = arr - arr.mean()
            norm = torch.linalg.vector_norm(arr).clamp_min(1e-8)
            out[int(k)] = (arr / norm).reshape(1, 1, int(k), int(k))
        return out

    @staticmethod
    def _box_sums(arr: torch.Tensor, k: int, h: int, w: int) -> torch.Tensor:
        """Exact-ish sliding-window sums via an integral image (float64).

        ``avg(x^2) - avg(x)^2`` loses all precision for low-variance patches in
        float32; integral images keep the variance stable enough for NCC.
        """

        integ = torch.zeros((arr.shape[0] + 1, arr.shape[1] + 1), dtype=torch.float64)
        integ[1:, 1:] = torch.cumsum(torch.cumsum(arr, dim=0), dim=1)
        return (
            integ[k : k + h, k : k + w]
            - integ[:h, k : k + w]
            - integ[k : k + h, :w]
            + integ[:h, :w]
        )

    @torch.inference_mode()
    def detect_array(self, rgb: np.ndarray) -> list[dict[str, Any]]:
        cfg = self.config
        gray = rgb_to_gray_array(rgb)
        h, w = gray.shape
        x = torch.from_numpy(gray)[None, None, :, :]
        if self._smooth_kernel is not None:
            sk = self._smooth_kernel
            x = F.conv2d(F.pad(x, (1, 1, 1, 1), mode="replicate"), sk.view(1, 1, 1, 3))
            x = F.conv2d(F.pad(x, (0, 0, 1, 1), mode="replicate"), sk.view(1, 1, 3, 1))

        n_classes = len(ALL_ICONS)
        best_abs = torch.zeros((n_classes, h, w), dtype=torch.float32)
        best_signed = torch.zeros((n_classes, h, w), dtype=torch.float32)
        best_size = torch.zeros((n_classes, h, w), dtype=torch.int16)

        for k in cfg.sizes:
            pad = k // 2
            xp = F.pad(x, (pad, pad, pad, pad), mode="replicate")
            xp64 = xp[0, 0].double()
            mean_sum = self._box_sums(xp64, k, h, w)
            sq_sum = self._box_sums(xp64 * xp64, k, h, w)
            var_sum = (
                sq_sum - (mean_sum * mean_sum) / float(k * k)
            ).clamp_min(0.0).to(torch.float32)
            denom = torch.sqrt(var_sum + cfg.var_epsilon)
            weights = torch.cat([self._templates[name][int(k)] for name in ALL_ICONS], dim=0)
            # For even k, p=floor(k/2) gives one extra output row/col; the
            # valid full-window top-left indices are still [0:h, 0:w].
            corr = F.conv2d(xp, weights)[0, :, :h, :w]
            signed = corr / denom
            abs_score = signed.abs()
            take = abs_score > best_abs
            best_abs = torch.where(take, abs_score, best_abs)
            best_signed = torch.where(take, signed, best_signed)
            best_size = torch.where(
                take, torch.full_like(best_size, int(k)), best_size
            )
        detections: list[dict[str, Any]] = []
        pool_k = max(3, int(cfg.nms_kernel) | 1)
        for ci, name in enumerate(ALL_ICONS):
            score_np = best_abs[ci].numpy()
            size_np = best_size[ci].numpy()
            signed_np = best_signed[ci].numpy()
            # Separable stride-1 max filter in numpy: much faster than
            # PyTorch max_pool2d on this CPU and avoids a 13x13 sliding pass.
            p = pool_k // 2
            padded_x = np.pad(score_np, ((0, 0), (p, p)), mode="constant", constant_values=-np.inf)
            hmax = np.lib.stride_tricks.sliding_window_view(padded_x, pool_k, axis=1).max(axis=-1)
            padded_y = np.pad(hmax, ((p, p), (0, 0)), mode="constant", constant_values=-np.inf)
            pooled = np.lib.stride_tricks.sliding_window_view(padded_y, pool_k, axis=0).max(axis=-1)
            peak_mask = (score_np >= pooled - 1e-6) & (score_np >= float(cfg.threshold))
            ys, xs = np.nonzero(peak_mask)
            if xs.size == 0:
                continue
            vals = score_np[ys, xs]
            order = np.argsort(-vals, kind="stable")
            ys, xs, vals = ys[order], xs[order], vals[order]
            kept: list[dict[str, Any]] = []
            for idx in range(min(int(xs.size), 400)):
                yy = int(ys[idx])
                xx = int(xs[idx])
                k = int(size_np[yy, xx])
                if k <= 0:
                    continue
                pad = k // 2
                x0 = float(xx - pad)
                y0 = float(yy - pad)
                box = [max(0.0, x0), max(0.0, y0), min(float(w), x0 + k), min(float(h), y0 + k)]
                box_w = box[2] - box[0]
                box_h = box[3] - box[1]
                if box_w < k * 0.75 or box_h < k * 0.75:
                    continue
                candidate = {
                    "label": name,
                    "icon_class": name,
                    "bbox_xyxy": [round(v, 3) for v in box],
                    "score": round(float(vals[idx]), 5),
                    "signed_score": round(float(signed_np[yy, xx]), 5),
                    "template_size": k,
                }
                okay = True
                for prev in kept:
                    if _iou(candidate["bbox_xyxy"], prev["bbox_xyxy"]) > cfg.nms_iou:
                        okay = False
                        break
                if okay:
                    kept.append(candidate)
                    if len(kept) >= cfg.max_per_class:
                        break
            detections.extend(kept)
        detections.sort(key=lambda d: float(d["score"]), reverse=True)
        return detections

    def detect_image(self, image_path: str | Path) -> list[dict[str, Any]]:
        from PIL import Image

        with Image.open(image_path) as im:
            arr = np.asarray(im.convert("RGB"))
        return self.detect_array(arr)


def _iou(a: list[float], b: list[float]) -> float:
    x0, y0 = max(a[0], b[0]), max(a[1], b[1])
    x1, y1 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    return inter / max(1e-9, area_a + area_b - inter)


def select_icon_detection(
    detections: list[dict[str, Any]], target_class: str, threshold: float
) -> dict[str, Any] | None:
    best: dict[str, Any] | None = None
    for det in detections:
        if det.get("label") != target_class:
            continue
        if float(det.get("score", 0.0)) < threshold:
            continue
        if best is None or float(det["score"]) > float(best["score"]):
            best = det
    return best


def _main() -> None:
    parser = argparse.ArgumentParser(description="Run closed-set template icon detector on one image.")
    parser.add_argument("image", type=Path)
    parser.add_argument("--threshold", type=float, default=0.60)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    os.environ.setdefault("OMP_NUM_THREADS", "8")
    det = TemplateIconDetector(IconDetectorConfig(threshold=args.threshold))
    t0 = time.perf_counter()
    found = det.detect_image(args.image)
    ms = (time.perf_counter() - t0) * 1000.0
    if args.json:
        print(json.dumps({"init_ms": det.init_ms, "elapsed_ms": ms, "detections": found}))
    else:
        print(f"init_ms={det.init_ms:.1f} detect_ms={ms:.1f}")
        for item in found:
            print(f"{item['label']:16s} {item['score']:.3f} size={item['template_size']:2d} box={item['bbox_xyxy']}")


if __name__ == "__main__":
    _main()
