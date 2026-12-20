"""Persistent JSON-lines RapidOCR worker (runs in isolated Python 3.12 deps).

The main benchmark (Python 3.14) launches this file with a Python 3.12
interpreter whose sys.path is pointed only at the isolated target directory.
The worker keeps the ONNX sessions loaded between images; startup is reported
separately and excluded from per-image latency.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.metadata
import json
import platform
import sys
import time
from pathlib import Path
from typing import Any


def _send(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--deps", type=Path, required=True)
    args = parser.parse_args()
    deps = args.deps.resolve()
    sys.path.insert(0, str(deps))
    import numpy as np
    import PIL
    import onnxruntime
    from PIL import Image

    with contextlib.redirect_stdout(sys.stderr):
        from rapidocr_onnxruntime import RapidOCR

        t0 = time.perf_counter()
        engine = RapidOCR()
        init_ms = (time.perf_counter() - t0) * 1000.0

    def version_of(name: str) -> str | None:
        try:
            return importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            return None

    _send({
        "ready": True,
        "backend": "rapidocr_onnxruntime",
        "package_version": version_of("rapidocr-onnxruntime"),
        "onnxruntime_version": onnxruntime.__version__,
        "numpy_version": np.__version__,
        "pillow_version": PIL.__version__,
        "python_version": platform.python_version(),
        "python_executable": sys.executable,
        "deps": str(deps),
        "init_ms": round(init_ms, 3),
    })

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            cmd = req.get("cmd")
            if cmd == "quit":
                _send({"ok": True, "bye": True})
                break
            if cmd == "warmup":
                w, h = 640, 240
                arr = np.zeros((h, w, 3), dtype=np.uint8)
                arr[:, :, 0] = np.linspace(20, 235, w, dtype=np.uint8)[None, :]
                arr[:, :, 1] = 180
                arr[:, :, 2] = 90
                arr[60:115, 30:610] = 255
                arr[80:96, 50:300] = 20
                arr[120:134, 50:400] = 20
                t0 = time.perf_counter()
                result, _engine_elapse = engine(arr)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                _send({"ok": True, "elapsed_ms": round(elapsed_ms, 3), "n_detections": len(result or [])})
                continue
            if cmd != "detect":
                _send({"ok": False, "error": f"unknown command: {cmd!r}"})
                continue
            path = Path(req["path"])
            with Image.open(path) as im:
                arr = np.asarray(im.convert("RGB"))
            t0 = time.perf_counter()
            result, _engine_elapse = engine(arr)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            detections: list[dict[str, Any]] = []
            for item in result or []:
                polygon, text, score = item[0], str(item[1]), float(item[2])
                xs = [float(p[0]) for p in polygon]
                ys = [float(p[1]) for p in polygon]
                detections.append({
                    "text": text,
                    "score": round(score, 6),
                    "bbox_xyxy": [round(min(xs), 3), round(min(ys), 3), round(max(xs), 3), round(max(ys), 3)],
                    "polygon": [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in polygon],
                })
            _send({
                "ok": True,
                "elapsed_ms": round(elapsed_ms, 3),
                "detections": detections,
            })
        except Exception as exc:  # keep protocol alive and make failures explicit
            _send({"ok": False, "error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    main()

