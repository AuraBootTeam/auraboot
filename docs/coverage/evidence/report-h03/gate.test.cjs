const test = require("node:test"),
  assert = require("node:assert/strict");
const { tag, soak, block, compare } = require("./gate.cjs");
const run = { build: "a".repeat(64), pid: 1, slot: "oss", group: "r1" };
test("rejects missing or changed build identity, edition and process", () => {
  tag(run, "oss", run);
  for (const overrides of [
    { build: undefined },
    { build: "b".repeat(64) },
    { pid: 2 },
    { slot: "enterprise" },
    { group: "r2" },
  ])
    assert.throws(() => tag({ ...run, ...overrides }, "oss", run));
});
test("rejects short or sparse soak evidence", () => {
  assert.throws(
    () => soak([{ tag: run }, { elapsed: 3599999 }], run),
    /short soak/,
  );
  assert.throws(
    () => soak([{ tag: run }, { elapsed: 3600000 }], run),
    /short soak/,
  );
});
test("requires both editions, both sizes, all levels and rounds", () => {
  assert.throws(() => compare([], {}), /missing scale/);
});
function trial() {
  return Array.from({ length: 33 }, (_, i) => ({
    level: 1,
    kind: "export",
    b: i - 3,
    at: Date.now(),
    samples: [
      {
        job: "00000000-0000-0000-0000-" + String(i).padStart(12, "0"),
        bytes: 6100,
        ms: i < 3 ? 9900 : i,
        queue: 32,
        execution: 40,
      },
    ],
  }));
}
test("does not pool warmup, extra attempts or duplicated jobs", () => {
  const rows = trial();
  assert.equal(block(rows, {}, new Set()).ms, 31);
  assert.throws(() => block(rows.slice(1), {}, new Set()));
  assert.throws(() => block([...rows, rows.at(-1)], {}, new Set()));
  rows[6].samples = rows[5].samples;
  assert.throws(() => block(rows, {}, new Set()), /duplicate export/);
});
test("rejects missing queue timing or incorrect size bucket", () => {
  const rows = trial();
  rows[4].samples[0].bytes = 120000;
  assert.throws(() => block(rows, {}, new Set()));
  rows[4].samples[0].bytes = 6100;
  delete rows[4].samples[0].queue;
  assert.throws(() => block(rows, {}, new Set()));
});
