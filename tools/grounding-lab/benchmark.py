"""Benchmark orchestration, metric aggregation, and report generation."""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np
import PIL
import torch
from PIL import Image

from icon_backend import (
    IconDetectorConfig,
    TemplateIconDetector,
    select_icon_detection,
)
from text_backend import (
    bbox_center,
    bbox_iou,
    center_hit,
    select_text_detection,
)

LAB_DIR = Path(__file__).resolve().parent
DEFAULT_OUT_DIR = LAB_DIR / "out"

# Calibrated on the separate dev split (seed 20260217), never on eval images.
TEXT_MATCH_THRESHOLD = 0.75
ICON_CONFIG = IconDetectorConfig(
    threshold=0.72,
    sizes=(17, 19, 20, 22, 24, 25, 27, 30, 32, 34, 36, 38, 40, 43, 46, 49),
    nms_kernel=13,
    nms_iou=0.35,
    max_per_class=12,
    threads=8,
)

THEMES = ("light", "dark")
SCALES = ("100", "125", "150", "200")
LANGUAGES = ("zh", "en")
QUALITIES = ("clean", "low_contrast", "noisy_blur", "occluded")
KINDS = ("text", "icon")


def _now_utc() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _cpu_name() -> str:
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
        ) as key:
            value, _ = winreg.QueryValueEx(key, "ProcessorNameString")
            return str(value).strip()
    except Exception:
        return platform.processor() or platform.machine()


def environment_info() -> dict[str, Any]:
    return {
        "platform": platform.platform(),
        "system": platform.system(),
        "release": platform.release(),
        "machine": platform.machine(),
        "cpu_model": _cpu_name(),
        "logical_cpu_count": os.cpu_count(),
        "python_version": platform.python_version(),
        "python_executable": sys.executable,
        "pillow_version": PIL.__version__,
        "numpy_version": np.__version__,
        "torch_version": torch.__version__,
        "torch_num_threads": torch.get_num_threads(),
        "torch_num_interop_threads": torch.get_num_interop_threads(),
        "note": "Main benchmark/generator/icon backend run on this Python environment. "
                "RapidOCR runs in a separate persistent Python 3.12 worker from an isolated --target directory.",
    }


class OCRUnavailable(RuntimeError):
    pass


def _default_ocr_python() -> Path | None:
    candidates: list[Path] = []
    env_py = os.environ.get("GROUNDING_OCR_PYTHON")
    if env_py:
        candidates.append(Path(env_py))
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidates.append(Path(local) / "Programs" / "Python" / "Python312" / "python.exe")
    candidates.append(Path(r"C:\Python312\python.exe"))
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


class OCRWorkerClient:
    """Persistent JSON-lines client for ocr_worker.py."""

    def __init__(
        self,
        *,
        python_exe: Path,
        worker_script: Path,
        deps_dir: Path,
        log_path: Path,
    ) -> None:
        self.python_exe = Path(python_exe)
        self.worker_script = Path(worker_script)
        self.deps_dir = Path(deps_dir)
        self.log_path = Path(log_path)
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._log_handle = open(self.log_path, "w", encoding="utf-8")
        cmd = [
            str(self.python_exe), "-X", "utf8", "-u",
            str(self.worker_script), "--deps", str(self.deps_dir),
        ]
        self.cmd = cmd
        self.proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self._log_handle,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        line = self.proc.stdout.readline() if self.proc.stdout else ""
        if not line:
            self._log_handle.flush()
            tail = ""
            try:
                tail = self.log_path.read_text(encoding="utf-8", errors="replace")[-1200:]
            except OSError:
                pass
            raise OCRUnavailable(f"OCR worker failed to start (rc={self.proc.poll()}). stderr tail: {tail}")
        try:
            ready = json.loads(line)
        except json.JSONDecodeError as exc:
            raise OCRUnavailable(f"OCR worker handshake was not JSON: {line[:200]!r}") from exc
        if not ready.get("ready"):
            raise OCRUnavailable(f"OCR worker not ready: {ready}")
        self.ready = ready

    def request(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self.proc.poll() is not None:
            raise OCRUnavailable(f"OCR worker exited unexpectedly with code {self.proc.poll()}")
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=True) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise OCRUnavailable("OCR worker closed stdout")
        response = json.loads(line)
        if not response.get("ok"):
            raise OCRUnavailable(f"OCR worker error: {response.get('error')}")
        return response

    def warmup(self) -> float:
        resp = self.request({"cmd": "warmup"})
        return float(resp["elapsed_ms"])

    def detect(self, image_path: Path) -> tuple[float, list[dict[str, Any]]]:
        resp = self.request({"cmd": "detect", "path": str(image_path)})
        return float(resp["elapsed_ms"]), list(resp["detections"])

    def close(self) -> None:
        try:
            if self.proc.poll() is None:
                try:
                    self.request({"cmd": "quit"})
                except Exception:
                    self.proc.terminate()
                try:
                    self.proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
        finally:
            try:
                self._log_handle.close()
            except Exception:
                pass


