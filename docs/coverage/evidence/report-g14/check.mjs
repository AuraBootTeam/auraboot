// Run from web-admin. Profiles contain credentials. Keep these and the raw logs outside Git.
import { createRequire } from "node:module";
import { readFileSync, openSync, writeSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const req = createRequire(process.cwd() + "/package.json"),
  { request } = req("@playwright/test"),
  { Client } = req("pg");
const [config, dir, mode] = process.argv.slice(2),
  profiles = JSON.parse(readFileSync(config));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const portal = "/api/report-portal",
  assets = portal + "/stewards",
  library = "/api/report-library/page";
const paths = {
  business: "/api/report-datasets/business",
  library,
  assets,
  impact: assets + "?scope=impact",
  idle: assets + "?scope=idle",
  mine: assets + "?scope=mine",
};
async function run(edition) {
  const p = profiles[edition];
  assert(
    p.PG_DB === "rpt_g14_history_" + edition &&
      p.PG_HOST === "localhost" &&
      ["localhost", "127.0.0.1"].includes(
        new URL(p.PLAYWRIGHT_BASE_URL).hostname,
      ),
  );
  const db = new Client({
    host: p.PG_HOST,
    user: p.PG_USER,
    password: p.PG_PASSWORD,
    port: +p.PG_PORT,
    database: p.PG_DB,
  });
  await db.connect();
  const api = await request.newContext({
    baseURL: p.PLAYWRIGHT_BASE_URL,
    storageState: p.PW_ADMIN_STORAGE_STATE,
    extraHTTPHeaders: { Referer: p.PLAYWRIGHT_BASE_URL + "/" },
  });
  const fd = openSync(dir + "/" + edition + "-" + mode + ".jsonl", "wx");
  const log = (entry) =>
    writeSync(fd, JSON.stringify({ time: Date.now(), ...entry }) + "\n");
  async function get(url, data) {
    const response = await api.fetch(url, {
      method: data ? "POST" : "GET",
      data,
      timeout: 15000,
      maxRetries: 0,
    });
    try {
      const body = await response.body();
      assert.equal(response.status(), 200, url + " " + response.status());
      const json = JSON.parse(body);
      assert.equal(String(json.code), "0", url);
      if (url.startsWith(library)||url===paths.business)
        assert(body.length <= 65536 && json.data.items.length <= 50);
      return { rows: url===paths.business ? json.data.items : json.data, bytes: body.length };
    } finally {
      await response.dispose();
    }
  }
  try {
    assert.equal(
      (await get("/api/report-definitions/quality/rules")).rows.editable,
      edition === "enterprise",
    );
    const sizes = (
      await db.query(
        "select count(*)::int assets,count(*) filter(where pid like 'G14%')::int seeded from ab_report where not deleted_flag",
      )
    ).rows[0];
    log({
      edition,
      mode,
      host: new URL(p.PLAYWRIGHT_BASE_URL).hostname,
      build: sha(readFileSync(p.REPORT_JOURNEY_ARTIFACT)),
      sizes,
    });
    async function sample(name, round, c, batch, lane) {
      const start = performance.now();
      try {
        const { rows, bytes } = await get(paths[name]);
        const ids =
          name === "library"
            ? rows.items.map((x) => x.report.pid)
            : rows.map((x) => x.pid ?? x.code);
        assert(ids.every(Boolean) && ids.length === new Set(ids).size);
        log({
          name,
          round,
          c,
          batch,
          lane,
          ms: performance.now() - start,
          count: ids.length,
          bytes,
          hash: sha(JSON.stringify(ids)),
        });
      } catch (e) {
        log({ name, round, c, batch, lane, error: e.message.slice(0, 180) });
        throw e;
      }
    }
    if (mode === "audit") {
      // Only the synthetic publication and a new, unique folder can be changed.
      const pid = "G14" + "2050".padStart(23, "0"),
        folder = "G14AccessProbe";
      const exact = "/api/report-library?pid=" + pid;
      assert.equal((await get(exact)).rows.length, 1);
      const rule = await db.query(
        "insert into ab_report_folder(tenant_id,env_id,folder,kind,subject,allow_export,allow_entry,allow_schedule) select tenant_id,env_id,$2,'role','g14_denied',false,false,false from ab_report_publication where report_pid=$1 returning tenant_id,env_id",
        [pid, folder],
      );
      assert.equal(rule.rowCount, 1);
      const where = [rule.rows[0].tenant_id, rule.rows[0].env_id, folder];
      try {
        await db.query(
          "insert into ab_report_directory(tenant_id,env_id,folder,report_pid,revision) values($1,$2,$3,$4,1)",
          [...where, pid],
        );
        for (const allowed of [false, true, false]) {
          await db.query(
            "update ab_report_folder set kind=$4,revision=revision+1 where tenant_id=$1 and env_id=$2 and folder=$3",
            [...where, allowed ? "all" : "role"],
          );
          assert.equal((await get(exact)).rows.length, Number(allowed));
          for (const param of ["folder", "query"])
            assert.deepEqual(
              (await get(library + "?" + param + "=" + folder)).rows.items.map(
                (x) => x.report.pid,
              ),
              allowed ? [pid] : [],
            );
        }
      } finally {
        await db.query(
          "delete from ab_report_directory where tenant_id=$1 and env_id=$2 and folder=$3 and report_pid=$4",
          [...where, pid],
        );
        await db.query(
          "delete from ab_report_folder where tenant_id=$1 and env_id=$2 and folder=$3",
          where,
        );
      }
      const gap = await db.query(
        "delete from ab_report_source_ref where report_pid=$1 and source_code='g14_missing' returning tenant_id",
        [pid],
      );
      assert.equal(gap.rowCount, 1);
      try {
        assert.equal(
          (await get(assets + "?scope=impact&query=" + pid)).rows[0].impact,
          "?",
        );
      } finally {
        await db.query(
          "update ab_report set dsl=dsl where tenant_id=$1 and pid=$2",
          [gap.rows[0].tenant_id, pid],
        );
      }
      assert(
        (
          await get(assets + "?scope=impact&query=" + pid)
        ).rows[0].impact.includes("g14_missing"),
      );
      assert.deepEqual(
        (await get(assets + "?scope=impact&query=g14_no_such_report")).rows,
        [],
      );
      const baseline = (await get("/api/report-library")).rows
        .map((x) => x.pid)
        .sort();
      let cursor = "",
        ids = [];
      do {
        const { rows } = await get(
          library + "?size=50&cursor=" + encodeURIComponent(cursor),
        );
        ids.push(...rows.items.map((x) => x.report.pid));
        cursor = rows.next;
        assert(ids.length <= baseline.length);
      } while (cursor);
      assert.deepEqual(ids.sort(), baseline);
      log({ publications: ids.length, revocation: true, reconciled: true });
      for (const scope of ["", "impact", "idle", "mine"]) {
        const found = [];
        cursor = "";
        do {
          const { rows } = await get(
            assets + "?scope=" + scope + "&cursor=" + cursor,
          );
          found.push(...rows.map((x) => x.pid));
          cursor = rows.at(-1)?.next;
          assert(found.length <= sizes.assets);
        } while (cursor);
        assert.deepEqual(found, [...new Set(found)].sort());
        const seeded = found.filter((x) => x.startsWith("G14"));
        assert.equal(seeded.length, scope === "mine" ? 0 : sizes.seeded);
        log({ scope, total: found.length, seeded: seeded.length });
      }
    } else if (mode === "soak") {
      assert.equal(sizes.seeded, 2500);
      const started = Date.now(),
        pid = "G14" + "1".padStart(23, "0");
      for (let i = 0; ; i++) {
        const favorite = i % 2 === 0;
        assert.equal(
          (await get(portal, { pid, action: "FAVORITE", favorite })).rows,
          true,
        );
        const rows = (await get(library + "?section=favorite&query=G14")).rows
          .items;
        assert.equal(
          rows.some((x) => x.report.pid === pid && x.favorite),
          favorite,
        );
        const impact = (await get(assets + "?scope=impact&query=" + pid)).rows;
        assert.equal(impact[0].pid, pid);
        assert(impact[0].impact.includes("g14_missing"));
        const metrics = (
          await db.query(
            "select count(*)::int connections,count(*) filter(where state='active' and now()-query_start>interval '1 second')::int slow,(select count(*)::int from ab_report_job where state in ('QUEUED','RUNNING')) queued from pg_stat_activity where datname=current_database()",
          )
        ).rows[0];
        if (i % 6 === 0) {
          const java = readFileSync(
            dir + "/" + edition + ".pids",
            "utf8",
          ).split(" ")[1];
          metrics.heap = execFileSync("jstat", ["-gc", java], {
            encoding: "utf8",
          })
            .trim()
            .split("\n")
            .map((x) => x.trim().split(/\s+/));
        }
        log({ tick: i, ...metrics });
        if (Date.now() - started >= 3600000 && !favorite) break;
        await sleep(10000);
      }
    } else {
      assert(["small", "large"].includes(mode));
      assert.equal(sizes.seeded, mode === "large" ? 2500 : 0);
      for (const round of [1, 2, 3]) {
        for (const c of [1, 2, 4])
          for (const name of Object.keys(paths)) {
            for (let batch = -3; batch < 30; batch++)
              await Promise.all(
                Array.from({ length: c }, (_, i) =>
                  sample(name, round, c, batch, i),
                ),
              );
          }
        console.log(edition, mode, round);
      }
    }
    log({ done: true });
  } catch (e) {
    log({ failure: e.message.slice(0, 200) });
    throw e;
  } finally {
    closeSync(fd);
    await api.dispose();
    await db.end();
  }
}
await Promise.all(["oss", "enterprise"].map(run));
