// Chromium navigation to the first visible and actionable publication in an authenticated session.
import { createRequire } from "node:module";
import { readFileSync, openSync, writeSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const { chromium } = createRequire(process.cwd() + "/package.json")(
  "@playwright/test",
);
const [config, dir] = process.argv.slice(2);
const profiles = JSON.parse(readFileSync(config));
const browser = await chromium.launch();
try {
  for (const edition of ["oss", "enterprise"]) {
    const p = profiles[edition];
    assert(
      p.PG_DB === "rpt_g14_history_" + edition &&
        new URL(p.PLAYWRIGHT_BASE_URL).hostname === "localhost",
    );
    const fd = openSync(dir + "/" + edition + "-reader.jsonl", "wx");
    const context = await browser.newContext({
      baseURL: p.PLAYWRIGHT_BASE_URL,
      storageState: p.PW_ADMIN_STORAGE_STATE,
    });
    const page = await context.newPage();
    const log = (x) => writeSync(fd, JSON.stringify(x) + "\n");
    try {
      const build = createHash("sha256")
        .update(readFileSync(p.REPORT_JOURNEY_ARTIFACT))
        .digest("hex");
      for (let batch = -3; batch < 30; batch++) {
        const start = performance.now();
        const response = page.waitForResponse(
          (r) => new URL(r.url()).pathname === "/api/report-library/page",
        );
        await page.goto("/home?workspace=analysis", { waitUntil: "commit" });
        const result = await response;
        assert.equal(result.status(), 200);
        const rows = (await result.json()).data.items;
        assert(rows.length > 0 && rows.length <= 50);
        const target = page
          .getByTestId("analysis-center")
          .locator('[data-testid^="asset-report-"]')
          .first();
        await target.getByRole("link").click({ trial: true, timeout: 15000 });
        const id = await target.getAttribute("data-testid");
        assert(rows.some((x) => "asset-report-" + x.report.pid === id));
        log({
          edition,
          build,
          batch,
          ms: performance.now() - start,
          bytes: (await result.body()).length,
        });
        await page.goto("about:blank");
      }
      log({ done: true });
    } finally {
      closeSync(fd);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
