// Run from web-admin against disposable H02 clones seeded by G14 and product tests.
const req = require("node:module").createRequire(
    process.cwd() + "/package.json",
  ),
  { Client } = req("pg"),
  { chromium } = req("@playwright/test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const profiles = JSON.parse(fs.readFileSync(process.argv[2])),
  dir = process.argv[3];
const p95 = (a) =>
  Math.ceil(a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1]);
async function measure(ed, browser) {
  const p = profiles[ed];
  assert.equal(p.PG_DB, "rpt_h02_history_" + ed);
  assert.equal(p.PG_HOST, "localhost");
  assert.equal(new URL(p.PLAYWRIGHT_BASE_URL).hostname, "127.0.0.1");
  const db = new Client({
    database: p.PG_DB,
    host: p.PG_HOST,
    user: p.PG_USER,
    port: +p.PG_PORT,
    password: p.PG_PASSWORD,
  });
  const ctx = await browser.newContext({
      storageState: p.PW_ADMIN_STORAGE_STATE,
      baseURL: p.PLAYWRIGHT_BASE_URL,
      viewport: { width: 1366, height: 850 },
    }),
    api = ctx.request,
    pg = await ctx.newPage();
  const marker = "H" + Date.now(),
    results = [],
    root = "/api/report-portal/stewards",
    business = "/api/report-datasets/business";
  await db.connect();
  async function get(url) {
    const start = performance.now(),
      res = await api.get(url, { maxRetries: 0, maxRedirects: 0 });
    try {
      assert.equal(res.status(), 200, url.split("?")[0]);
      const body = await res.body(),
        data = JSON.parse(body).data;
      assert(body.length <= 65536);
      return { data, bytes: body.length, ms: performance.now() - start };
    } finally {
      await res.dispose();
    }
  }
  async function test(path, expected, key, size, admin = false) {
    const n = expected.length;
    async function read(cursor = "") {
      const { data, bytes, ms } = await get(
        path +
          (path.includes("?") ? "&" : "?") +
          "cursor=" +
          encodeURIComponent(cursor),
      );
      const rows = admin ? data : data.items;
      assert(rows.length <= size);
      return {
        ids: rows.map((r) => r[key]),
        bytes,
        ms,
        next: admin ? rows.at(-1)?.next : data.next,
      };
    }
    const ids = [];
    let cursor,
      peak = 0;
    do {
      const page = await read(cursor);
      peak = Math.max(peak, page.bytes);
      ids.push(...page.ids);
      cursor = page.next;
      assert(ids.length <= n && (!cursor || page.ids.length));
    } while (cursor);
    assert.deepEqual(ids, expected);
    const timings = [];
    for (const concurrency of [1, 2, 4]) {
      const rounds = [];
      for (let r = 0; r < (concurrency === 4 ? 3 : 1); r++) {
        const samples = [];
        for (let b = -3; b < 30; b++) {
          const pages = await Promise.all(
            Array.from({ length: concurrency }, () => read()),
          );
          for (const page of pages) {
            assert.deepEqual(page.ids, expected.slice(0, size));
            peak = Math.max(peak, page.bytes);
            if (b >= 0) samples.push(page.ms);
          }
        }
        rounds.push(p95(samples));
      }
      timings.push(rounds);
    }
    const item = { path: path.split("?")[0], n, peak, timings };
    console.log(ed, JSON.stringify(item));
    results.push(item);
  }
  try {
    const user = (await (await api.get("/api/auth/me")).json()).data.user;
    assert(user.pid);
    const code = (await get(business)).data.items[0].code;
    let total = 0;
    for (const n of process.argv[4] === "--owners" ? [] : [10, 500, 2000]) {
      const added = await db.query(
        `insert into ab_report_dataset_revision(tenant_id,env_id,code,revision,action,title,definition,author,source_stamp)
select tenant_id,env_id,$1::text||lpad(i::text,4,'0'),1,'PUBLISH',$1::text,definition,author,source_stamp from
(select * from ab_report_dataset_revision where code=$2 and action in ('PUBLISH','ROLLBACK') order by revision desc limit 1) x cross join generate_series($3::int,$4::int) i returning code`,
        [marker, code, total + 1, n],
      );
      assert.equal(added.rowCount, n - total);
      total = n;
      const codes = Array.from(
        { length: n },
        (_, i) => marker + String(i + 1).padStart(4, "0"),
      );
      for (const url of [business, "/api/report-datasets/explore/published"])
        await test(url + "?query=" + marker, codes, "code", 8);
      const ui = [];
      for (let i = -1; i < 30; i++) {
        await pg.goto("about:blank");
        const start = performance.now();
        await pg.goto("/home?workspace=analysis#business", {
          waitUntil: "domcontentloaded",
        });
        const cat = pg.getByTestId("business-catalog"),
          cards = cat.getByRole("article");
        await cards
          .first()
          .getByRole("button")
          .first()
          .click({ trial: true, timeout: 15000 });
        ui.push(performance.now() - start);
        assert.equal(await cards.count(), 8);
      }
      const item = { n, ui: p95(ui.slice(1)) };
      console.log(ed, item);
      results.push(item);
    }
    const ids = [];
    for (const n of [0, 1, 50, 51, 500, 2000]) {
      const added = await db.query(
        `insert into ab_report_directory_event(tenant_id,env_id,member_id,action,report_pid,detail)
select tenant_id,env_id,actor_id,'STEWARD',report_pid,jsonb_build_object('version',1,'user',$1::text,'review',$2::text) from ab_report_publication p where report_pid like 'G14%' and action='PUBLISH' and not exists (select 1 from ab_report_directory_event e where action='STEWARD' and e.report_pid=p.report_pid) order by report_pid limit $3 returning report_pid`,
        [user.pid, marker, n - ids.length],
      );
      ids.push(...added.rows.map((x) => x.report_pid));
      assert.equal(ids.length, n);
      await test(root + "/mine", ids.sort(), "pid", 24);
      await test(root + "?scope=mine", ids, "pid", 50, true);
    }
  } finally {
    try {
      const d = await db.query(
        "delete from ab_report_directory_event where action='STEWARD' and report_pid like 'G14%' and detail->>'review'=$1",
        [marker],
      );
      const a = await db.query(
        "delete from ab_report_dataset_revision where left(code,length($1))=$1 and title=$1 and revision=1",
        [marker],
      );
      console.log(ed, "removed", d.rowCount, a.rowCount);
    } finally {
      await db.end();
      await ctx.close();
      fs.writeFileSync(
        dir + "/" + ed + "-load.json",
        JSON.stringify(results, null, 2),
      );
    }
  }
  return results.every((r) =>
    r.ui ? r.ui <= 3000 : Math.max(...r.timings.flat()) <= 1000,
  );
}
(async () => {
  const browser = await chromium.launch();
  try {
    let ok = true;
    for (const ed of ["oss", "enterprise"])
      if (!(await measure(ed, browser))) ok = false;
    assert(ok, "P95 budget exceeded");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 260));
  process.exitCode = 1;
});
