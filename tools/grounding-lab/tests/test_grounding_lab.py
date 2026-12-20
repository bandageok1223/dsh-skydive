from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

LAB_DIR = Path(__file__).resolve().parents[1]
if str(LAB_DIR) not in sys.path:
    sys.path.insert(0, str(LAB_DIR))

from benchmark import (  # noqa: E402
    _make_case,
    resolve_ocr,
    summarize_cases,
)
from generator import generate_dataset, render_scene  # noqa: E402
from icon_backend import (  # noqa: E402
    IconDetectorConfig,
    TemplateIconDetector,
    select_icon_detection,
)
from icons import ALL_ICONS, DISTRACTOR_ICONS, TARGET_ICONS, render_icon_mask  # noqa: E402
from text_backend import (  # noqa: E402
    bbox_iou,
    center_hit,
    normalize_text,
    select_text_detection,
    text_similarity,
)


def _scene(**overrides):
    kwargs = dict(
        split="dev", index=7, theme="light", scale=1.0, language="zh",
        quality="clean", position_name="top_left", pos_x=24, pos_y=20,
        seed=20260217,
    )
    kwargs.update(overrides)
    return render_scene(**kwargs)


class IconGeometryTests(unittest.TestCase):
    def test_all_icons_have_coverage_and_are_distinct(self):
        self.assertEqual(len(ALL_ICONS), 8)
        masks = {}
        for name in ALL_ICONS:
            mask = render_icon_mask(name, 64, ss=3)
            self.assertEqual(mask.mode, "L")
            self.assertEqual(mask.size, (64, 64))
            arr = np.asarray(mask)
            self.assertGreater((arr > 128).mean(), 0.08, name)
            self.assertLess((arr > 128).mean(), 0.80, name)
            self.assertIsNotNone(mask.getbbox())
            masks[name] = arr.astype(np.float32) / 255.0
        pairs = (
            ("heart_filled", "heart_outline"),
            ("smile", "neutral_face"),
            ("gear", "sun"),
            ("magnifier", "magnifier_plus"),
        )
        for a, b in pairs:
            mad = float(np.abs(masks[a] - masks[b]).mean())
            self.assertGreater(mad, 0.02, f"{a} vs {b} should be visually distinct")

    def test_alpha_mask_scales(self):
        small = render_icon_mask("gear", 20, ss=3)
        large = render_icon_mask("gear", 40, ss=3)
        self.assertEqual(small.size, (20, 20))
        self.assertEqual(large.size, (40, 40))
        bb_s = small.getbbox()
        bb_l = large.getbbox()
        self.assertIsNotNone(bb_s)
        self.assertIsNotNone(bb_l)
        ratio = (bb_l[2] - bb_l[0]) / (bb_s[2] - bb_s[0])
        self.assertAlmostEqual(ratio, 2.0, delta=0.12)


class GeneratorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clean_img, cls.clean = _scene(scale=1.0, language="zh", theme="light", quality="clean")
        cls.big_img, cls.big = _scene(scale=2.0, language="zh", theme="light", quality="clean")
        cls.dark_img, cls.dark = _scene(
            index=8, scale=1.5, language="en", theme="dark", quality="occluded",
            position_name="bottom_right", pos_x=176, pos_y=140,
        )

    def test_scene_metadata_and_desktop_margin(self):
        s = self.clean
        self.assertEqual((s["width"], s["height"]), (1000, 660))
        self.assertEqual(s["theme"], "light")
        self.assertEqual(s["language"], "zh")
        self.assertEqual(s["quality"], "clean")
        targets = s["targets"]
        self.assertEqual(len(targets), 12)
        text_targets = [t for t in targets if t["kind"] == "text"]
        icon_targets = [t for t in targets if t["kind"] == "icon"]
        self.assertEqual(len(text_targets), 8)
        self.assertEqual(len(icon_targets), 4)
        self.assertEqual([t["icon_class"] for t in icon_targets], list(TARGET_ICONS))
        self.assertEqual([d["icon_class"] for d in s["icon_distractors"]], list(DISTRACTOR_ICONS))
        self.assertEqual(len({t["id"] for t in targets}), 12)

        wx0, wy0, wx1, wy1 = s["window_bbox_xyxy"]
        self.assertGreater(wx0, 0)
        self.assertGreater(wy0, 0)
        self.assertLess(wx1, s["width"])
        self.assertLess(wy1, s["height"])
        for t in targets:
            x0, y0, x1, y1 = t["bbox_xyxy"]
            self.assertGreaterEqual(x0, wx0 - 0.01)
            self.assertGreaterEqual(y0, wy0 - 0.01)
            self.assertLessEqual(x1, wx1 + 0.01)
            self.assertLessEqual(y1, wy1 + 0.01)
            self.assertGreater(x1, x0)
            self.assertGreater(y1, y0)
            self.assertEqual(len(t["similar_distractors"]), 1)
            self.assertNotEqual(t["id"], t["similar_distractors"][0]["id"])
            self.assertFalse(t["occluded"])
        texts = [t["query"] for t in text_targets]
        self.assertIn("保存更改", texts)
        self.assertIn("保存草稿", texts)
        self.assertIn("新建任务", texts)
        self.assertIn("完成设计评审", texts)
        self.assertIn("查看全部", texts)
        # Desktop wallpaper exists outside the window and is non-flat.
        arr = np.asarray(self.clean_img)
        border = arr[: max(4, int(wy0) - 2), :, :]
        self.assertGreater(float(border.std()), 3.0)

    def test_synchronous_scaling_of_text_icons_rectangles(self):
        small, big = self.clean, self.big
        self.assertEqual((big["width"], big["height"]), (2000, 1320))
        for a, b in zip(small["window_bbox_xyxy"], big["window_bbox_xyxy"]):
            self.assertAlmostEqual(b, a * 2.0, delta=1.5)
        small_icons = [t for t in small["targets"] if t["kind"] == "icon"]
        big_icons = [t for t in big["targets"] if t["kind"] == "icon"]
        for a, b in zip(small_icons, big_icons):
            aw = a["bbox_xyxy"][2] - a["bbox_xyxy"][0]
            bw = b["bbox_xyxy"][2] - b["bbox_xyxy"][0]
            self.assertAlmostEqual(bw, aw * 2.0, delta=0.6)
        small_text = {t["key"]: t for t in small["targets"] if t["kind"] == "text"}
        big_text = {t["key"]: t for t in big["targets"] if t["kind"] == "text"}
        for key in small_text:
            a = small_text[key]["bbox_xyxy"]
            b = big_text[key]["bbox_xyxy"]
            self.assertAlmostEqual((b[2] - b[0]) / (a[2] - a[0]), 2.0, delta=0.10, msg=key)
            # Tiny glyph heights are integer-rounded at 1x, so allow 1-2 px of
            # raster quantization when comparing final bbox heights.
            self.assertAlmostEqual((b[3] - b[1]) / (a[3] - a[1]), 2.0, delta=0.28, msg=key)
            ca, cb = small_text[key]["container_bbox_xyxy"], big_text[key]["container_bbox_xyxy"]
            self.assertAlmostEqual((cb[2] - cb[0]) / (ca[2] - ca[0]), 2.0, delta=0.02, msg=key)

    def test_dark_occluded_scene(self):
        s = self.dark
        self.assertEqual((s["width"], s["height"]), (1500, 990))
        self.assertEqual(s["theme"], "dark")
        self.assertEqual(s["language"], "en")
        self.assertEqual(s["quality"], "occluded")
        texts = [t["query"] for t in s["targets"] if t["kind"] == "text"]
        self.assertIn("Save changes", texts)
        self.assertIn("Finish design audit", texts)
        occluded = [t for t in s["targets"] if t["occluded"]]
        self.assertEqual(len(occluded), 2)
        self.assertEqual({t["kind"] for t in occluded}, {"text", "icon"})
        for t in occluded:
            self.assertIsNotNone(t["occlusion_bbox_xyxy"])
            self.assertGreater(t["occlusion_covered_fraction"], 0.15)
            self.assertLess(t["occlusion_covered_fraction"], 0.45)
        arr = np.asarray(self.dark_img)
        self.assertLess(arr.mean(), 110.0)

    def test_quality_distortions_change_pixels(self):
        base, _ = _scene(index=9, scale=1.0, language="en", quality="clean")
        low, _ = _scene(index=9, scale=1.0, language="en", quality="low_contrast")
        noisy, _ = _scene(index=9, scale=1.0, language="en", quality="noisy_blur")
        a = np.asarray(base, dtype=np.float32)
        b = np.asarray(low, dtype=np.float32)
        c = np.asarray(noisy, dtype=np.float32)
        self.assertLess(float(b.std()), float(a.std()) * 0.82)
        self.assertGreater(float(np.abs(c - a).mean()), 2.0)
        self.assertEqual(base.size, noisy.size)

    def test_manifest_is_deterministic_and_valid(self):
        with tempfile.TemporaryDirectory() as tmp:
            d1, d2 = Path(tmp) / "one", Path(tmp) / "two"
            m1 = generate_dataset(d1, seed=777, split="dev", limit=2)
            m2 = generate_dataset(d2, seed=777, split="dev", limit=2)
            self.assertEqual(m1, m2)
            self.assertEqual(m1["screenshot_count"], 2)
            self.assertEqual(m1["target_count"], 24)
            self.assertTrue((d1 / "manifest.json").is_file())
            for s in m1["screenshots"]:
                p1, p2 = d1 / s["file"], d2 / s["file"]
                self.assertTrue(p1.is_file())
                self.assertEqual(
                    hashlib.sha256(p1.read_bytes()).hexdigest(),
                    hashlib.sha256(p2.read_bytes()).hexdigest(),
                )
                with Image.open(p1) as im:
                    self.assertEqual(im.size, (s["width"], s["height"]))