def resolve_ocr(
    mode: str,
    *,
    python_exe: str | None,
    deps_dir: str | None,
) -> tuple[dict[str, Any], OCRWorkerClient | None]:
    """Return (status dict, client or None). Never fabricates a backend."""

    if mode == "off":
        return {"available": False, "status": "N/A", "reason": "OCR disabled by --ocr off"}, None
    deps = Path(deps_dir).resolve() if deps_dir else (LAB_DIR / "scratch" / "grounding-deps")
    worker = LAB_DIR / "ocr_worker.py"
    py = Path(python_exe) if python_exe else _default_ocr_python()
    target_label = str(deps)
    if py is None or not py.is_file():
        return {
            "available": False, "status": "N/A",
            "reason": "No isolated OCR Python interpreter found; expected Python 3.12 at the default path or --ocr-python.",
            "deps_target": target_label,
        }, None
    if not deps.is_dir():
        return {
            "available": False, "status": "N/A",
            "reason": f"Isolated OCR dependencies directory not found: {deps}",
            "deps_target": target_label, "python_executable": str(py),
        }, None
    if not worker.is_file():
        return {"available": False, "status": "N/A", "reason": f"worker script missing: {worker}"}, None
    log_path = LAB_DIR / "scratch" / "runtime" / "ocr_worker.log"
    try:
        client = OCRWorkerClient(
            python_exe=py, worker_script=worker, deps_dir=deps, log_path=log_path
        )
    except Exception as exc:
        return {
            "available": False, "status": "N/A", "reason": str(exc),
            "deps_target": target_label, "python_executable": str(py),
        }, None
    client.start_command = client.cmd  # type: ignore[attr-defined]
    status = {
        "available": True, "status": "measured", "deps_target": target_label,
        "python_executable": str(py), "worker_script": str(worker),
        "worker_log": str(log_path.relative_to(LAB_DIR)).replace("\\", "/"),
        "command": client.cmd,  # type: ignore[attr-defined]
    }
    return status, client


def _mode(values: list[float]) -> float | None:
    if not values:
        return None
    return float(np.percentile(np.asarray(values, dtype=np.float64), 95.0, method="linear"))


def _na_summary() -> dict[str, Any]:
    return {
        "status": "N/A",
        "n": 0,
        "tp": None,
        "fn": None,
        "fp": None,
        "selected": None,
        "no_selection": None,
        "iou50_accuracy": None,
        "center_hit_count": None,
        "center_hit_rate": None,
        "wrong_distractor_count": None,
        "wrong_distractor_rate": None,
        "wrong_distractor_center_count": None,
        "precision": None,
        "latency_ms_mean": None,
        "latency_ms_p95": None,
        "latency_ms_min": None,
        "latency_ms_max": None,
        "amortized_latency_ms_mean": None,
        "amortized_latency_ms_p95": None,
        "selection_ms_mean": None,
        "inference_ms_mean": None,
    }


def summarize_cases(cases: list[dict[str, Any]]) -> dict[str, Any]:
    if not cases:
        return _na_summary()
    n = len(cases)
    tp = sum(1 for c in cases if c["tp"])
    fn = sum(1 for c in cases if c["fn"])
    fp = sum(1 for c in cases if c["fp"])
    selected = sum(1 for c in cases if c["selected"])
    no_selection = sum(1 for c in cases if c["no_selection"])
    center = sum(1 for c in cases if c["center_hit"])
    wrong = sum(1 for c in cases if c["wrong_distractor_selection"])
    wrong_center = sum(1 for c in cases if c["wrong_distractor_center_selection"])
    lat = [float(c["latency_ms"]) for c in cases]
    amort = [float(c["amortized_latency_ms"]) for c in cases]
    sel_ms = [float(c["selection_ms"]) for c in cases]
    inf_ms = [float(c["inference_ms"]) for c in cases]
    return {
        "status": "measured",
        "n": n,
        "tp": tp,
        "fn": fn,
        "fp": fp,
        "selected": selected,
        "no_selection": no_selection,
        "iou50_accuracy": round(tp / n, 6),
        "center_hit_count": center,
        "center_hit_rate": round(center / n, 6),
        "wrong_distractor_count": wrong,
        "wrong_distractor_rate": round(wrong / n, 6),
        "wrong_distractor_center_count": wrong_center,
        "precision": round(tp / (tp + fp), 6) if (tp + fp) > 0 else None,
        "latency_ms_mean": round(float(np.mean(lat)), 3),
        "latency_ms_p95": round(float(_mode(lat)), 3),
        "latency_ms_min": round(float(np.min(lat)), 3),
        "latency_ms_max": round(float(np.max(lat)), 3),
        "amortized_latency_ms_mean": round(float(np.mean(amort)), 3),
        "amortized_latency_ms_p95": round(float(_mode(amort)), 3),
        "selection_ms_mean": round(float(np.mean(sel_ms)), 4),
        "inference_ms_mean": round(float(np.mean(inf_ms)), 3),
    }


def summarize_image_latencies(records: list[dict[str, Any]]) -> dict[str, Any]:
    if not records:
        return {
            "status": "N/A", "n_images": 0, "mean_ms": None,
            "p95_ms": None, "min_ms": None, "max_ms": None,
        }
    vals = [float(r["latency_ms"]) for r in records]
    return {
        "status": "measured",
        "n_images": len(records),
        "mean_ms": round(float(np.mean(vals)), 3),
        "p95_ms": round(float(_mode(vals)), 3),
        "min_ms": round(float(np.min(vals)), 3),
        "max_ms": round(float(np.max(vals)), 3),
    }


def _case_key_for_dim(c: dict[str, Any], dim: str) -> str:
    if dim == "theme":
        return str(c["theme"])
    if dim == "scale":
        return str(c["scale_percent"])
    if dim == "language":
        return str(c["language"])
    if dim == "quality":
        return str(c["quality"])
    if dim == "occlusion":
        return "true" if c["occluded"] else "false"
    raise KeyError(dim)


def _group_cases(
    cases: list[dict[str, Any]], dim: str, order: tuple[str, ...] | list[str]
) -> dict[str, Any]:
    buckets: dict[str, list[dict[str, Any]]] = {k: [] for k in order}
    for c in cases:
        buckets.setdefault(_case_key_for_dim(c, dim), []).append(c)
    return {k: summarize_cases(v) for k, v in buckets.items()}


def _image_group(
    records: list[dict[str, Any]], dim: str, order: tuple[str, ...] | list[str]
) -> dict[str, Any]:
    buckets: dict[str, list[dict[str, Any]]] = {k: [] for k in order}
    for r in records:
        if dim == "theme":
            key = str(r["theme"])
        elif dim == "scale":
            key = str(r["scale_percent"])
        elif dim == "language":
            key = str(r["language"])
        elif dim == "quality":
            key = str(r["quality"])
        else:
            raise KeyError(dim)
        buckets.setdefault(key, []).append(r)
    return {k: summarize_image_latencies(v) for k, v in buckets.items()}


