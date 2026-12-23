"""Offline acceptance for the sealed A03 and R12 fixtures. Never prints to a device."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import shutil
from statistics import median
import subprocess
import tempfile
import warnings
import xml.etree.ElementTree as ET

import openpyxl
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
FONTS = ROOT / "platform/src/main/resources/fonts/report"
SAMPLES = {"block": 2, "cellgrid": 3, "operations": 10}
MM = 25.4 / 72


def run(*args):
    return subprocess.check_output(list(map(str, args)), timeout=120).decode()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def describe(path):
    data = ET.fromstring(run("pdftotext", "-bbox", path, "-"))
    pages = data.findall(".//{*}page")
    texts = run("pdftotext", "-layout", path, "-").rstrip().split("\f")
    require(len(pages) == len(texts), f"{path}: inconsistent page count")
    for n, (page, text) in enumerate(zip(pages, texts), 1):
        words = page.findall("{*}word")
        require(words, f"{path}, page {n}: missing text layer")
        width, height = (float(page.get(key)) * MM for key in ("width", "height"))
        x, y, right, bottom = zip(
            *[
                [float(w.get(k)) * MM for k in ("xMin", "yMin", "xMax", "yMax")]
                for w in words
            ]
        )
        fonts = run("pdffonts", "-f", n, "-l", n, path).splitlines()[2:]
        yield {
            "page": n,
            "paperMm": [round(width, 2), round(height, 2)],
            "textInsetsMm": [
                round(v, 2)
                for v in (min(x), min(y), width - max(right), height - max(bottom))
            ],
            "medianTextHeightMm": round(median(b - a for a, b in zip(y, bottom)), 3),
            "fonts": sorted({line.split()[0].split("+")[-1] for line in fonts}),
            "embedded": bool(fonts)
            and all(line.split()[-5] == "yes" for line in fonts),
            "tokens": Counter(text.split()),
        }


def verify_pair(workbook, source, reprint, count):
    require(digest(source) != digest(reprint), "Reprint duplicates the source PDF")
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        book = openpyxl.load_workbook(workbook, data_only=True)
    require("Normal" in book.named_styles, "Missing Normal style")
    original, actual = list(describe(source)), list(describe(reprint))
    require(
        len(book.worksheets) == len(original) == len(actual) == count,
        f"{workbook}: page count",
    )
    checks = []
    for sheet, sealed, printed in zip(book.worksheets, original, actual):
        setup = sheet.page_setup
        margins = sheet.page_margins
        expected = sealed.pop("tokens")
        observed = printed.pop("tokens")
        issues = []
        if expected != observed or any(
            re.fullmatch(r"#{3,}", token) for token in observed
        ):
            issues.append("content or clipping")
        if any(
            abs(a - b) > 0.25 for a, b in zip(sealed["paperMm"], printed["paperMm"])
        ):
            issues.append("paper size")
        if (
            not sheet.print_area
            or not sheet.sheet_properties.pageSetUpPr.fitToPage
            or (setup.fitToWidth, setup.fitToHeight) != (1, 1)
        ):
            issues.append("print area or scaling")
        if (setup.orientation == "landscape") != (
            printed["paperMm"][0] > printed["paperMm"][1]
        ):
            issues.append("orientation")
        if min(printed["textInsetsMm"]) < 0:
            issues.append("out of bounds")
        if (
            not sealed["embedded"]
            or not printed["embedded"]
            or printed["fonts"] != sealed["fonts"]
            or set(sealed["fonts"]) - {"NotoSansSC-Bold", "NotoSansSC-Regular"}
        ):
            issues.append("font substitution or embedding")
        checks.append(
            {
                "reference": sealed,
                "desktop": printed,
                "issues": issues,
                "missing": dict(expected - observed),
                "unexpected": dict(observed - expected),
                "printArea": str(sheet.print_area),
                "fitPages": [setup.fitToWidth, setup.fitToHeight],
                "marginsMm": [
                    round(getattr(margins, side) * 25.4, 2)
                    for side in ("left", "top", "right", "bottom")
                ],
                "textHeightRatio": round(
                    printed["medianTextHeightMm"] / sealed["medianTextHeightMm"], 3
                ),
            }
        )
    book.close()
    return {
        "sha256": {
            k: digest(v)
            for k, v in [
                ("workbook", workbook),
                ("sealed", source),
                ("reprint", reprint),
            ]
        },
        "pages": checks,
    }


def calibration(path):
    # 254 dpi = 10 pixels per mm. This measures only the digital artwork.
    width, height = (210, 297) if path.stem == "portrait" else (297, 210)
    with tempfile.TemporaryDirectory() as temp:
        prefix = Path(temp) / "sheet"
        run("pdftoppm", "-r", 254, "-singlefile", "-gray", path, prefix)
        with Image.open(prefix.with_suffix(".pgm")) as image:
            require(
                abs(image.width - width * 10) <= 1
                and abs(image.height - height * 10) <= 1,
                "Not A4",
            )
            offsets = []
            for x in (20, width - 20):
                for y in (20, height - 20):
                    x0, y0 = x * 10, y * 10
                    ink = image.crop((x0 - 60, y0 - 60, x0 + 60, y0 + 60)).point(
                        lambda v: 255 if v < 128 else 0
                    )
                    box = ink.getbbox()
                    require(
                        box and all(76 <= box[i + 2] - box[i] <= 84 for i in (0, 1)),
                        "Missing cross",
                    )
                    offsets.append([(box[i] + box[i + 2] - 120) / 20 for i in (0, 1)])
            require(
                max(abs(v) for point in offsets for v in point) <= 0.25,
                "Digital cross displaced",
            )
            return {
                "sha256": digest(path),
                "crossOffsetsMm": offsets,
                "physical": "not measured",
            }


def collect(results, bundle):
    """Reject ambiguous run directories instead of choosing the last matching file."""
    bundle.mkdir(parents=True, exist_ok=False)

    def copy(pattern, name):
        files = list(results.glob(pattern))
        require(len(files) == 1, f"Expected one {pattern}, got {len(files)}")
        shutil.copyfile(files[0], bundle / name)

    for name, pattern in [
        ("block", "*A03-B*"),
        ("cellgrid", "*A03-C*"),
        ("operations", "*R1*"),
    ]:
        prefix = "operations" if name == "operations" else "export"
        for ext in ["pdf", "xlsx"]:
            copy(f"{pattern}/{prefix}.{ext}", f"{name}.{ext}")
        copy(
            pattern + ("/copy.pdf" if name == "operations" else "/print.pdf"),
            name + "-print.pdf",
        )
    for file in ["portrait.pdf", "landscape.pdf", "font-transfers.json"]:
        copy("*/" + file, file)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--collect",
        type=Path,
        help="Collect one isolated Chromium run into a new bundle",
    )
    parser.add_argument("bundle", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--desktop",
        choices=["LibreOffice", "Windows-Excel", "macOS-Excel"],
        default="LibreOffice",
    )
    parser.add_argument("--version")
    args = parser.parse_args()
    folder = args.output.resolve()
    bundle = args.bundle.resolve()
    if args.collect:
        collect(args.collect, bundle)
    require(folder != bundle, "Keep the sealed originals separate")
    report = {"desktop": args.desktop, "samples": {}, "calibration": {}}
    if args.desktop == "LibreOffice":
        folder.mkdir(parents=True, exist_ok=False)
        report["version"] = run("soffice", "--version").strip()
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp).resolve()
            fonts = profile / "user/fonts"
            fonts.mkdir(parents=True)
            for face in FONTS.glob("*.ttf"):
                shutil.copy(face, fonts)
            run(
                "soffice",
                "-env:UserInstallation=" + profile.as_uri(),
                "--headless",
                "--convert-to",
                "pdf:calc_pdf_Export",
                "--outdir",
                folder,
                *[bundle / (name + ".xlsx") for name in SAMPLES],
            )
    else:
        require(args.version, "Record the exact Excel build used to create the PDFs")
        report["version"] = args.version
    for name, count in SAMPLES.items():
        report["samples"][name] = verify_pair(
            bundle / (name + ".xlsx"),
            bundle / (name + ".pdf"),
            folder / (name + ".pdf"),
            count,
        )
    for orientation in ("portrait", "landscape"):
        report["calibration"][orientation] = calibration(
            bundle / (orientation + ".pdf")
        )
    (folder / "verification.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf8"
    )
    require(
        not any(p["issues"] for s in report["samples"].values() for p in s["pages"]),
        "Desktop differences detected. Inspect verification.json",
    )


if __name__ == "__main__":
    main()
