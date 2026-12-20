#!/usr/bin/env python3
"""Isolated OCR perception worker for ``sky_ocr``.

Supports two modes:
  * one-shot (default): ``--deps DIR --image PATH`` or ``--bounds x,y,w,h``,
    prints one JSON object and exits (retained for 1.6.0 fallback/testing).
  * persistent server: ``--deps DIR --server``. Prints one ``ready`` JSON line
    after RapidOCR is loaded, then reads newline-delimited JSON requests from
    stdin and prints exactly one correlated ``{"id": ..., ...}`` JSON line per
    request. EOF on stdin exits cleanly. In server mode the original stdout fd
    is reserved exclusively for protocol JSON; Python/C stdout is redirected
    to stderr before dependencies are imported so OCR/image content can never
    be mistaken for protocol output.

The worker never receives the user query and never dispatches input.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, TextIO

PROTOCOL_VERSION = 1
MAX_DETECTIONS_DEFAULT = 250
MAX_DETECTIONS_CAP = 500
MAX_DETECTION_TEXT_CHARS = 512
MAX_IMAGE_PIXELS = 64_000_000
MAX_REQUEST_LINE_CHARS = 65_536


class WorkerError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = str(message)[:500]


def _emit(payload: dict[str, Any], stream: TextIO | None = None) -> None:
    out = stream if stream is not None else sys.stdout
    out.write(json.dumps(payload, ensure_ascii=True, separators=(",", ":")) + "\n")
    out.flush()


def _message(error: BaseException) -> str:
    text = str(error).replace("\r", " ").replace("\n", " ").strip()
    return (f"{type(error).__name__}: {text}" if text else type(error).__name__)[:500]


def _fail(code: str, message: str, **extra: Any) -> None:
    payload: dict[str, Any] = {"ok": False, "code": code, "message": str(message)[:500]}
    payload.update(extra)
    _emit(payload)


class _ArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise ValueError(message)


def _parse_bounds_values(values: Any) -> tuple[int, int, int, int]:
    if isinstance(values, str):
        parts: list[Any] = [part.strip() for part in values.split(",")]
    elif isinstance(values, (list, tuple)):
        parts = list(values)
    else:
        raise ValueError("bounds must be [x,y,width,height] or x,y,width,height")
    if len(parts) != 4:
        raise ValueError("bounds must contain exactly four values")
    numbers: list[float] = []
    for part in parts:
        if isinstance(part, bool):
            raise ValueError("bounds values must be numbers, not booleans")
        value = float(part)
        if not math.isfinite(value):
            raise ValueError("bounds values must be finite")
        numbers.append(value)
    x, y, width, height = (int(round(value)) for value in numbers)
    if width < 1 or height < 1:
        raise ValueError("bounds width and height must be positive")
    if width > 32768 or height > 32768 or width * height > MAX_IMAGE_PIXELS:
        raise ValueError("bounds capture region is too large")
    return x, y, width, height


def _make_dpi_aware() -> None:
    """Use physical screen pixels for CopyFromScreen/ImageGrab on Windows."""

    if sys.platform != "win32":
        return
    try:
        import ctypes

        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)  # PROCESS_PER_MONITOR_DPI_AWARE
        except Exception:
            ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        # Capture will still be attempted; a locked/unsupported desktop produces
        # a closed OCR_CAPTURE_FAILED response below.
        pass


def _capture(bounds: tuple[int, int, int, int]):
    x, y, width, height = bounds
    _make_dpi_aware()
    from PIL import ImageGrab

    image = ImageGrab.grab(bbox=(x, y, x + width, y + height), all_screens=True)
    return image.convert("RGB")


def _load_image(path_text: str):
    path = Path(path_text).expanduser()
    if not path.is_file():
        raise FileNotFoundError(f"image file not found: {path}")
    from PIL import Image

    with Image.open(path) as opened:
        rgb = opened.convert("RGB")
        rgb.load()
    if rgb.width < 1 or rgb.height < 1:
        raise ValueError("image has zero dimensions")
    if rgb.width * rgb.height > MAX_IMAGE_PIXELS:
        raise ValueError("image is too large for bounded OCR")
    return rgb


def _prepare_engine(deps_text: str) -> tuple[Any, Any, float]:
    deps = Path(deps_text).expanduser()
    try:
        deps = deps.resolve()
    except OSError:
        pass
    if not deps.is_dir():
        raise WorkerError("OCR_DEPENDENCY_MISSING", f"isolated OCR dependency directory not found: {deps}")
    sys.path.insert(0, str(deps))
    try:
        with contextlib.redirect_stdout(sys.stderr):
            import numpy as np
            from PIL import Image  # noqa: F401  (ensures Pillow belongs to --deps)
            from rapidocr_onnxruntime import RapidOCR
    except ModuleNotFoundError as error:
        raise WorkerError(
            "OCR_DEPENDENCY_MISSING",
            f"isolated RapidOCR dependency import failed ({error.name}); install rapidocr-onnxruntime, Pillow and numpy into --deps",
        ) from error
    except Exception as error:
        raise WorkerError("OCR_DEPENDENCY_MISSING", _message(error)) from error
    load_started = time.perf_counter()
    try:
        with contextlib.redirect_stdout(sys.stderr):
            engine = RapidOCR()
        load_ms = (time.perf_counter() - load_started) * 1000.0
    except Exception as error:
        raise WorkerError("OCR_ENGINE_INIT_FAILED", _message(error)) from error
    return engine, np, load_ms


def _extract_detections(
    result: Any, width: int, height: int, max_detections: int
) -> list[dict[str, Any]]:
    detections: list[dict[str, Any]] = []
    for item in result or []:
        if len(detections) >= max_detections:
            break
        try:
            polygon, raw_text, raw_score = item[0], item[1], item[2]
            text = str(raw_text).strip()[:MAX_DETECTION_TEXT_CHARS]
            if not text:
                continue
            score = float(raw_score)
            xs = [float(point[0]) for point in polygon]
            ys = [float(point[1]) for point in polygon]
            if not xs or len(xs) != len(ys):
                continue
            values = [score, *xs, *ys]
            if any(not math.isfinite(value) for value in values):
                continue
            x0 = min(max(0.0, min(xs)), float(width))
            y0 = min(max(0.0, min(ys)), float(height))
            x1 = min(max(0.0, max(xs)), float(width))
            y1 = min(max(0.0, max(ys)), float(height))
            if x1 - x0 < 0.5 or y1 - y0 < 0.5:
                continue
            detections.append({
                "text": text,
                "score": round(min(1.0, max(0.0, score)), 6),
                "bbox": [round(x0, 3), round(y0, 3), round(x1, 3), round(y1, 3)],
            })
        except Exception:
            # One malformed recognizer row does not invalidate the rest.
            continue
    return detections


def _recognize(engine: Any, np: Any, image: Any, max_detections: int) -> tuple[list[dict[str, Any]], float]:
    width, height = image.size
    try:
        array = np.ascontiguousarray(np.asarray(image, dtype=np.uint8))
        ocr_started = time.perf_counter()
        with contextlib.redirect_stdout(sys.stderr):
            result, _engine_elapse = engine(array)
        ocr_ms = (time.perf_counter() - ocr_started) * 1000.0
    except Exception as error:
        raise WorkerError("OCR_INFERENCE_FAILED", _message(error)) from error
    return _extract_detections(result, width, height, max_detections), ocr_ms


def _read_source(
    *, image_path: str | None, bounds: tuple[int, int, int, int] | None
) -> tuple[Any, str, float | None]:
    if bounds is not None:
        try:
            capture_started = time.perf_counter()
            with contextlib.redirect_stdout(sys.stderr):
                image = _capture(bounds)
            capture_ms = (time.perf_counter() - capture_started) * 1000.0
            return image, "screen", capture_ms
        except Exception as error:
            raise WorkerError("OCR_CAPTURE_FAILED", _message(error)) from error
    assert image_path is not None
    try:
        return _load_image(image_path), "image", None
    except Exception as error:
        raise WorkerError("OCR_IMAGE_UNREADABLE", _message(error)) from error


def _run_one_shot(args: argparse.Namespace, max_detections: int, bounds: tuple[int, int, int, int] | None) -> int:
    started = time.perf_counter()
    try:
        engine, np, load_ms = _prepare_engine(args.deps)
        image, origin, capture_ms = _read_source(image_path=args.image, bounds=bounds)
        detections, ocr_ms = _recognize(engine, np, image, max_detections)
    except WorkerError as error:
        _fail(error.code, error.message)
        return 0
    _emit({
        "ok": True,
        "width": int(image.width),
        "height": int(image.height),
        "origin": origin,
        "detections": detections,
        "loadMs": round(load_ms, 3),
        "captureMs": round(capture_ms, 3) if capture_ms is not None else None,
        "ocrMs": round(ocr_ms, 3),
        "workerMs": round((time.perf_counter() - started) * 1000.0, 3),
    })
    return 0


def _run_server(deps_text: str) -> int:
    """Long-lived JSON-lines mode. fd 1 is reserved for protocol JSON."""

    protocol_out = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    try:
        os.dup2(2, 1)  # Any Python/C library stdout now lands on stderr, never protocol.
    except Exception:
        pass
    sys.stdout = sys.stderr

    def respond(payload: dict[str, Any]) -> bool:
        try:
            _emit(payload, protocol_out)
            return True
        except (BrokenPipeError, OSError):
            return False

    try:
        engine, np, load_ms = _prepare_engine(deps_text)
    except WorkerError as error:
        respond({
            "ok": False, "ready": False, "protocol": PROTOCOL_VERSION,
            "code": error.code, "message": error.message,
        })
        protocol_out.close()
        return 0
    except Exception as error:
        respond({
            "ok": False, "ready": False, "protocol": PROTOCOL_VERSION,
            "code": "OCR_ENGINE_INIT_FAILED", "message": _message(error),
        })
        protocol_out.close()
        return 0

    if not respond({
        "ok": True, "ready": True, "protocol": PROTOCOL_VERSION,
        "pid": os.getpid(), "loadMs": round(load_ms, 3),
    }):
        protocol_out.close()
        return 0

    load_reported = False
    try:
        for raw_line in sys.stdin:
            started = time.perf_counter()
            if len(raw_line) > MAX_REQUEST_LINE_CHARS + 2:
                if not respond({"id": None, "ok": False, "code": "OCR_INVALID_REQUEST", "message": "request line exceeds limit"}):
                    break
                continue
            line = raw_line.strip()
            if not line:
                continue
            try:
                request = json.loads(line)
                if not isinstance(request, dict):
                    raise ValueError("request must be a JSON object")
                rid = request.get("id")
                if isinstance(rid, bool) or not isinstance(rid, int) or rid < 1 or rid > 9_007_199_254_740_991:
                    raise ValueError("request id must be a positive integer")
            except Exception as error:
                if not respond({"id": None, "ok": False, "code": "OCR_INVALID_REQUEST", "message": _message(error)}):
                    break
                continue

            try:
                max_det = request.get("maxDetections", MAX_DETECTIONS_DEFAULT)
                if isinstance(max_det, bool) or not isinstance(max_det, int) or max_det < 1:
                    raise ValueError("maxDetections must be a positive integer")
                max_det = min(max_det, MAX_DETECTIONS_CAP)
                has_image = request.get("image") is not None
                has_bounds = request.get("bounds") is not None
                if has_image == has_bounds:
                    raise WorkerError("OCR_INVALID_REQUEST", "provide exactly one of image or bounds")
                image_path: str | None = None
                bounds: tuple[int, int, int, int] | None = None
                if has_image:
                    raw_image = request.get("image")
                    if not isinstance(raw_image, str) or not raw_image.strip():
                        raise WorkerError("OCR_INVALID_REQUEST", "image must be a non-empty string")
                    image_path = raw_image.strip()
                else:
                    try:
                        bounds = _parse_bounds_values(request.get("bounds"))
                    except Exception as error:
                        raise WorkerError("OCR_INVALID_REQUEST", _message(error)) from error

                image, origin, capture_ms = _read_source(image_path=image_path, bounds=bounds)
                detections, ocr_ms = _recognize(engine, np, image, max_det)
                reported = 0.0
                if not load_reported:
                    reported = round(load_ms, 3)
                    load_reported = True
                if not respond({
                    "id": rid,
                    "ok": True,
                    "width": int(image.width),
                    "height": int(image.height),
                    "origin": origin,
                    "detections": detections,
                    "loadMs": reported,
                    "captureMs": round(capture_ms, 3) if capture_ms is not None else None,
                    "ocrMs": round(ocr_ms, 3),
                    "workerMs": round((time.perf_counter() - started) * 1000.0, 3),
                }):
                    break
            except WorkerError as error:
                if not respond({"id": rid, "ok": False, "code": error.code, "message": error.message}):
                    break
            except Exception as error:
                if not respond({"id": rid, "ok": False, "code": "OCR_WORKER_ERROR", "message": _message(error)}):
                    break
    except (KeyboardInterrupt, BrokenPipeError):
        pass
    finally:
        try:
            protocol_out.close()
        except Exception:
            pass
    return 0


def run(argv: list[str] | None = None) -> int:
    parser = _ArgumentParser(prog="sky_ocr_worker.py", add_help=False)
    parser.add_argument("--deps", required=True)
    parser.add_argument("--server", action="store_true")
    parser.add_argument("--image")
    parser.add_argument("--bounds")
    parser.add_argument("--max-detections", type=int, default=MAX_DETECTIONS_DEFAULT)
    try:
        args = parser.parse_args(argv)
        if isinstance(args.max_detections, bool) or not isinstance(args.max_detections, int) or args.max_detections < 1:
            raise ValueError("--max-detections must be a positive integer")
        max_detections = min(args.max_detections, MAX_DETECTIONS_CAP)
        if args.server:
            if args.image is not None or args.bounds is not None:
                raise ValueError("--server is mutually exclusive with --image/--bounds")
            return _run_server(args.deps)
        if args.image is None and args.bounds is None:
            raise ValueError("one of --image or --bounds is required")
        bounds = _parse_bounds_values(args.bounds) if args.bounds is not None else None
    except Exception as error:
        _fail("OCR_INVALID_REQUEST", _message(error))
        return 0
    return _run_one_shot(args, max_detections, bounds)


def main() -> None:
    try:
        code = run(sys.argv[1:])
    except Exception as error:
        _fail("OCR_WORKER_ERROR", _message(error))
        code = 0
    raise SystemExit(code)


if __name__ == "__main__":
    main()

