"""Read-only loopback benchmark for an isolated, populated approval environment.

Pipe a local test user's JWT on stdin. Run once per build against unchanged data:
  python3 scripts/permission-read-benchmark.py --port 17966 --output before.json
  python3 scripts/permission-read-benchmark.py --port 17966 --output after.json --baseline before.json
The comparison enforces the reference fixture's MyBatis limits, not wall-clock timings.
Only timings, counts, sizes and hashes are saved. No credentials or records are written.
"""

import argparse
import hashlib
import http.client
import json
import statistics
import sys
import time
from pathlib import Path
from urllib.parse import quote

MODELS = ("pr_purchase", "ct_contract", "py_payment", "ex_expense")
LIMITS = {"history": 45, "list": 22, "detail": 20}


def read(connection, headers, path):
    start = time.perf_counter()
    connection.request("GET", "/api/" + path, headers=headers)
    response = connection.getresponse()
    payload = response.read()
    elapsed = round(1000 * (time.perf_counter() - start), 3)
    if response.status != 200:
        raise RuntimeError(f"Unexpected HTTP status {response.status}")
    body = json.loads(payload)
    count = int(response.getheader("X-SQL-Count", "0"))
    if body.get("code") != "0" or count <= 0:
        raise RuntimeError("Application request failed or SQL counter unavailable")
    return body["data"], count, elapsed


def benchmark(connection, headers):
    paths = {"history": "bpm/model-approvals/inspection?history=true"}
    for model in MODELS:
        listing = f"dynamic/{model}_list/list?pageNum=1&pageSize=20"
        data, _, _ = read(connection, headers, listing)
        if not data["records"]:
            raise RuntimeError(f"Missing {model} fixture")
        pid = quote(data["records"][0]["pid"], safe="")
        paths[model + "_list"] = listing
        paths[model + "_detail"] = f"dynamic/{model}_detail/{pid}"

    results = {name: {"runs": []} for name in paths}
    names = list(paths)
    for turn in range(120):
        offset = turn % len(names)
        for name in names[offset:] + names[:offset]:
            data, count, elapsed = read(connection, headers, paths[name])
            if turn < 20:
                continue
            row = results[name]
            digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
            if row.setdefault("digest", digest) != digest:
                raise RuntimeError(f"{name} changed during measurement")
            row["size"] = data.get("inspected", len(data.get("records", [data])))
            if name == "history" and row["size"] != 50:
                raise RuntimeError("Expected a full 50-receipt history page")
            row["runs"].append([count, elapsed])
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--baseline", type=Path)
    args = parser.parse_args()
    baseline = json.loads(args.baseline.read_text()) if args.baseline else None
    headers = {"Authorization": "Bearer " + sys.stdin.read().strip()}
    connection = http.client.HTTPConnection("127.0.0.1", args.port, timeout=30)
    try:
        results = benchmark(connection, headers)
    finally:
        connection.close()
    args.output.write_text(json.dumps(results, indent=2) + "\n")
    errors = []
    for name, row in results.items():
        counts, timings = zip(*row["runs"])
        print(name, row["size"], statistics.median(counts),
              round(statistics.median(timings), 3), sorted(timings)[94])
        if baseline is not None:
            previous = baseline[name]
            if previous["digest"] != row["digest"]:
                errors.append(f"{name} response changed")
            limit = LIMITS[name.split("_")[-1]]
            if max(counts) > limit or statistics.median(counts) > statistics.median(
                    run[0] for run in previous["runs"]):
                errors.append(f"{name} exceeded SQL budget")
    if errors:
        raise SystemExit("; ".join(errors))


if __name__ == "__main__":
    main()
