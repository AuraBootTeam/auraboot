// Run with Node from web-admin against pre-authenticated, isolated test databases.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const req = createRequire(process.cwd() + "/package.json");
const { request } = req("@playwright/test");
const { Client } = req("pg");
const [config, tier, out] = process.argv.slice(2);
const profiles = JSON.parse(readFileSync(config));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const paths = {
  impact: "/api/report-portal/stewards?scope=impact",
  stewards: "/api/report-portal/stewards",
  library: "/api/report-library",
  business: "/api/report-datasets/business",
};
for (const edition of ["oss", "enterprise"]) {
  const p = profiles[edition];
  assert(
    p.PG_DB === "rpt_freview_" + tier + "_" + edition &&
      p.PG_HOST === "localhost" &&
      new URL(p.PLAYWRIGHT_BASE_URL).hostname === "localhost",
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
  const r = await api.get("/api/report-definitions/quality/rules");
  assert.equal((await r.json()).data.editable, edition === "enterprise");
  const sizes = (
    await db.query(
      "select (select count(*) from ab_report) reports,(select count(*) from ab_report_job) jobs,(select count(*) from ab_report_dataset_revision) revisions,(select count(*) from mt_e2et_order) orders",
    )
  ).rows[0];
  const result = {
    tier,
    edition,
    commit,
    build: sha(readFileSync(p.REPORT_JOURNEY_ARTIFACT)),
    sizes,
    start: new Date(),
    samples: [],
  };
  const save = () =>
    writeFileSync(
      out + "/" + tier + "-" + edition + ".json",
      JSON.stringify(result),
    );
  const call = async (name, round, c, batch) => {
    const start = performance.now();
    let status = 0,
      bytes = 0,
      count = -1,
      hash;
    try {
      const response = await api.get(paths[name], { timeout: 15000 });
      status = response.status();
      const body = await response.body();
      bytes = body.length;
      const { data: payload, code } = JSON.parse(body);
      const data = name === "business" ? payload?.items : payload;
      if (status === 200 && String(code) === "0" && Array.isArray(data)) {
        count = data.length;
        const ids = data.map((x) => x.pid ?? x.code);
        assert(ids.every(Boolean) && new Set(ids).size === count);
        hash = sha(JSON.stringify(ids.sort()));
      }
      await response.dispose();
    } catch (err) {
      status = err.name === "TimeoutError" ? -1 : -2;
    }
    result.samples.push({
      name,
      round,
      c,
      batch,
      status,
      bytes,
      count,
      hash,
      ms: Math.round((performance.now() - start) * 100) / 100,
    });
  };
  for (const round of [1, 2, 3]) {
    for (const c of [1, 2, 4])
      for (const name of Object.keys(paths)) {
        for (let batch = -1; batch < (name === "stewards" ? 10 : 4); batch++)
          await Promise.all(
            Array.from({ length: c }, () => call(name, round, c, batch)),
          );
        save();
      }
    console.log(
      tier,
      edition,
      round,
      result.samples.length,
      result.samples.filter((x) => x.status !== 200 || x.count < 0).length,
    );
  }
  result.finish = new Date();
  save();
  await api.dispose();
  await db.end();
}
