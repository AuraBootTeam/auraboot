"""Read-only evidence sampler for a real 85-check local deadline watch."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time


def require(value, pattern):
    if not re.fullmatch(pattern, value):
        raise ValueError("Invalid fixture identifier")
    return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    parser.add_argument("database")
    parser.add_argument("stack", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    spec = json.loads(args.manifest.read_text())
    tenant = require(spec["tenant"], r"[0-9]+")
    pid = require(spec["id"], r"[0-9a-f]{32}")
    subject = require(spec["first"], r"[A-Z0-9]{26}")
    p = require(spec["p"], r"obs_[a-f0-9]{6}")
    database = require(args.database, r"auraboot_[0-9]+")
    start = datetime.fromisoformat(spec["start"]).timestamp()
    query = f"""
        BEGIN READ ONLY;
        SELECT json_build_object(
          'state', state, 'remaining', remaining, 'revision', revision, 'due', due_at,
          'checked',extract(epoch from checked_at), 'case', cases->0->>'status',
          'matched', cases->0->>'pid'='{subject}' AND jsonb_array_length(cases)=1,
          'balance',(SELECT t.{p}_issued-coalesce(sum(s.{p}_units),0)
              FROM mt_{p}_ticket t LEFT JOIN mt_{p}_settlement s
                ON t.pid=s.{p}_document_id AND t.tenant_id=s.tenant_id
              WHERE t.tenant_id={tenant} AND t.pid='{subject}' GROUP BY t.{p}_issued),
          'tasks',(SELECT count(*) FROM mt_{p}_reminder
              WHERE tenant_id={tenant} AND {p}_target_id='{subject}'))
        FROM ab_agent_analysis_monitor
        WHERE tenant_id={tenant} AND pid='{pid}' AND cadence=120 AND kind='watch';
        ROLLBACK;
    """
    previous = []
    if args.output.exists():
        previous = [json.loads(line) for line in args.output.read_text().splitlines()]
    jar = args.stack / "frozen.jar"
    stamp = None
    while True:
        now = time.time()
        row = {"time": now, "utc": datetime.now(timezone.utc).isoformat()}
        try:
            if stamp != jar.stat().st_mtime_ns:
                stamp = jar.stat().st_mtime_ns
                with jar.open("rb") as source:
                    digest = hashlib.file_digest(source, "sha256").hexdigest()
            proc = require((args.stack / "server.pid").read_text().strip(), "[0-9]+")
            row.update(jar=digest, process=proc)
            process = subprocess.check_output(
                ["ps", "-p", proc, "-o", "rss=,command="], text=True, timeout=10)
            if "frozen.jar" not in process:
                raise RuntimeError("Unexpected process")
            row["rssKiB"] = int(process.split()[0])
            raw = subprocess.check_output(
                ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", database],
                input=query, text=True, timeout=15)
            row.update(json.loads(raw))
            row["ok"] = (row["balance"] == 6 and row["tasks"] == 0 and row["matched"]
                         and row["case"] == "overdue" and row["state"] in ("active","exhausted")
                         and row["remaining"] + row["revision"] == 85
                         and now - row["checked"] < 7500)
        except Exception as exc:
            row.update(ok=False, error=type(exc).__name__)
        if previous:
            if now - previous[-1]["time"] > 180 or row.get("jar") != previous[0].get("jar"):
                row.update(ok=False, gapOrVersionChange=True)
        elif now - start > 180:
            row.update(ok=False, lateStart=True)
        with args.output.open("a") as target:
            print(json.dumps(row), file=target)
        previous.append(row)
        if row.get("state") == "exhausted" or now-start > 169*3600:
            good = (all(r["ok"] for r in previous)
                    and row.get("state") == "exhausted"
                    and row.get("remaining") == 0
                    and row["checked"]-start >= 168*3600
                    and {r["revision"] for r in previous} == set(range(1,86)))
            print("PASS" if good else "INCOMPLETE", flush=True)
            return 0 if good else 1
        if args.once:
            print("PENDING", flush=True)
            return 0
        time.sleep(60)


if __name__ == "__main__":
    raise SystemExit(main())