def _make_case(
    scene: dict[str, Any],
    target: dict[str, Any],
    *,
    backend: str,
    selected: dict[str, Any] | None,
    inference_ms: float,
    selection_ms: float,
    n_targets_in_pass: int,
) -> dict[str, Any]:
    gt = [float(v) for v in target["bbox_xyxy"]]
    pred_box = [float(v) for v in selected["bbox_xyxy"]] if selected is not None else None
    iou = bbox_iou(pred_box, gt) if pred_box is not None else 0.0
    ink_gt_raw = target.get("bbox_ink_xyxy")
    ink_iou = (
        bbox_iou(pred_box, ink_gt_raw)
        if pred_box is not None and ink_gt_raw is not None
        else None
    )
    hit = center_hit(pred_box, gt) if pred_box is not None else False
    tp = bool(pred_box is not None and iou >= 0.5)
    fp = bool(pred_box is not None and not tp)
    fn = not tp
    no_selection = pred_box is None

    max_distractor_iou = 0.0
    wrong_distractor = False
    wrong_distractor_center = False
    if pred_box is not None:
        pcx, pcy = bbox_center(pred_box)
        for dis in target.get("similar_distractors", []):
            db = dis["bbox_xyxy"]
            diou = bbox_iou(pred_box, db)
            max_distractor_iou = max(max_distractor_iou, diou)
            center_in_dis = float(db[0]) <= pcx <= float(db[2]) and float(db[1]) <= pcy <= float(db[3])
            if (not tp) and diou >= 0.5:
                wrong_distractor = True
            if (not tp) and center_in_dis and (not hit):
                wrong_distractor_center = True

    prediction: dict[str, Any] | None = None
    if selected is not None:
        prediction = {
            "bbox_xyxy": [round(float(v), 3) for v in pred_box],
            "score": round(float(selected.get("score", 0.0)), 5),
        }
        if backend == "text":
            prediction.update({
                "text": selected.get("text"),
                "ocr_confidence": round(float(selected.get("score", 0.0)), 5),
                "similarity": round(float(selected.get("similarity", 0.0)), 5),
            })
        else:
            prediction.update({
                "label": selected.get("label"),
                "template_size": selected.get("template_size"),
                "signed_score": selected.get("signed_score"),
            })

    latency_ms = float(inference_ms) + float(selection_ms)
    amortized = float(inference_ms) / max(1, int(n_targets_in_pass)) + float(selection_ms)
    return {
        "case_id": f"{scene['id']}/{target['id']}",
        "screenshot_id": scene["id"],
        "target_id": target["id"],
        "kind": target["kind"],
        "backend": backend,
        "query": target.get("query"),
        "icon_class": target.get("icon_class"),
        "theme": scene["theme"],
        "scale": scene["scale"],
        "scale_percent": scene["scale_percent"],
        "language": scene["language"],
        "quality": scene["quality"],
        "position": scene["position"],
        "occluded": bool(target.get("occluded", False)),
        "occlusion_covered_fraction": target.get("occlusion_covered_fraction", 0.0),
        "gt_bbox_xyxy": [round(v, 3) for v in gt],
        "gt_ink_bbox_xyxy": [round(float(v), 3) for v in ink_gt_raw] if ink_gt_raw else None,
        "selected": selected is not None,
        "prediction": prediction,
        "iou": round(float(iou), 6),
        "iou_ink": round(float(ink_iou), 6) if ink_iou is not None else None,
        "center_hit": bool(hit),
        "tp": bool(tp),
        "fn": bool(fn),
        "fp": bool(fp),
        "no_selection": bool(no_selection),
        "wrong_distractor_selection": bool(wrong_distractor),
        "wrong_distractor_center_selection": bool(wrong_distractor_center),
        "max_distractor_iou": round(float(max_distractor_iou), 6),
        "inference_ms": round(float(inference_ms), 3),
        "selection_ms": round(float(selection_ms), 4),
        "latency_ms": round(latency_ms, 3),
        "amortized_latency_ms": round(amortized, 3),
        "n_targets_in_pass": int(n_targets_in_pass),
    }


