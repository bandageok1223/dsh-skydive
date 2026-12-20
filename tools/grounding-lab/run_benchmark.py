#!/usr/bin/env python3
"""Reproducible grounding benchmark runner.

Default run:
  python tools/grounding-lab/run_benchmark.py

It deterministically renders out/dataset (64 screenshots, 768 target cases),
runs RapidOCR through the isolated Python 3.12 worker (if its --target deps are
present), runs the closed-set multi-scale NCC icon detector on CPU, and writes
out/report.json + out/summary.md.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

from benchmark import (
    DEFAULT_OUT_DIR,
    ICON_CONFIG,
    LAB_DIR,
    TEXT_MATCH_THRESHOLD,
    build_report,
    render_summary,
    resolve_ocr,
    run_icon_benchmark,
    run_text_benchmark,
    write_outputs,
)
from generator import generate_dataset


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR, help="output directory (default: tools/grounding-lab/out)")
    parser.add_argument("--dataset-dir", type=Path, default=None, help="dataset directory (default: <out>/dataset)")
    parser.add_argument("--split", choices=["eval", "dev"], default="eval")
    parser.add_argument("--seed", type=int, default=20261218)
    parser.add_argument("--limit", type=int, default=None, help="limit screenshots generated (smoke runs)")
    parser.add_argument("--skip-generate", action="store_true", help="reuse an existing manifest/images in --dataset-dir")
    parser.add_argument("--ocr", choices=["auto", "off"], default="auto")
    parser.add_argument("--ocr-python", default=None, help="Python 3.12+ interpreter with isolated RapidOCR deps")
    parser.add_argument("--ocr-deps", default=None, help="isolated pip --target dir (default: scratch/grounding-deps)")
    parser.add_argument("--text-threshold", type=float, default=TEXT_MATCH_THRESHOLD)
    parser.add_argument("--icon-threshold", type=float, default=ICON_CONFIG.threshold)
    parser.add_argument("--icon-threads", type=int, default=ICON_CONFIG.threads)
    parser.add_argument("--calibration-json", type=Path, default=None)
    return parser.parse_args()


def main() -> int:
    args = _parse_args()
    started = time.perf_counter()
    out_dir = args.out.resolve()
    dataset_dir = (args.dataset_dir or (out_dir / "dataset")).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    diagnostics_dir = out_dir / "diagnostics"
    diagnostics_dir.mkdir(parents=True, exist_ok=True)

    if args.skip_generate:
        manifest_path = dataset_dir / "manifest.json"
        if not manifest_path.is_file():
            raise FileNotFoundError(f"--skip-generate requested but manifest missing: {manifest_path}")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    else:
        manifest = generate_dataset(dataset_dir, seed=args.seed, split=args.split, limit=args.limit)
        manifest_path = dataset_dir / "manifest.json"
    shutil.copyfile(manifest_path, out_dir / "manifest.json")

    icon_config = replace(ICON_CONFIG, threshold=float(args.icon_threshold), threads=int(args.icon_threads))
    text_threshold = float(args.text_threshold)

    ocr_status, ocr_client = resolve_ocr(
        args.ocr, python_exe=args.ocr_python, deps_dir=args.ocr_deps
    )
    text_cases: list[dict[str, Any]] = []
    text_records: list[dict[str, Any]] = []
    text_worker_info: dict[str, Any] | None = None
    text_runtime: dict[str, Any] | None = None
    try:
        if ocr_client is not None:
            text_worker_info = dict(ocr_client.ready)
            text_cases, text_records, text_runtime = run_text_benchmark(
                manifest, dataset_dir, ocr_client, threshold=text_threshold,
                diagnostics_path=diagnostics_dir / "ocr_detections.json",
            )
            print(
                f"[ocr] images={len(text_records)} cases={len(text_cases)} "
                f"mean_image_ms={text_runtime.get('mean_image_ms', 'N/A')} "
                f"init_ms={text_worker_info.get('init_ms')}",
                flush=True,
            )
        else:
            (diagnostics_dir / "ocr_detections.json").write_text(
                json.dumps({"status": "N/A", "reason": ocr_status.get("reason")}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            print(f"[ocr] N/A: {ocr_status.get('reason')}", flush=True)
    finally:
        if ocr_client is not None:
            ocr_client.close()

    icon_cases, icon_records, icon_runtime = run_icon_benchmark(
        manifest, dataset_dir, config=icon_config,
        diagnostics_path=diagnostics_dir / "icon_detections.json",
    )
    print(
        f"[icon] images={len(icon_records)} cases={len(icon_cases)} "
        f"init_ms={icon_runtime['init_ms']} warmup_ms={icon_runtime['warmup_ms']}",
        flush=True,
    )

    cases = text_cases + icon_cases

    calibration: dict[str, Any] | None = None
    calibration_path = args.calibration_json
    if calibration_path is None and args.split == "eval":
        candidate = LAB_DIR / "out" / "calibration.json"
        if candidate.is_file():
            calibration_path = candidate
    if calibration_path is not None and calibration_path.is_file():
        calibration = json.loads(calibration_path.read_text(encoding="utf-8"))

    planned_counts = {
        "screenshot_count": int(manifest.get("screenshot_count", 0)),
        "target_count": int(manifest.get("target_count", 0)),
        "text_target_count": int(manifest.get("text_target_count", 0)),
        "icon_target_count": int(manifest.get("icon_target_count", 0)),
    }
    report = build_report(
        manifest=manifest,
        manifest_path=out_dir / "manifest.json",
        dataset_dir=dataset_dir,
        cases=cases,
        text_image_records=text_records,
        icon_image_records=icon_records,
        ocr_status=ocr_status,
        text_worker_info=text_worker_info,
        text_runtime=text_runtime,
        icon_runtime=icon_runtime,
        text_threshold=text_threshold,
        icon_config=icon_config,
        calibration=calibration,
        planned_counts=planned_counts,
        diagnostics_dir=diagnostics_dir,
        out_dir=out_dir,
    )
    report["runtime_total_s"] = round(time.perf_counter() - started, 3)
    write_outputs(
        report, out_dir,
        image_latency_by_backend={"text": text_records, "icon": icon_records},
    )

    m = report["metrics"]
    print(
        "[done] planned={planned} measured={measured} text_iou50={ta} icon_iou50={ia} "
        "report={report} summary={summary}".format(
            planned=report["counts"]["planned_cases"],
            measured=report["counts"]["measured_cases"],
            ta=m["by_kind"]["text"].get("iou50_accuracy"),
            ia=m["by_kind"]["icon"].get("iou50_accuracy"),
            report=str(out_dir / "report.json"),
            summary=str(out_dir / "summary.md"),
        ),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
