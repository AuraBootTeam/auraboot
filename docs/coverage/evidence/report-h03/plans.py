"""Compare the two SQL paths using only the private, immutable H03 seeds."""
import json
import os
from pathlib import Path
from statistics import median
import subprocess

BASE = "4cfafc9e7986cf19333e11e8db25cc7f28fd1c82"
SRC = Path("platform/src/main/java/com/auraboot/framework/bi/report/runtime")


def text_block(old, name, field):
    path = SRC / (name + ".java")
    source = (subprocess.check_output(["git", "show", f"{BASE}:{path}"], text=True)
              if old else path.read_text())
    return source.split(f"String {field} =")[1].split('"""')[1]


def statements():
    yield ("select r.tenant_id t,r.member_id m,r.user_id u,r.env_id e,j.id i "
           "from ab_report_run r join ab_report_job j on r.tenant_id=j.tenant_id and r.id=j.run_id "
           "order by j.created_at desc limit 1 \\gset")
    for old in [True, False]:
        view = (text_block(old, "RunLedger", "COLUMNS") + ", r.scope_hash, r.request_body "
                + text_block(old, "RunLedger", "FROM" if old else "POINT") + " and j.id=?")
        policy = text_block(old, "RunSecurity", "POLICY")
        for sql, types, values in [
            (view, "bigint,bigint,bigint,bigint,uuid", ":t,:m,:u,:e,:'i'"),
            (policy, "bigint,bigint,bigint", ":t,:m,:u"),
        ]:
            for i in range(1, 6):
                sql = sql.replace("?", f"${i}", 1)
            yield f"set plan_cache_mode=force_generic_plan; prepare probe({types}) as {sql};"
            for _ in range(9):
                yield f"explain(analyze,buffers,format json) execute probe({values});"
            yield "deallocate probe;"


def summarize(data):
    samples = json.loads("[" + data.replace("]\n[", "],[") + "]")
    assert len(samples) == 36
    result = {}
    for i, phase in enumerate(["metadataBefore", "policyBefore", "metadataAfter", "policyAfter"]):
        group = [a[0] for a in samples[i*9:(i+1)*9]]
        assert all(a["Plan"]["Actual Rows"] == 1 for a in group)
        result[phase] = {
            "medianMs": median(a["Execution Time"] for a in group),
            "medianBlocks": median(a["Plan"]["Shared Hit Blocks"] + a["Plan"]["Shared Read Blocks"]
                                   for a in group),
        }
    return result


if __name__ == "__main__":
    host = Path(os.environ["PGHOST"])
    port = int(os.environ["PGPORT"])
    assert host.is_absolute() and port != 5432 and (host / f".s.PGSQL.{port}").is_socket()
    evidence = {}
    for ed in ("oss", "enterprise"):
        data = subprocess.check_output(
            ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", "seed_" + ed],
            input="\n".join(statements()), text=True)
        evidence[ed] = summarize(data)
    print(json.dumps(evidence, indent=2))
