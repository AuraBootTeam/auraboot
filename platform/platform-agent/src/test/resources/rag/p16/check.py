"""Verify the frozen PDF and reconstruct the control evidence from physical pages."""
import hashlib
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent
SPANS = {"renishaw": (7, 24), "autonics": (5, 30), "panasonic": (0, 33),
         "basler": (0, 13), "balluff": (0, 43)}


def verify(root, manifest, oracle=None):
    for line in (root / manifest).read_text().splitlines():
        expected, name = line.split("  ")
        data = oracle if name == "oracle.txt" else (root / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Hash mismatch in {root.name}/{name}")


def main():
    verify(ROOT, "lock")
    for suite, (first, end) in SPANS.items():
        root = ROOT / suite
        pdf = root / "sources/M1.pdf"
        pages = {int(row.split("\t")[1]) for row in (root / "pages.tsv").read_text().splitlines()}
        if len(pages) != 1:
            raise ValueError(f"Expected a single reference page in {suite}")
        text = subprocess.check_output(["pdftotext", "-layout", str(pdf), "-"]).decode()
        lines = text.split("\f")[pages.pop() - 1].splitlines()
        oracle = "\n".join(" ".join(line.split()) for line in lines[first:end])
        verify(root, "freeze.sha256", oracle.encode())
        print(suite, "verified")


if __name__ == "__main__":
    main()