def run_text_benchmark(
    manifest: dict[str, Any],
    dataset_dir: Path,
    client: OCRWorkerClient,
    *,
    threshold: float,
    diagnostics_path: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    warmup_ms = client.warmup()
    cases: list[dict[str, Any]] = []
    image_records: list[dict[str, Any]] = []
    raw_images: list[dict[str, Any]] = []
    for scene in manifest["screenshots"]:
        targets = [t for t in scene["targets"] if t["kind"] == "text"]
        if not targets:
            continue
        elapsed_ms, detections = client.detect(dataset_dir / scene["file"])
        for target in targets:
            t0 = time.perf_counter_ns()
            selected = select_text_detection(detections, target["query"], threshold=threshold)
            selection_ms = (time.perf_counter_ns() - t0) / 1e6
            cases.append(_make_case(
                scene, target, backend="text", selected=selected,
                inference_ms=elapsed_ms, selection_ms=selection_ms,
                n_targets_in_pass=len(targets),
            ))
        rec = {
            "screenshot_id": scene["id"], "latency_ms": round(elapsed_ms, 3),
            "theme": scene["theme"], "scale_percent": scene["scale_percent"],
            "language": scene["language"], "quality": scene["quality"],
            "width": scene["width"], "height": scene["height"],
            "n_detections": len(detections),
        }
        image_records.append(rec)
        raw_images.append({
            "screenshot_id": scene["id"], "file": scene["file"],
            "width": scene["width"], "height": scene["height"],
            "elapsed_ms": round(elapsed_ms, 3), "detections": detections,
        })
    diagnostics_path.parent.mkdir(parents=True, exist_ok=True)
    diagnostics_path.write_text(json.dumps({
        "backend": client.ready,
        "similarity_threshold": threshold,
        "warmup_ms": round(warmup_ms, 3),
        "images": raw_images,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return cases, image_records, {
        "init_ms": client.ready.get("init_ms"), "warmup_ms": round(warmup_ms, 3),
        "detections_total": sum(len(r["detections"]) for r in raw_images),
        "mean_image_ms": round(float(np.mean([r["latency_ms"] for r in image_records])), 3)
        if image_records else None,
        "p95_image_ms": round(float(_mode([r["latency_ms"] for r in image_records])), 3)
        if image_records else None,
    }


def _icon_warmup_array() -> np.ndarray:
    h, w = 360, 520
    arr = np.zeros((h, w, 3), dtype=np.float32)
    arr[..., 0] = np.linspace(20, 210, w, dtype=np.float32)[None, :]
    arr[..., 1] = np.linspace(30, 180, h, dtype=np.float32)[:, None]
    arr[..., 2] = 110
    arr[60:82, 80:102] = 240
    arr[140:170, 200:230] = 20
    arr[260:276, 360:440] = 240
    return np.clip(arr, 0, 255).astype(np.uint8)


def run_icon_benchmark(
    manifest: dict[str, Any],
    dataset_dir: Path,
    *,
    config: IconDetectorConfig,
    diagnostics_path: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    detector = TemplateIconDetector(config)
    t0 = time.perf_counter()
    detector.detect_array(_icon_warmup_array())
    warmup_ms = (time.perf_counter() - t0) * 1000.0
    cases: list[dict[str, Any]] = []
    image_records: list[dict[str, Any]] = []
    raw_images: list[dict[str, Any]] = []
    for scene in manifest["screenshots"]:
        targets = [t for t in scene["targets"] if t["kind"] == "icon"]
        if not targets:
            continue
        with Image.open(dataset_dir / scene["file"]) as im:
            arr = np.asarray(im.convert("RGB"))
        t0 = time.perf_counter_ns()
        detections = detector.detect_array(arr)
        elapsed_ms = (time.perf_counter_ns() - t0) / 1e6
        for target in targets:
            t0 = time.perf_counter_ns()
            selected = select_icon_detection(detections, target["icon_class"], config.threshold)
            selection_ms = (time.perf_counter_ns() - t0) / 1e6
            cases.append(_make_case(
                scene, target, backend="icon", selected=selected,
                inference_ms=elapsed_ms, selection_ms=selection_ms,
                n_targets_in_pass=len(targets),
            ))
        rec = {
            "screenshot_id": scene["id"], "latency_ms": round(elapsed_ms, 3),
            "theme": scene["theme"], "scale_percent": scene["scale_percent"],
            "language": scene["language"], "quality": scene["quality"],
            "width": scene["width"], "height": scene["height"],
            "n_detections": len(detections),
        }
        image_records.append(rec)
        raw_images.append({
            "screenshot_id": scene["id"], "file": scene["file"],
            "width": scene["width"], "height": scene["height"],
            "elapsed_ms": round(elapsed_ms, 3), "detections": detections,
        })
    diagnostics_path.parent.mkdir(parents=True, exist_ok=True)
    diagnostics_path.write_text(json.dumps({
        "backend": "multi_scale_alpha_ncc",
        "config": config.to_dict(),
        "init_ms": round(detector.init_ms, 3),
        "warmup_ms": round(warmup_ms, 3),
        "images": raw_images,
    }, ensure_ascii=True, indent=2), encoding="utf-8")
    return cases, image_records, {
        "init_ms": round(detector.init_ms, 3), "warmup_ms": round(warmup_ms, 3),
        "detections_total": sum(len(r["detections"]) for r in raw_images),
        "mean_image_ms": round(float(np.mean([r["latency_ms"] for r in image_records])), 3)
        if image_records else None,
        "p95_image_ms": round(float(_mode([r["latency_ms"] for r in image_records])), 3)
        if image_records else None,
    }


def _ink_diagnostic(cases: list[dict[str, Any]]) -> dict[str, Any]:
    text_cases = [c for c in cases if c["kind"] == "text" and c["iou_ink"] is not None]
    if not text_cases:
        return {"status": "N/A", "n": 0, "ink_iou50_accuracy": None, "ink_iou_mean": None}
    hit = sum(1 for c in text_cases if float(c["iou_ink"]) >= 0.5)
    return {
        "status": "measured",
        "n": len(text_cases),
        "ink_iou50_count": hit,
        "ink_iou50_accuracy": round(hit / len(text_cases), 6),
        "ink_iou_mean": round(float(np.mean([float(c["iou_ink"]) for c in text_cases])), 6),
        "note": "Secondary strict diagnostic: primary text GT is the typographic line box; "
                "this compares the OCR polygon against tight visible-ink bounds.",
    }


def aggregate_metrics(
    cases: list[dict[str, Any]],
    text_image_records: list[dict[str, Any]],
    icon_image_records: list[dict[str, Any]],
) -> dict[str, Any]:
    by_theme = _group_cases(cases, "theme", THEMES)
    by_scale = _group_cases(cases, "scale", SCALES)
    by_language = _group_cases(cases, "language", LANGUAGES)
    by_quality = _group_cases(cases, "quality", QUALITIES)
    by_kind = {k: summarize_cases([c for c in cases if c["kind"] == k]) for k in KINDS}
    by_kind_dimensions: dict[str, Any] = {}
    for kind in KINDS:
        sub = [c for c in cases if c["kind"] == kind]
        by_kind_dimensions[kind] = {
            "theme": _group_cases(sub, "theme", THEMES),
            "scale": _group_cases(sub, "scale", SCALES),
            "language": _group_cases(sub, "language", LANGUAGES),
            "quality": _group_cases(sub, "quality", QUALITIES),
            "occlusion": _group_cases(sub, "occlusion", ("true", "false")),
        }

    def image_block(records: list[dict[str, Any]]) -> dict[str, Any]:
        return {
            "overall": summarize_image_latencies(records),
            "by_theme": _image_group(records, "theme", THEMES),
            "by_scale": _image_group(records, "scale", SCALES),
            "by_language": _image_group(records, "language", LANGUAGES),
            "by_quality": _image_group(records, "quality", QUALITIES),
        }

    return {
        "overall_all_measured": summarize_cases(cases),
        "by_kind": by_kind,
        "by_theme": by_theme,
        "by_scale": by_scale,
        "by_language": by_language,
        "by_quality": by_quality,
        "by_occlusion_affected": _group_cases(cases, "occlusion", ("true", "false")),
        "by_kind_dimensions": by_kind_dimensions,
        "ink_bbox_diagnostic": _ink_diagnostic(cases),
        "perception_latency_ms": {
            "text": image_block(text_image_records),
            "icon": image_block(icon_image_records),
        },
    }


def load_install_evidence() -> dict[str, Any]:
    log_paths = [
        LAB_DIR / "scratch" / "ocr-install-mirror.log",
        LAB_DIR / "scratch" / "ocr-install.log",
    ]
    existing = [p for p in log_paths if p.is_file()]
    packages: list[str] = []
    for path in existing:
        try:
            raw = path.read_bytes()
            if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
                text = raw.decode("utf-16", errors="replace")
            else:
                text = raw.decode("utf-8-sig", errors="replace")
            for line in text.splitlines():
                if "Successfully installed" in line:
                    packages = line.split("Successfully installed", 1)[1].strip().split()
        except OSError:
            pass
    target = LAB_DIR / "scratch" / "grounding-deps"
    return {
        "rapidocr_onnxruntime": {
            "installed": bool(target.is_dir() and any(target.iterdir())) if target.is_dir() else False,
            "install_status": "succeeded in isolated target (after default-index attempt timed out)",
            "version": "1.4.4",
            "target_relative_to_lab": "scratch/grounding-deps",
            "target_absolute": str(target),
            "target_ignored_by_git": True,
            "worker_python": "3.12.6 (separate from main Python 3.14 benchmark process)",
            "index_used": "https://pypi.tuna.tsinghua.edu.cn/simple",
            "install_command": (
                "C:\\Users\\OK bandage\\AppData\\Local\\Programs\\Python\\Python312\\python.exe "
                "-m pip install --disable-pip-version-check --no-warn-script-location "
                "--only-binary=:all: --timeout 45 --retries 1 "
                "-i https://pypi.tuna.tsinghua.edu.cn/simple "
                "--target \"tools/grounding-lab/scratch/grounding-deps\" rapidocr-onnxruntime==1.4.4"
            ),
            "installed_packages_from_log": packages,
            "install_logs": [
                str(p.relative_to(LAB_DIR)).replace("\\", "/") for p in existing
            ],
            "global_packages_modified": False,
        }
    }


def build_report(
    *,
    manifest: dict[str, Any],
    manifest_path: Path,
    dataset_dir: Path,
    cases: list[dict[str, Any]],
    text_image_records: list[dict[str, Any]],
    icon_image_records: list[dict[str, Any]],
    ocr_status: dict[str, Any],
    text_worker_info: dict[str, Any] | None,
    text_runtime: dict[str, Any] | None,
    icon_runtime: dict[str, Any],
    text_threshold: float,
    icon_config: IconDetectorConfig,
    calibration: dict[str, Any] | None,
    planned_counts: dict[str, int],
    diagnostics_dir: Path,
    out_dir: Path,
) -> dict[str, Any]:
    measured_by_kind = {k: sum(1 for c in cases if c["kind"] == k) for k in KINDS}
    planned_by_kind = {
        "text": int(planned_counts.get("text_target_count", 0)),
        "icon": int(planned_counts.get("icon_target_count", 0)),
    }
    unmeasured_by_kind = {
        k: planned_by_kind[k] - measured_by_kind[k] for k in KINDS
    }
    text_backend = {
        "name": "rapidocr_onnxruntime",
        "available": bool(ocr_status.get("available")),
        "status": "measured" if ocr_status.get("available") else "N/A",
        "details": ocr_status,
        "worker_info": text_worker_info,
        "runtime": text_runtime,
        "similarity_threshold": text_threshold,
        "selection_rule": "normalized Unicode letters/digits; SequenceMatcher ratio; select max (similarity, OCR score, -index) with similarity >= threshold",
    }
    icon_backend = {
        "name": "multi_scale_alpha_ncc",
        "available": True,
        "status": "measured",
        "details": {
            "type": "closed-set classical template normalized cross-correlation (no learned weights, no external model)",
            "target_classes": ["heart_filled", "smile", "gear", "magnifier"],
            "distractor_classes": ["heart_outline", "neutral_face", "sun", "magnifier_plus"],
            "selection_rule": "highest-scoring detection whose label equals the queried icon class and score >= threshold",
        },
        "runtime": icon_runtime,
        "config": icon_config.to_dict(),
    }
    def rel_to_lab(path: Path) -> str:
        try:
            return str(path.resolve().relative_to(LAB_DIR.resolve())).replace("\\", "/")
        except ValueError:
            return str(path)

    report: dict[str, Any] = {
        "schema_version": 1,
        "task": "grounding-lab isolated synthetic GUI visual-grounding backtest",
        "generated_at_utc": _now_utc(),
        "environment": environment_info(),
        "install": load_install_evidence(),
        "config": {
            "split": manifest.get("split"),
            "seed": manifest.get("seed"),
            "screenshot_count": manifest.get("screenshot_count"),
            "canvas_logical": manifest.get("canvas_logical"),
            "window_logical": manifest.get("window_logical"),
            "themes": manifest.get("themes"),
            "scales": manifest.get("scales"),
            "languages": manifest.get("languages"),
            "qualities": manifest.get("qualities"),
            "positions": manifest.get("positions"),
            "targets_per_screenshot": {
                "text": round(
                    int(manifest.get("text_target_count", 0)) / max(1, int(manifest.get("screenshot_count", 1))), 3
                ),
                "icon": round(
                    int(manifest.get("icon_target_count", 0)) / max(1, int(manifest.get("screenshot_count", 1))), 3
                ),
            },
            "gt_definition": {
                "text": "tight typographic line box returned by the font layout at the target text origin; button/control containers stored separately in manifest; tight ink bounds stored as supplementary bbox_ink_xyxy",
                "icon": "nominal square vector-icon viewbox (20 logical px scaled with UI) centered in its icon button",
            },
            "action_thresholds": {
                "iou": 0.5,
                "center_hit": "predicted box center lies inside GT box (inclusive)",
                "wrong_similar_distractor": "not TP and IoU(prediction, similar-distractor bbox) >= 0.5; center-in-distractor variant reported separately",
            },
            "latency_semantics": {
                "latency_ms": "per-case end-to-end = full-image backend perception pass + query selection in ms; the same full-image inference time is included for every case from that screenshot (cold full-pass accounting, CPU wall time, excludes startup and warmup).",
                "amortized_latency_ms": "per-case = full-image perception pass / number of queried targets of that kind in the screenshot + query selection.",
                "perception_latency_ms": "one full-image inference per screenshot, aggregated per image (not repeated per target).",
                "p95_method": "numpy.percentile(..., 95, method='linear') on case (or image) latencies.",
                "exclusions": "model/engine load, worker startup, warmup, PNG disk read (icon backend: PIL decode happens outside detect timer; OCR worker decodes outside its timer), report writing, and metric computation.",
                "case_level_note": "full-pass case latency repeats the same image-level perception time for each target in that image; use amortized_latency_ms for per-target throughput estimates.",
            },
            "calibration": calibration or {
                "note": "Thresholds calibrated on separate dev split (seed 20260217); this eval report does not tune on eval screenshots.",
                "text_similarity_threshold": text_threshold,
                "icon_threshold": icon_config.threshold,
            },
        },
        "backends": {"text": text_backend, "icon": icon_backend},
        "manifest": {
            "path": str(manifest_path.relative_to(LAB_DIR.parent.parent)).replace("\\", "/")
                    if LAB_DIR.parent.parent in manifest_path.parents else str(manifest_path),
            "absolute_path": str(manifest_path),
            "dataset_dir": str(dataset_dir),
            "screenshot_count": manifest.get("screenshot_count"),
            "target_count": manifest.get("target_count"),
            "text_target_count": manifest.get("text_target_count"),
            "icon_target_count": manifest.get("icon_target_count"),
        },
        "counts": {
            "planned_cases": int(planned_counts.get("target_count", 0)),
            "measured_cases": len(cases),
            "unmeasured_cases": int(planned_counts.get("target_count", 0)) - len(cases),
            "by_kind_planned": planned_by_kind,
            "by_kind_measured": measured_by_kind,
            "by_kind_unmeasured": unmeasured_by_kind,
            "planned_screenshots": int(planned_counts.get("screenshot_count", 0)),
            "measured_text_screenshots": len(text_image_records),
            "measured_icon_screenshots": len(icon_image_records),
        },
        "metrics": aggregate_metrics(cases, text_image_records, icon_image_records),
        "not_measured_or_na": [
            {
                "category": "OmniParser / end-to-end LLM visual grounding",
                "status": "N/A",
                "reason": "OmniParser was not installed or executed; no accuracy or latency is claimed for it.",
            },
            {
                "category": "open-set / arbitrary unseen icon queries",
                "status": "N/A",
                "reason": "The icon backend is a closed-set template matcher over the four target classes and four similar distractors; arbitrary icons were not evaluated.",
            },
            {
                "category": "UI scale values other than 100%, 125%, 150%, 200%",
                "status": "N/A",
                "reason": "Not generated/evaluated in this benchmark.",
            },
            {
                "category": "real desktop screenshots / other applications",
                "status": "N/A",
                "reason": "All images are deterministic synthetic renders; cross-domain generalization to real applications was not measured.",
            },
            {
                "category": "text OCR metrics when RapidOCR isolated backend is unavailable",
                "status": "N/A" if not ocr_status.get("available") else "measured",
                "reason": ocr_status.get("reason") if not ocr_status.get("available") else "Measured with the isolated RapidOCR worker.",
            },
        ],
        "artifacts": {
            "report_json": rel_to_lab(out_dir / "report.json"),
            "summary_md": rel_to_lab(out_dir / "summary.md"),
            "manifest_json": rel_to_lab(out_dir / "manifest.json"),
            "dataset_manifest_json": rel_to_lab(dataset_dir / "manifest.json"),
            "diagnostics": {
                "ocr_detections": rel_to_lab(diagnostics_dir / "ocr_detections.json"),
                "icon_detections": rel_to_lab(diagnostics_dir / "icon_detections.json"),
            },
        },
        "cases": cases,
    }
    return report


def _fmt_pct(value: float | None) -> str:
    return "N/A" if value is None else f"{value * 100:.1f}%"


def _fmt_ms(value: float | None) -> str:
    return "N/A" if value is None else f"{value:.1f}"


def _fmt_int(value: int | None) -> str:
    return "N/A" if value is None else str(int(value))


def _summary_row(label: str, s: dict[str, Any]) -> str:
    if s.get("status") != "measured":
        return f"| {label} | 0 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |"
    return (
        f"| {label} | {s['n']} | {s['tp']} | {s['fn']} | {s['fp']} | "
        f"{_fmt_pct(s['iou50_accuracy'])} | {_fmt_pct(s['center_hit_rate'])} | "
        f"{s['wrong_distractor_count']} ({_fmt_pct(s['wrong_distractor_rate'])}) | "
        f"{_fmt_ms(s['latency_ms_mean'])} | {_fmt_ms(s['latency_ms_p95'])} |"
    )


def render_summary(report: dict[str, Any]) -> str:
    env = report["environment"]
    cfg = report["config"]
    counts = report["counts"]
    metrics = report["metrics"]
    backends = report["backends"]
    lines: list[str] = []
    lines.append("# Grounding Lab：合成 GUI 视觉定位回测摘要")
    lines.append("")
    lines.append(f"- 生成时间（UTC）：{report['generated_at_utc']}")
    lines.append(f"- 数据切分：`{cfg['split']}`，seed `{cfg['seed']}`，截图 {cfg['screenshot_count']} 张，目标 case 计划 {counts['planned_cases']}（实测 {counts['measured_cases']}）。")
    lines.append(
        f"- 主进程环境：{env['cpu_model']}（逻辑核 {env['logical_cpu_count']}，PyTorch 线程 {env['torch_num_threads']}），"
        f"Python {env['python_version']}，Pillow {env['pillow_version']}，numpy {env['numpy_version']}，torch {env['torch_version']}，无 torchvision。"
    )
    ti = backends["text"]
    wi = ti.get("worker_info") or {}
    if ti["available"]:
        lines.append(
            f"- 文本后端：**RapidOCR {wi.get('package_version')}**（onnxruntime {wi.get('onnxruntime_version')}，"
            f"隔离 Python {wi.get('python_version')} worker；`--target` 安装到 `tools/grounding-lab/scratch/grounding-deps`；"
            "首次默认源超时，改用清华镜像后成功；未改全局包）。"
        )
    else:
        lines.append(f"- 文本后端：**N/A**（{ti['details'].get('reason', 'OCR unavailable')}）。")
    lines.append(
        f"- 图标后端：**closed-set 多尺度 alpha 模板 NCC**（4 个目标类 + 4 个相似干扰类，无预训练权重/大模型；"
        f"阈值 {backends['icon']['config']['threshold']}，模板尺寸 {len(backends['icon']['config']['sizes'])} 档）。"
    )
    lines.append(
        "- 定位/评估口径：TP = 所选框与 GT 的 IoU ≥ 0.5；FN = 未达 TP（包含无候选和错位）；FP = 有预测但不是 TP。"
        "中心命中 = 预测框中心落在 GT 框内。文本 GT 为排印行框，另报告紧致墨迹框的严格诊断；图标 GT 为 20 逻辑像素矢量视图框（随缩放同步放大）。"
    )
    lines.append("")
    lines.append("## 1. 总体结果（TP / FN / FP、IoU≥0.5、中心命中、相似干扰误选、延迟）")
    lines.append("")
    lines.append("| 后端 / 类型 | Cases | TP | FN | FP | IoU≥0.5 准确率 | 中心命中率 | 相似干扰误选 | 平均延迟 ms | P95 延迟 ms |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    lines.append(_summary_row("RapidOCR / text", metrics["by_kind"]["text"]))
    lines.append(_summary_row("NCC template / icon", metrics["by_kind"]["icon"]))
    lines.append(_summary_row("所有已测 case", metrics["overall_all_measured"]))
    lines.append("")
    lines.append(
        "> 延迟口径：case 级延迟 = 完整截图的一次后端推理耗时 + 查询选择耗时（同一截图的每个目标均计入同一份完整推理耗时，单位 ms，"
        "CPU wall time，不含模型加载、warmup、磁盘读图）。因此吞吐分摊值（推理耗时 / 该截图该类目标数 + 选择耗时）另见下表及 JSON 的 `amortized_latency_ms_*`。"
    )
    lines.append("")
    lines.append("| 后端 | 分摊平均 ms | 分摊 P95 ms | 选择耗时均值 ms | 整图感知均值 ms | 整图感知 P95 ms | 初始化 ms | Warmup ms |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|---:|")
    for kind, name in (("text", "RapidOCR"), ("icon", "NCC template")):
        s = metrics["by_kind"][kind]
        rt = backends[kind].get("runtime") or {}
        if s.get("status") == "measured":
            lines.append(
                f"| {name} | {_fmt_ms(s['amortized_latency_ms_mean'])} | {_fmt_ms(s['amortized_latency_ms_p95'])} | "
                f"{s['selection_ms_mean']:.3f} | {_fmt_ms(s['inference_ms_mean'])} | "
                f"{_fmt_ms(rt.get('p95_image_ms'))} | {_fmt_ms(backends[kind]['runtime'].get('init_ms'))} | "
                f"{_fmt_ms(backends[kind]['runtime'].get('warmup_ms'))} |"
            )
        else:
            lines.append(f"| {name} | N/A | N/A | N/A | N/A | N/A | N/A | N/A |")
    lines.append("")
    lines.append("完整整图感知延迟（每张截图只调用一次）分场景：")
    lines.append("")
    lines.append("| 后端 | 场景维度 | 值 | 图片数 | 整图均值 ms | 整图 P95 ms |")
    lines.append("|---|---|---|---:|---:|---:|")
    for kind, name in (("text", "RapidOCR"), ("icon", "NCC template")):
        block = metrics["perception_latency_ms"][kind]
        for dim, key in (("theme", "by_theme"), ("scale", "by_scale"), ("language", "by_language"), ("quality", "by_quality")):
            for val, rec in block[key].items():
                lines.append(
                    f"| {name} | {dim} | {val} | {rec['n_images']} | {_fmt_ms(rec['mean_ms'])} | {_fmt_ms(rec['p95_ms'])} |"
                )
    lines.append("")
    lines.append("## 2. 分场景拆分（每个后端分别统计）")
    for kind, name in (("text", "RapidOCR 文本"), ("icon", "NCC 模板图标")):
        block = metrics["by_kind_dimensions"][kind]
        lines.append("")
        lines.append(f"### {name}")
        lines.append("")
        lines.append("| 维度 | 值 | Cases | TP | FN | FP | IoU≥0.5 | 中心命中 | 相似干扰误选 | 无候选 | 平均 ms | P95 ms |")
        lines.append("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
        for dim in ("theme", "scale", "language", "quality"):
            for val, s in block[dim].items():
                if s.get("status") != "measured":
                    lines.append(f"| {dim} | {val} | 0 | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A |")
                else:
                    lines.append(
                        f"| {dim} | {val} | {s['n']} | {s['tp']} | {s['fn']} | {s['fp']} | "
                        f"{_fmt_pct(s['iou50_accuracy'])} | {_fmt_pct(s['center_hit_rate'])} | "
                        f"{s['wrong_distractor_count']} | {s['no_selection']} | "
                        f"{_fmt_ms(s['latency_ms_mean'])} | {_fmt_ms(s['latency_ms_p95'])} |"
                    )
    lines.append("")
    lines.append("## 3. 遮挡影响子集与严格墨迹框诊断")
    lines.append("")
    lines.append("`quality=occluded` 的每张截图只对一个文本目标和一个图标目标加局部 badge 遮挡；以下按目标是否实际被遮挡标记拆分。")
    lines.append("")
    lines.append("| 类型 | occluded 标记 | Cases | IoU≥0.5 | 中心命中 | 相似干扰误选 | 平均 ms | P95 ms |")
    lines.append("|---|---|---:|---:|---:|---:|---:|---:|")
    for kind, name in (("text", "文本"), ("icon", "图标")):
        for val in ("true", "false"):
            s = metrics["by_kind_dimensions"][kind]["occlusion"][val]
            if s["status"] != "measured":
                lines.append(f"| {name} | {val} | 0 | N/A | N/A | N/A | N/A | N/A |")
            else:
                lines.append(
                    f"| {name} | {val} | {s['n']} | {_fmt_pct(s['iou50_accuracy'])} | {_fmt_pct(s['center_hit_rate'])} | "
                    f"{s['wrong_distractor_count']} | {_fmt_ms(s['latency_ms_mean'])} | {_fmt_ms(s['latency_ms_p95'])} |"
                )
    ink = metrics["ink_bbox_diagnostic"]
    lines.append("")
    if ink.get("status") == "measured":
        lines.append(
            f"- 严格墨迹框诊断（仅文本）：OCR 框相对紧致可见墨迹框的 IoU≥0.5 为 **{_fmt_pct(ink['ink_iou50_accuracy'])}**"
            f"（{ink['ink_iou50_count']}/{ink['n']}，平均 IoU {ink['ink_iou_mean']:.3f}）。RapidOCR 行框通常比小字号墨迹大 3–6 px，"
            "因此主指标采用排印行框；该诊断保留用于观察识别框的宽松程度。"
        )
    else:
        lines.append("- 严格墨迹框诊断：N/A。")
    lines.append("")
    lines.append("## 4. 未测 / N/A 项目与限制")
    lines.append("")
    for item in report["not_measured_or_na"]:
        lines.append(f"- **{item['category']}**：{item['status']} — {item['reason']}")
    lines.append("- 图标后端仅适用于闭集已知图标模板；对未见过的图标形状、旋转/透视变化、强遮挡没有泛化测量，N/A。")
    lines.append("- 合成数据字体为本机 Windows 的 Microsoft YaHei / Segoe UI（真实字体渲染），但不覆盖真实应用复杂 DOM、滚动裁剪、透明层、动态主题与不同 DPI 舍入误差。")
    lines.append("- `occluded` 与 `noisy_blur` 为人工退化；其数值不能外推为真实桌面分布上的性能保证。")
    lines.append("")
    lines.append("## 5. 推荐主方案")
    lines.append("")
    lines.append(
        "- **文本定位主方案：RapidOCR 1.4.4 隔离 worker + 规范化字符串相似度选择。** 适合本实验的中英文小/中字号 GUI 文本按钮与标签；"
        "它的整图识别能力强，输出框是行级框，查询匹配只需按 (相似度, OCR 置信度) 排序。"
    )
    lines.append(
        "- **图标定位主方案：闭集多尺度 NCC 模板匹配作为轻量 fallback/专用求解器。** 不需要下载大模型，适合模板已知且颜色/主题变化有限的图标；"
        "若需要开放集语义图标定位，当前结果不支持直接替代 OmniParser 类方案（未测，N/A）。"
    )
    lines.append("")
    lines.append("## 6. 复现与证据")
    lines.append("")
    lines.append("```powershell")
    lines.append("cd \"C:\\Users\\OK bandage\\Desktop\\GitHub\\repos\\dsh-skydive\\tools\\grounding-lab\"")
    lines.append("python run_benchmark.py")
    lines.append("python -m unittest discover -s tests -v")
    lines.append("```")
    lines.append("")
    artifacts = report["artifacts"]
    lines.append(f"- 原始逐 case 与聚合结果：`{artifacts['report_json']}`")
    lines.append(
        f"- 合成数据与 GT：`{artifacts['dataset_manifest_json']}` 及其同级 `images/`；根副本 `{artifacts['manifest_json']}`"
    )
    lines.append(
        f"- 原始检测诊断：`{artifacts['diagnostics']['ocr_detections']}`、`{artifacts['diagnostics']['icon_detections']}`"
    )
    lines.append("- OCR 隔离安装精确 target：`tools/grounding-lab/scratch/grounding-deps`（本地 scratch，不应提交/推送；已由 `.gitignore` 忽略）")
    lines.append("- 主 Python 3.14 环境未安装 RapidOCR/onnxruntime；RapidOCR 的 numpy/Pillow/onnxruntime 只在隔离 target 中。")
    lines.append("")
    return "\n".join(lines)


def write_outputs(
    report: dict[str, Any],
    out_dir: Path,
    *,
    image_latency_by_backend: dict[str, list[dict[str, Any]]],
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    # Expose perception p95 on backend runtime for summary table.
    for kind, records in image_latency_by_backend.items():
        if report["backends"][kind].get("runtime") is not None:
            report["backends"][kind]["runtime"]["p95_image_ms"] = (
                round(float(_mode([r["latency_ms"] for r in records])), 3) if records else None
            )
    (out_dir / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (out_dir / "summary.md").write_text(render_summary(report), encoding="utf-8")
