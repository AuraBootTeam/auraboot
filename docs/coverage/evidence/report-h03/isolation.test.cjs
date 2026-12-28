const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  aligned,
  verifyProfiles,
  priorAlerts,
  verifyRun,
} = require("./isolation.cjs");
const slots = ["oss", "ossC", "enterprise", "enterpriseC"];
const rows = (fn) => Object.fromEntries(slots.map((s, i) => [s, fn(s, i)]));
const seed = () =>
  rows(() => ({
    jobs: 5000,
    grants: 900,
    runs: 5000,
    attempts: 5000,
    pending: 0,
    bytes: 40000000,
  }));
test("rejects even one extra pilot job, grant, byte or pending item", () => {
  aligned(seed());
  for (const key of Object.keys(seed().oss)) {
    const data = seed();
    data.oss[key]++;
    assert.throws(() => aligned(data));
  }
});
test("requires private storage, distinct resources and a nondefault database port", () => {
  const p = rows((s, i) => ({
    PG_HOST: "localhost",
    PG_PORT: "17453",
    PG_DB: s,
    BE_PORT: 17000 + i,
    BFF_PORT: 15000 + i,
    SPRING_DATA_REDIS_PORT: 14000 + i,
    PW_ADMIN_STORAGE_STATE: s,
    PLAYWRIGHT_BASE_URL: "http://127.0.0.1:" + (16000 + i),
  }));
  verifyProfiles(p);
  for (const key of Object.keys(p.oss)) {
    const q = structuredClone(p);
    q.oss[key] =
      key === "PG_HOST" ? "remote" : key === "PG_PORT" ? 5432 : p.ossC[key];
    assert.throws(() => verifyProfiles(q));
  }
});
test("keeps all seven previous alerts independently of the new threshold", () => {
  const cases = priorAlerts();
  assert.equal(
    new Set(cases.map((c) => [c.ed, c.kind, c.level, c.round].join("/"))).size,
    7,
  );
  assert.equal(cases.filter((c) => c.kind === "export").length, 2);
});
test("rejects scale drift, competing sessions or partial monitoring", () => {
  const baseline = {
    guard: { locked: true, port: "17453" },
    initial: seed(),
    ready: seed(),
  };
  for (const item of Object.values(baseline.ready))
    Object.assign(item, { jobs: 5132, attempts: 5132, runs: 5002 });
  const soak = rows(() => ({ jobs: [5132, 5132] }));
  const check = (a, b) =>
    verifyRun(
      baseline,
      soak,
      [
        { at: 0, foreign: 0 },
        { at: a, foreign: b },
      ],
      [100],
      [5000],
    );
  check(5100, 0);
  for (const args of [
    [4999, 0],
    [5100, 1],
    [16000, 0],
  ])
    assert.throws(() => check(...args));
  soak.enterpriseC.jobs[1]++;
  assert.throws(() => check(5100, 0));
});
test("decomposes individual reads without double counting the original export", () => {
  const { split } = require("./tails.cjs");
  assert.deepEqual(split({ queue: 10, execution: 4, ms: 20 }, "export"), {
    queue: 10,
    execution: 4,
    ms: 20,
    outside: 6,
  });
  assert.deepEqual(
    split(
      {
        queue: 100,
        execution: 70,
        ms: 30,
        authorize: 9,
        recheck: 10,
        query: 1,
        connection: 2,
        verify: 3,
      },
      "large-random",
    ),
    { ms: 30, access: 19, artifact: 6, outside: 5 },
  );
});