class TextAndGeometryTests(unittest.TestCase):
    def test_normalization_and_similarity(self):
        self.assertEqual(normalize_text(" Save  changes! "), "savechanges")
        self.assertEqual(normalize_text("保存 更改。"), "保存更改")
        self.assertAlmostEqual(text_similarity("Save changes", "savechanges"), 1.0)
        self.assertGreater(text_similarity("保存更改", "保存更改"), 0.99)
        self.assertLess(text_similarity("保存更改", "保存草稿"), 0.62)
        self.assertLess(text_similarity("View all", "View details"), 0.75)
        self.assertLess(text_similarity("Finish design review", "Finish design audit"), 0.75)
        self.assertGreater(text_similarity("Finish design review", "Finish design revew"), 0.90)

    def test_select_text_detection_rules(self):
        dets = [
            {"text": "Save draft", "score": 0.99, "bbox_xyxy": [200, 0, 280, 20]},
            {"text": "Save  changes", "score": 0.95, "bbox_xyxy": [10, 0, 100, 20]},
            {"text": "Viewdetails", "score": 0.98, "bbox_xyxy": [300, 0, 380, 20]},
        ]
        picked = select_text_detection(dets, "Save changes", threshold=0.62)
        self.assertIsNotNone(picked)
        self.assertEqual(picked["bbox_xyxy"], [10, 0, 100, 20])
        self.assertEqual(picked["similarity"], 1.0)
        self.assertIsNone(select_text_detection(dets, "新建任务", threshold=0.62))
        # A near-complete spelling variant clears a relaxed threshold; exact target still wins.
        high = [{"text": "Save change", "score": 0.99, "bbox_xyxy": [1, 2, 30, 40]}]
        picked = select_text_detection(high, "Save changes", threshold=0.75)
        self.assertIsNotNone(picked)
        self.assertLess(picked["similarity"], 1.0)
        self.assertIsNone(select_text_detection(high, "Save changes", threshold=0.999))
        # Similar-pair distractor below the calibrated threshold is abstained rather than selected.
        similar_only = [{"text": "Finish design audit", "score": 0.99, "bbox_xyxy": [1, 2, 30, 40]}]
        self.assertIsNone(select_text_detection(similar_only, "Finish design review", threshold=0.75))

    def test_geometry(self):
        self.assertAlmostEqual(bbox_iou([0, 0, 10, 10], [0, 0, 10, 10]), 1.0)
        self.assertAlmostEqual(bbox_iou([0, 0, 10, 10], [5, 0, 15, 10]), 1.0 / 3.0)
        self.assertEqual(bbox_iou([0, 0, 10, 10], [20, 20, 30, 30]), 0.0)
        self.assertTrue(center_hit([0, 0, 10, 10], [4, 4, 10, 10]))
        self.assertFalse(center_hit([0, 0, 10, 10], [6, 6, 12, 12]))

    def test_case_metrics_and_na(self):
        scene = {
            "id": "unit_0", "theme": "light", "scale": 1.0, "scale_percent": 100,
            "language": "en", "quality": "clean", "position": "top_left",
        }
        target = {
            "id": "icon:heart_filled", "kind": "icon", "query": "heart",
            "icon_class": "heart_filled", "bbox_xyxy": [0.0, 0.0, 100.0, 100.0],
            "similar_distractors": [
                {"id": "icon:heart_outline", "label": "heart_outline", "bbox_xyxy": [200.0, 0.0, 300.0, 100.0]}
            ],
        }
        tp = _make_case(
            scene, target, backend="icon",
            selected={"bbox_xyxy": [0, 0, 100, 100], "score": 0.99, "label": "heart_filled"},
            inference_ms=10.0, selection_ms=0.1, n_targets_in_pass=4,
        )
        wrong = _make_case(
            scene, target, backend="icon",
            selected={"bbox_xyxy": [200, 0, 300, 100], "score": 0.9, "label": "heart_filled"},
            inference_ms=10.0, selection_ms=0.1, n_targets_in_pass=4,
        )
        miss = _make_case(
            scene, target, backend="icon", selected=None,
            inference_ms=10.0, selection_ms=0.1, n_targets_in_pass=4,
        )
        self.assertTrue(tp["tp"] and not tp["fp"] and not tp["fn"] and tp["center_hit"])
        self.assertTrue(wrong["fp"] and wrong["fn"] and wrong["wrong_distractor_selection"])
        self.assertTrue(wrong["wrong_distractor_center_selection"])
        self.assertTrue(miss["fn"] and miss["no_selection"] and not miss["fp"])
        s = summarize_cases([tp, wrong, miss])
        self.assertEqual(s["status"], "measured")
        self.assertEqual((s["n"], s["tp"], s["fn"], s["fp"]), (3, 1, 2, 1))
        self.assertEqual(s["wrong_distractor_count"], 1)
        self.assertAlmostEqual(s["iou50_accuracy"], 1 / 3, places=6)
        self.assertAlmostEqual(s["center_hit_rate"], 1 / 3, places=6)
        self.assertAlmostEqual(tp["amortized_latency_ms"], 2.6, places=3)
        empty = summarize_cases([])
        self.assertEqual(empty["status"], "N/A")
        self.assertIsNone(empty["iou50_accuracy"])
        self.assertIsNone(empty["latency_ms_mean"])

    def test_ocr_off_is_explicit_na(self):
        status, client = resolve_ocr("off", python_exe=None, deps_dir=None)
        self.assertFalse(status["available"])
        self.assertEqual(status["status"], "N/A")
        self.assertIsNone(client)


class IconDetectorIntegrationTests(unittest.TestCase):
    def test_clean_scene_icon_targets_located_with_similar_distractors(self):
        img, scene = _scene(scale=1.0, language="en", theme="light", quality="clean")
        detector = TemplateIconDetector(IconDetectorConfig(threshold=0.60, threads=4))
        detections = detector.detect_array(np.asarray(img))
        self.assertGreater(len(detections), 0)
        for target in (t for t in scene["targets"] if t["kind"] == "icon"):
            selected = select_icon_detection(detections, target["icon_class"], 0.60)
            self.assertIsNotNone(selected, target["icon_class"])
            self.assertGreaterEqual(bbox_iou(selected["bbox_xyxy"], target["bbox_xyxy"]), 0.8)
        # Similar distractors are also present and recognizable as their own classes.
        detected_labels = {d["label"] for d in detections}
        for d in scene["icon_distractors"]:
            self.assertIn(d["icon_class"], detected_labels)


if __name__ == "__main__":
    unittest.main()
