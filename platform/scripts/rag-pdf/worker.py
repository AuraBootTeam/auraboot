#!/usr/bin/env python3
"""Offline page analysis. The only input is a directory of numbered, locally rendered PNGs."""
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

import cv2
import numpy as np
import rapid_layout
import rapid_table
from rapid_layout import RapidLayout
from rapid_table import RapidTable
from rapidocr_onnxruntime import RapidOCR


class Matrix(HTMLParser):
    """The model sees opaque OCR IDs, never markup from an untrusted document."""

    def __init__(self, words):
        super().__init__()
        self.words = words
        self.rows = []
        self.cells = {}
        self.y = -1
        self.active = False

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.y += 1
            self.x = 0
        if tag in ("td", "th") and self.y >= 0:
            while (self.y, self.x) in self.cells:
                self.x += 1
            spans = dict(attrs)
            self.span = [int(spans.get(k, 1)) for k in ("rowspan", "colspan")]
            if any(n < 1 or n > 128 for n in self.span):
                raise ValueError("invalid span")
            self.values = []
            self.active = True

    def handle_data(self, value):
        if self.active:
            self.values.extend(self.words[int(i)] for i in re.findall(r"@(\d+)@", value))

    def handle_endtag(self, tag):
        if not self.active or tag not in ("td", "th"):
            return
        self.active = False
        h, w = self.span
        if self.y + h > 256 or self.x + w > 48:
            raise ValueError("oversized grid")
        for dy in range(h):
            for dx in range(w):
                # Keep covered slots, never broadcast a measurement into another row.
                self.cells[self.y + dy, self.x + dx] = "" if dx or dy else " ".join(self.values)
        self.x += w

    def grid(self):
        width = max((x + 1 for _, x in self.cells), default=0)
        return [[self.cells.get((y, x), "") for x in range(width)] for y in range(self.y + 1)]


def lines(words):
    rows = []
    for box, word, _ in sorted(words, key=lambda w: np.mean(w[0], axis=0)[1]):
        points = np.asarray(box)
        x, y = points.mean(axis=0)
        if not rows or abs(y - rows[-1][0]) > max(4, np.ptp(points[:, 1]) * 0.45):
            rows.append((y, []))
        rows[-1][1].append((x, word))
    return "\n".join("  ".join(w for _, w in sorted(row)) for _, row in rows)


def analyze(image, layout, table, ocr):
    boxes, scores, labels, _ = layout(image)
    words, _ = ocr(image, use_cls=False)
    if not words:
        return None
    regions = [box for box, label in zip(boxes, labels) if label.lower() == "table"]
    height, width = image.shape[:2]
    grids = []
    for region in (regions or [(0, 0, width, height)])[:6]:
        x, y, right, bottom = map(int, region)
        x, y = max(0, x - 5), max(0, y - 5)
        crop = image[y:bottom + 5, x:right + 5]
        ids, values = [], []
        for box, value, score in words:
            a, b = np.mean(box, axis=0)
            if x <= a <= right + 5 and y <= b <= bottom + 5:
                ids.append(((np.asarray(box) - [x, y]).tolist(), f"@{len(values)}@", score))
                values.append(value if score >= 0.9 and len(value) <= 100 else "")
        if len(ids) < 4 or min(crop.shape[:2]) < 24:
            continue
        try:
            matrix = Matrix(values)
            matrix.feed(table(crop, ids)[0])
            grid = matrix.grid()
            if len(grid) >= 2 and len(grid[0]) >= 2:
                grids.append(grid)
        except (ValueError, IndexError, cv2.error):
            continue
    return dict(text=lines([w for w in words if w[2] >= 0.65]),
                confidence=float(np.mean([w[2] for w in words])), regions=len(regions), tables=grids)


def main(directory):
    cv2.setNumThreads(1)
    paths = [Path(rapid_layout.__file__).parent / "models/layout_cdla.onnx",
             Path(rapid_table.__file__).parent / "models/slanet-plus.onnx"]
    if not all(p.is_file() for p in paths):
        raise FileNotFoundError("Install the pinned wheels containing both local ONNX files")
    layout = RapidLayout(model_path=str(paths[0]), conf_thres=0.35)
    table = RapidTable()
    ocr = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    for path in sorted(directory.glob("*.png"))[:6]:
        result = analyze(cv2.imread(str(path)), layout, table, ocr)
        if result:
            path.with_suffix(".json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
