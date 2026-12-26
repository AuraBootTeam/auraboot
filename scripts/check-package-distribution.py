#!/usr/bin/env python3
"""Pack every public OSS package and the private QR client; never publish."""

import argparse
import hashlib
import fnmatch
import json
import re
from pathlib import Path
import subprocess
import tarfile
import shutil

# Whitespace-normalized authoritative text from
# https://www.apache.org/licenses/LICENSE-2.0.txt (verified 2026-10-02).
APACHE_TEXT_SHA256 = "0ffddef9e48f8a09aed5caf2d44f7ba1c1be2d9b8e0a6f693b1635b2d5566645"


def normalized(text):
    return " ".join(text.split())


def validate_canonical(text):
    if hashlib.sha256(normalized(text).encode()).hexdigest() != APACHE_TEXT_SHA256:
        raise ValueError("canonical license differs from the authoritative Apache-2.0 text")


def validate_archive(path, canonical, expected):
    with tarfile.open(path, "r:gz") as archive:
        files = {m.name: m for m in archive.getmembers() if m.isfile()}
        def read(name):
            if name not in files:
                raise ValueError(f"missing {name}")
            return archive.extractfile(files[name]).read().decode("utf-8")
        metadata = json.loads(read("package/package.json"))
        if metadata["name"] != expected["name"] or metadata["version"] != expected["version"]:
            raise ValueError("package identity mismatch")
        if metadata.get("license") != "Apache-2.0":
            raise ValueError("metadata license mismatch")
        if metadata.get("private", False) != expected.get("private", False):
            raise ValueError("publication boundary changed")
        if normalized(read("package/LICENSE")) != normalized(canonical):
            raise ValueError("package license is not the canonical Apache-2.0 text")
        for name in files:
            if "license" in Path(name).name.lower() and name != "package/LICENSE":
                raise ValueError(f"unexpected competing license: {name}")
        if "Apache-2.0" not in read("package/README.md"):
            raise ValueError("README license missing")
        targets = []
        def collect(value):
            if isinstance(value, str) and value.startswith("./"):
                targets.append(value)
            elif isinstance(value, dict):
                for item in value.values():
                    collect(item)
        for key in ("exports", "main", "types"):
            collect(metadata.get(key))
        if not targets:
            raise ValueError("no package entry points")
        for target in targets:
            pattern = "package/" + target[2:]
            if not any(fnmatch.fnmatchcase(name, pattern) for name in files):
                raise ValueError(f"missing exported entry point: {target}")
        return {"name": metadata["name"], "version": metadata["version"],
                "license": metadata["license"], "private": metadata.get("private", False),
                "files": sorted(files), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}



def consumer_case_names():
    fixture = Path(__file__).with_name("fixtures") / "open-platform-consumer/consumer.test.mjs"
    declarations = re.findall(r'^check\(("(?:[^"\\]|\\.)*"), async \(\) => \{$', fixture.read_text(), re.MULTILINE)
    names = [json.loads(name) for name in declarations]
    if len(names) != 14 or len(set(names)) != 14:
        raise ValueError("fixed consumer fixture must declare fourteen distinct cases")
    return names


