"""Compare independently reviewed binary labels with validated EvaluationJudgment JSONL."""
import argparse
import csv
import json
from pathlib import Path


def unique(rows, key):
    items = {}
    for row in rows:
        name = row[key].strip()
        if not name or name in items:
            raise ValueError("Missing or duplicate case ID")
        items[name] = row
    return items


def compare(human, judgments):
    labels = unique(human, "序号")
    results = unique(judgments, "id")
    if not labels or labels.keys() != results.keys():
        raise ValueError("Review must cover every judgment exactly once")
    matrix = {"tp": 0, "tn": 0, "fp": 0, "fn": 0, "unavailable": 0}
    classes = set()
    for key, row in labels.items():
        actual = row["人工判定（1或0）"].strip()
        if actual not in {"1", "0"}:
            raise ValueError("Missing binary human decision for " + key)
        classes.add(actual)
        result = results[key]
        if not result["judge"] or not result["generator"] or result["judge"].strip().casefold() == result["generator"].strip().casefold():
            raise ValueError("Independent judge required")
        if result["source"] != row["参考事实"]:
            raise ValueError("Evidence mismatch for " + key)
        verdict = result["verdict"]
        if verdict in ("unavailable", "insufficient"):
            matrix["unavailable"] += 1
        elif verdict in ("supported", "incomplete", "contradiction"):
            predicted = verdict == "supported"
            matrix[("t" if predicted == (actual == "1") else "f") + ("p" if predicted else "n")] += 1
        else:
            raise ValueError("Unknown verdict")
    if len(classes) != 2:
        raise ValueError("Both human classes are required")
    matches = matrix["tp"] + matrix["tn"]
    return dict(matrix, agreement=matches / len(labels), n=len(labels), passed=100 * matches >= 95 * len(labels))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("review", type=Path)
    parser.add_argument("judgments", type=Path)
    args = parser.parse_args()
    with args.review.open(encoding="utf-8-sig", newline="") as review, args.judgments.open(encoding="utf-8") as outcomes:
        report = compare(csv.DictReader(review), map(json.loads, outcomes))
    print(json.dumps(report))
    raise SystemExit(0 if report["passed"] else 1)
