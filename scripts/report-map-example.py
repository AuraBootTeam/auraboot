"""Print the bundled New England boundaries from two Census Bureau KML archives.

Source https://www.census.gov/geographies/mapping-files/2024/geo/carto-boundary-file.html
Run with the directory containing cb_2024_us_{state,county}_20m.zip as argument.
The output is for small-scale thematic charts, not surveying or navigation.
"""

import hashlib
import json
import sys
import xml.etree.ElementTree as xml
import zipfile
from pathlib import Path

ARCHIVES = {
    "state": "37337db59415f010c594fba96a48aa6e950e633dc0e555cc7b1ce8edd794c673",
    "county": "590c1bfc1ae2746163a7417100670680a4a0ca79a577771e3c7c6821eea5149f",
}
NEW_ENGLAND = {"09", "23", "25", "33", "44", "50"}


def shapes(directory):
    for kind, digest in ARCHIVES.items():
        path = directory / f"cb_2024_us_{kind}_20m.zip"
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected archive: {path}")
        with zipfile.ZipFile(path) as archive:
            root = xml.fromstring(archive.read(path.stem + ".kml"))
        for place in root.findall(".//{*}Placemark"):
            fields = {v.get("name"): v.text for v in place.findall(".//{*}SimpleData")}
            if fields["STATEFP"] not in NEW_ENGLAND:
                continue
            for polygon in place.findall(".//{*}Polygon"):
                rings = [
                    [[float(n) for n in p.split(",")[:2]] for p in nodes.text.split()]
                    for nodes in polygon.findall(".//{*}coordinates")
                ]
                if not rings or any(len(r) < 4 or r[0] != r[-1] for r in rings):
                    raise ValueError(fields["GEOID"])
                shape = dict(key=fields["GEOID"], label=fields["NAME"], rings=rings)
                if kind == "county":
                    shape["parent"] = fields["STATEFP"]
                yield shape


if __name__ == "__main__":
    rows = (json.dumps(r, separators=(",", ":")) for r in shapes(Path(sys.argv[1])))
    print("[\n" + ",\n".join(rows) + "\n]")
