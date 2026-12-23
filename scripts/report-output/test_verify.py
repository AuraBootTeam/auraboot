from collections import Counter
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import openpyxl
import verify


class AcceptanceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "source.pdf"
        self.source.write_bytes(b"original")
        self.desktop = self.root / "desktop.pdf"
        self.desktop.write_bytes(b"desktop")
        self.book = self.root / "sample.xlsx"
        wb = openpyxl.Workbook()
        sheet = wb.active
        sheet.print_area = "A1:B3"
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.fitToWidth = sheet.page_setup.fitToHeight = 1
        wb.save(self.book)
        wb.close()

    def compare(self, **change):
        page = dict(
            tokens=Counter(["125.35", "125.35"]),
            fonts=["NotoSansSC-Regular"],
            embedded=True,
            paperMm=[210, 297],
            textInsetsMm=[10] * 4,
            medianTextHeightMm=3,
        )
        with patch.object(
            verify, "describe", side_effect=[[page], [dict(page, **change)]]
        ):
            return verify.verify_pair(self.book, self.source, self.desktop, 1)["pages"][
                0
            ]

    def test_match(self):
        self.assertEqual([], self.compare()["issues"])

    def test_substitution(self):
        self.assertIn(
            "font substitution or embedding", self.compare(fonts=["Arial"])["issues"]
        )

    def test_clip_repeated_value(self):
        result = self.compare(tokens=Counter(["125.35", "####"]))
        self.assertIn("content or clipping", result["issues"])
        self.assertEqual({"125.35": 1}, result["missing"])

    def test_wrong_paper(self):
        self.assertEqual(
            ["paper size", "orientation"], self.compare(paperMm=[297, 210])["issues"]
        )

    def test_source_copy(self):
        self.desktop.write_bytes(self.source.read_bytes())
        with self.assertRaisesRegex(ValueError, "duplicates"):
            self.compare()

    def test_missing_cross(self):
        def blank(*args):
            verify.Image.new("L", (2100, 2970), 255).save(args[-1].with_suffix(".pgm"))

        with (
            patch.object(verify, "run", blank),
            self.assertRaisesRegex(ValueError, "Missing cross"),
        ):
            verify.calibration(self.root / "portrait.pdf")