def validate_consumer_output(output):
    lines = [line.removeprefix("CONSUMER_RESULTS ") for line in output.splitlines() if line.startswith("CONSUMER_RESULTS ")]
    if len(lines) != 1:
        raise ValueError("consumer must emit exactly one execution ledger")
    rows = json.loads(lines[0])
    if (not isinstance(rows, list) or len(rows) != 14
            or any(not isinstance(row, dict) or set(row) != {"name", "status"}
                   or not isinstance(row["name"], str) for row in rows)
            or len({row["name"] for row in rows}) != 14):
        raise ValueError("consumer execution ledger must contain fourteen distinct cases")
    if {row["name"] for row in rows} != set(consumer_case_names()):
        raise ValueError("consumer execution ledger differs from the fixed consumer fixture")
    if any(row.get("status") != "passed" for row in rows):
        raise ValueError("consumer execution ledger contains an incomplete or failed case")
    return rows

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enterprise-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    core = Path(__file__).resolve().parents[1]
    canonical = (core / "packages/open-platform-sdk/LICENSE").read_text()
    validate_canonical(canonical)
    packages = [p.parent for p in sorted((core / "packages").glob("*/package.json"))
                if json.loads(p.read_text()).get("private") is not True]
    packages.append(args.enterprise_root.resolve() / "packages/auraqr-sdk")
    required = {"designer-sdk", "dsl-runtime", "dsl-types", "nav-model", "plugin-sdk",
                "open-platform-sdk", "ui", "web-testkit", "auraqr-sdk"}
    if not required.issubset({p.name for p in packages}):
        raise ValueError("package inventory shrank below the approved nine-package baseline")
    if json.loads((packages[-1] / "package.json").read_text()).get("private") is not True:
        raise ValueError("AuraQR SDK must remain private")
    for name, absent_section, patent_section, no_section_ten in (
        ("LICENSE-FAQ-LEGACY-en.md", "### Q11.", "### Q19.", "There is no §10"),
        ("LICENSE-FAQ-LEGACY.md", "### Q11.", "### Q19.", "协议没有 §10"),
    ):
        faq = (core / name).read_text()
        if not all(package in faq for package in required):
            raise ValueError(f"{name}: package license inventory is incomplete")
        q11 = faq.split(absent_section, 1)[1].split("### Q12.", 1)[0]
        if "ambiguous" in q11 or "边界开始模糊" in q11:
            raise ValueError(f"{name}: retired SaaS restriction remains")
        q19 = faq.split(patent_section, 1)[1].split("### Q20.", 1)[0]
        if "§3" not in q19 or no_section_ten not in q19:
            raise ValueError(f"{name}: patent license citation correction missing")
    if (core / "VERSION").read_text().strip() != "1.0.0" or "Covered distribution: AuraBoot 1.0 (v1.0.0)" not in (core / "LICENSE.txt").read_text():
        raise ValueError("Product and license distribution must both identify v1.0.0")
    for name in ("LICENSE-FAQ.md", "LICENSE-FAQ-en.md"):
        faq = (core / name).read_text()
        if "AuraBoot 1.0" not in faq or not all(package in faq for package in required) or "source-available" not in faq or "RC11" not in faq:
            raise ValueError(f"{name}: current 1.0 scope or independent license inventory missing")
    for name in ("LICENSE.txt", "LICENSE-SCOPE.md", "NOTICE"):
        if "AuraBoot 1.0" not in (core / name).read_text():
            raise ValueError(f"{name}: expected AuraBoot 1.0 license scope")
    if "not OSI" not in (core / "LICENSE-SCOPE.md").read_text():
        raise ValueError("1.0 platform scope must not be mislabeled as OSI open source")
    args.out.mkdir(parents=True, exist_ok=False)
    results = []
    for package in packages:
        expected = json.loads((package / "package.json").read_text())
        dest = args.out / package.name
        dest.mkdir()
        packed = subprocess.run(["pnpm", "pack", "--pack-destination", str(dest.resolve())],
                                cwd=package, capture_output=True, text=True)
        (dest / "pack.log").write_text(packed.stdout + packed.stderr)
        (dest / "pack.exit").write_text(str(packed.returncode) + "\n")
        if packed.returncode:
            raise RuntimeError(f"pack failed for {expected['name']}; see {dest / 'pack.log'}")
        archives = list(dest.glob("*.tgz"))
        if len(archives) != 1:
            raise ValueError(f"expected one fresh tarball for {expected['name']}")
        result = validate_archive(archives[0], canonical, expected)
        result["archive"] = str(archives[0].resolve())
        results.append(result)
    # Install actual tarballs outside both repositories, without registry dependencies.
    consumer = args.out / "consumer"
    consumer.mkdir()
    (consumer / "package.json").write_text('{"private":true,"type":"module"}\n')
    sdk = next(result for result in results if result["name"] == "@auraboot/open-platform-sdk")
    qr = next(result for result in results if result["name"] == "@auraboot/auraqr-sdk")
    for name in ("consumer.test.mjs", "consumer-ts-check.ts"):
        shutil.copyfile(core / "scripts/fixtures/open-platform-consumer" / name, consumer / name)
    commands = {
        "install": ["npm", "install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", sdk["archive"], qr["archive"]],
        "runtime": ["node", "consumer.test.mjs"],
        "types": [str(core / "node_modules/.bin/tsc"), "--strict", "--noEmit", "--module", "nodenext", "--target", "es2022", "consumer-ts-check.ts"],
        "qr-import": ["node", "--input-type=module", "-e", "import assert from 'node:assert/strict'; import {AuraQrClient} from '@auraboot/auraqr-sdk'; assert.equal(typeof AuraQrClient, 'function');"],
    }
    for name, command in commands.items():
        ran = subprocess.run(command, cwd=consumer, capture_output=True, text=True)
        (consumer / f"{name}.log").write_text(ran.stdout + ran.stderr)
        (consumer / f"{name}.exit").write_text(str(ran.returncode) + "\n")
        if ran.returncode:
            raise RuntimeError(f"clean consumer {name} failed; see {consumer / (name + '.log')}")
        if name == "runtime":
            consumer_cases = validate_consumer_output(ran.stdout)
    # Create only after every package and consumer has passed. No stale success receipt is reused.
    (args.out / "receipt.json").write_text(json.dumps({"publish": "not_executed",
        "source": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=core, text=True).strip(),
        "dirty": bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=core)),
        "enterpriseSource": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=args.enterprise_root, text=True).strip(),
        "enterpriseDirty": bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=args.enterprise_root)),
        "packages": results, "consumer": {"cases": len(consumer_cases), "results": consumer_cases, "provider": "loopback-fixture",
        "types": "pass", "qrImport": "pass"}}, indent=2) + "\n")
    print(f"Validated {len(results)} real tarballs; publication not executed.")


if __name__ == "__main__":
    main()
