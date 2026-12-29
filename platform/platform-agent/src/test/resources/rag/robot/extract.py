"""Convert the saved manufacturer's parameter page into plain text, retaining row order."""
from pathlib import Path
from bs4 import BeautifulSoup

section = BeautifulSoup(Path("M2.html").read_bytes().decode("utf-8"), "html.parser").select_one("section")
if section is None:
    raise ValueError("Missing product section")
for row in section.select("tr"):
    row.replace_with("\n" + " ".join(row.stripped_strings) + "\n")
Path("sources").mkdir(exist_ok=True)
Path("sources/M2.md").write_text("\n".join(section.stripped_strings), encoding="utf-8")
