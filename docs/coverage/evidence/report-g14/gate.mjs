import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [config, dir, transportDir] = process.argv.slice(2);
const profiles = JSON.parse(readFileSync(config));
const failed = [];
const summary = {};
const worker = readFileSync(dir + "/worker.xml", "utf8");
assert(worker.includes('skipped="0" failures="0" errors="0"'));
for (const test of [
  "restartWorkerBetweenClaimAndSeal",
  "dependencyIndexTracksNestedRebindDeleteAndRollback",
  "modelOnlyDiscoveryDoesNotReadAnUnrelatedQueryCatalog",
]) {
  assert(worker.includes('testcase name="' + test + '()"'));
}
const scenarios = [
  "R5 shared dataset pins",
  "G02 bounded reader",
  "D01 D02 block ",
  "D01 D02 cellGrid ",
  "D07 D08 certified",
  "D12 transfer without grants",
  "D12 detect idle reports",
  "F04 fiscal period and mobile amount block",
  "F04 fiscal period and mobile amount cellGrid",
];
for (const edition of ["oss", "enterprise"]) {
  const build = createHash("sha256")
    .update(readFileSync(profiles[edition].REPORT_JOURNEY_ARTIFACT))
    .digest("hex");
  const result = (summary[edition] = { build });
  const product = JSON.parse(
    readFileSync(dir + "/" + edition + "-final.json", "utf8"),
  );
  assert.equal(product.errors.length, 0);
  const tests = product.suites.flatMap((x) => x.specs);
  assert.equal(tests.length, scenarios.length);
  for (const prefix of scenarios) {
    const spec = tests.find((x) => x.title.startsWith(prefix));
    assert(spec?.ok && spec.tests.length === 1, prefix);
    const [t] = spec.tests;
    assert(
      t.projectName === "chromium" &&
        t.expectedStatus === "passed" &&
        t.status === "expected" &&
        t.results.length === 1 &&
        t.results[0].status === "passed" &&
        t.results[0].retry === 0,
      prefix,
    );
  }
  const reader = readFileSync(dir + "/" + edition + "-reader.jsonl", "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert(reader.pop().done && reader.length === 33);
  assert(
    reader.every(
      (x, i) =>
        x.build === build &&
        x.edition === edition &&
        x.batch === i - 3 &&
        x.ms > 0 &&
        x.bytes > 0 &&
        x.bytes <= 65536 &&
        !x.retry,
    ),
  );
  result.browserP95 = Math.ceil(
    reader
      .slice(3)
      .map((x) => x.ms)
      .sort((a, b) => a - b)[28],
  );
  if (result.browserP95 > 3000)
    failed.push([edition, "browser", result.browserP95]);
  for (const mode of ["small", "large", "audit", "soak"]) {
    const transport = transportDir && ["small", "large"].includes(mode);
    const lines = readFileSync(
      (transport ? transportDir : dir) + "/" + edition + "-" + mode + ".jsonl",
      "utf8",
    )
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    const head = lines.shift();
    assert(
      (!transport || head.host === "127.0.0.1") &&
        head.mode === mode &&
        head.edition === edition &&
        head.build === build &&
        lines.pop().done,
    );
    assert(head.sizes.assets >= (mode === "small" ? 2500 : 5000));
    assert(!lines.some((x) => x.error || x.failure || x.retry));
    if (mode === "audit") {
      assert(
        lines.length === 5 &&
          lines[0].publications >= 3000 &&
          lines[0].revocation &&
          lines[0].reconciled,
      );
      assert.deepEqual(
        lines.slice(1).map((x) => x.scope),
        ["", "impact", "idle", "mine"],
      );
      result.audit = lines;
      continue;
    }
    if (mode === "soak") {
      assert(
        lines.at(-1).time - head.time >= 3600000 &&
          lines.length >= 300 &&
          lines.every(
            (x, i) =>
              x.tick === i &&
              x.time - (i ? lines[i - 1] : head).time < 30000 &&
              x.connections > 0 &&
              x.slow >= 0 &&
              x.queued >= 0 &&
              (i % 6 || x.heap?.length === 2),
          ),
      );
      result.soak = {
        ticks: lines.length,
        elapsed: lines.at(-1).time - head.time,
      };
      for (const k of ["connections", "slow", "queued"])
        result.soak[k] = Math.max(...lines.map((x) => x[k]));
      continue;
    }
    const samples = new Map();
    for (const x of lines) {
      const key = [x.name, x.round, x.c, x.batch, x.lane].join("/");
      assert(
        !samples.has(key) && x.ms > 0 && x.bytes > 0 && x.count >= 0 && x.hash,
      );
      samples.set(key, x);
    }
    result[mode] = {};
    for (const name of [
      "library",
      "business",
      "assets",
      "impact",
      "idle",
      "mine",
    ]) {
      const measurements = (result[mode][name] = {});
      let reference;
      for (const c of [1, 2, 4]) {
        const values = (measurements[c] = []);
        for (const round of [1, 2, 3]) {
          const times = [];
          for (let b = -3; b < 30; b++)
            for (let i = 0; i < c; i++) {
              const key = [name, round, c, b, i].join("/");
              const x = samples.get(key);
              assert(x, key);
              samples.delete(key);
              reference ??= x.hash;
              assert.equal(x.hash, reference, key);
              if (name === "library")
                assert(x.count > 0 && x.count <= 50 && x.bytes <= 65536);
              if (b >= 0) times.push(x.ms);
            }
          const p95 = times.sort((a, b) => a - b)[
            Math.ceil(times.length * 0.95) - 1
          ];
          values.push(Math.ceil(p95));
          if (p95 > 1000) failed.push([edition, mode, name, c, round, p95]);
        }
      }
    }
    assert.equal(samples.size, 0);
  }
}
console.log(
  JSON.stringify(
    {
      transport: transportDir
        ? "ipv4 comparison with shared functional and soak evidence"
        : "initial localhost",
      summary,
      failed,
    },
    null,
    2,
  ),
);
assert.equal(failed.length, 0, "Latency budget exceeded");
