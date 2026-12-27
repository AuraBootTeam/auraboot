const assert = require("node:assert/strict");
const fs = require("node:fs"),
  crypto = require("node:crypto");
const slots = ["oss", "ossC", "enterprise", "enterpriseC"],
  kinds = [
    "small-fixed",
    "small-random",
    "large-fixed",
    "large-random",
    "export",
  ];
const json = (path) => JSON.parse(fs.readFileSync(path, "utf8"));
const lines = (path) =>
  fs
    .readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
const digest = (path) =>
  crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const p95 = (a) => [...a].sort((a, b) => a - b)[Math.ceil(0.95 * a.length) - 1];
function valid(n) {
  assert(Number.isFinite(n) && n >= 0, "invalid duration or counter");
}
function tag(t, slot, expected) {
  assert.equal(t.slot, slot);
  assert.match(t.build, /^[a-f0-9]{64}$/);
  assert.match(t.group, /^[\w.-]+$/);
  assert(Number.isInteger(t.pid) && t.pid > 0);
  assert.deepEqual(t, expected, "mixed build, process or test group");
}
function id(v) {
  assert.match(v, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
}
function stages(x) {
  for (const k of ["ms", "queue", "execution"]) valid(x[k]);
  assert(x.ms > 0 && x.bytes > 0);
  id(x.job);
}
const phases = [
  "client",
  "authorize",
  "connection",
  "query",
  "verify",
  "recheck",
];
function read(x) {
  stages(x);
  for (const k of phases) valid(x[k]);
}
function metrics(m) {
  for (const k of [
    "jobs",
    "connections",
    "heapKiB",
    "gcSeconds",
    "size",
    "pending",
  ])
    valid(m[k]);
  assert(m.heapKiB > 0 && m.connections > 0 && m.jobs > 0);
}
function soak(rows, t) {
  const head = rows.at(0),
    end = rows.at(-1),
    jobs = new Set();
  tag(head.tag, t.slot, t);
  const ticks = rows.slice(1, -1);
  assert(
    ticks.length >= 301 &&
      end.elapsed >= 3600000 &&
      ticks.at(-1).offset >= 3600000,
    "short soak",
  );
  metrics(head.first);
  metrics(end.end);
  assert.equal(end.end.pending, 0, "unfinished exports");
  assert(end.elapsed >= ticks.at(-1).offset - 1);
  const history = new Set([ticks[0].read.job]);
  if (!t.slot.endsWith("C"))
    assert(end.end.jobs >= head.first.jobs + ticks.length, "missing growth");
  const samples = [head.first];
  for (const [i, r] of ticks.entries()) {
    assert.equal(r.i, i);
    const gap = r.offset - (ticks[i - 1]?.offset ?? 0);
    assert(gap >= 0 && gap <= 60000);
    read(r.read);
    read(r.check);
    valid(r.ms);
    assert(history.has(r.read.job), "unknown historical file");
    if (!t.slot.endsWith("C")) history.add(r.check.job);
    assert(!jobs.has(r.check.job), "export retry mixed into soak");
    jobs.add(r.check.job);
    if (i % 5 === 0) {
      metrics(r.metrics);
      samples.push(r.metrics);
    }
  }
  const range = (k) => [
    Math.min(...samples.map((s) => s[k])),
    Math.max(...samples.map((s) => s[k])),
  ];
  return {
    seconds: Math.floor(end.elapsed / 1000),
    ticks: ticks.length,
    gcSeconds: end.end.gcSeconds - head.first.gcSeconds,
    maxIntervalMs: Math.max(
      ...ticks.slice(1).map((r, i) => r.offset - ticks[i].offset),
    ),
    connections: range("connections"),
    heapKiB: range("heapKiB"),
    pending: range("pending"),
    jobs: [head.first.jobs, end.end.jobs],
    physicalBytes: [head.first.size, end.end.size],
    exportP95: p95(ticks.map((x) => x.ms)),
    readP95: p95(ticks.flatMap((x) => [x.read.ms, x.check.ms])),
    slowArtifactQueries: ticks
      .flatMap((x) => [x.read, x.check])
      .filter((d) => d.query >= 250).length,
  };
}
function block(rows, manifest, exports) {
  assert.equal(rows.length, 33, "missing batch or retry");
  const { kind, level } = rows[0];
  const [size, mode] = kind.split("-"),
    deck = new Set();
  for (const [i, row] of rows.entries()) {
    assert.equal(row.b, i - 3, "unexpected batch order");
    assert.equal(row.samples.length, level);
    assert(Number.isSafeInteger(row.at));
    if (deck.size === 64) deck.clear();
    for (const x of row.samples) {
      if (kind === "export") {
        stages(x);
        assert(!exports.has(x.job), "duplicate export");
        exports.add(x.job);
      } else {
        read(x);
        const pos = manifest[size].indexOf(x.job);
        if (mode === "fixed") assert.equal(pos, 0);
        else {
          assert(pos > 0 && !deck.has(x.job), "invalid random sample");
          deck.add(x.job);
        }
      }
      assert(
        size === "large" ? x.bytes > 90000 : x.bytes > 5000 && x.bytes < 10000,
      );
    }
  }
  const measured = rows.slice(3).flatMap((x) => x.samples);
  const fields = [
    "ms",
    "queue",
    "execution",
    ...(kind === "export" ? [] : phases),
  ];
  return Object.fromEntries(
    fields.map((k) => [k, p95(measured.map((x) => x[k]))]),
  );
}
function compare(data, manifests) {
  const groups = new Map(),
    exports = new Set();
  for (const b of data) {
    const key = [b.slot, b.kind, b.level, b.round, b.repeat].join(":");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  const results = [];
  for (const ed of ["oss", "enterprise"])
    for (const kind of kinds)
      for (const level of [1, 2, 4])
        for (const round of [1, 2, 3]) {
          const item = {
            ed,
            kind,
            level,
            round,
            budget: kind === "export" ? 5000 : 1000,
            pairs: [],
          };
          for (const repeat of [0, 1]) {
            const pair = {};
            for (const slot of [ed, ed + "C"]) {
              const key = [slot, kind, level, round, repeat].join(":");
              assert(
                groups.has(key),
                "missing scale, edition, control or required repeat " + key,
              );
              const rows = groups.get(key);
              pair[slot === ed ? "growth" : "control"] = block(
                rows,
                manifests[slot],
                exports,
              );
              groups.delete(key);
            }
            const { growth: g, control: c } = pair;
            pair.absolute = Math.max(g.ms, c.ms) > item.budget;
            pair.relative = g.ms / c.ms > 1.2;
            item.pairs.push(pair);
            if (!pair.absolute && !pair.relative) break;
          }
          results.push(item);
        }
  assert.equal(groups.size, 0, "unrequested retry or extra scale");
  return results;
}
function matched(data, manifests, comparisons) {
  const exports = new Set();
  let pos = 0;
  for (const item of comparisons) {
    if (item.pairs.length === 1) continue;
    const { ed, level, round, kind } = item,
      control = ed + "C";
    const pair = { [ed]: [], [control]: [] };
    for (let b = -3; b < 30; b++) {
      for (const slot of b % 2 === 0 ? [ed, control] : [control, ed]) {
        const r = data[pos++];
        assert.deepEqual(
          [r.slot, r.kind, r.level, r.round, r.b],
          [slot, kind, level, round, b],
        );
        pair[slot].push(r);
      }
      if (kind !== "export") {
        const ids = (k) =>
          pair[k]
            .at(-1)
            .samples.map((x) =>
              manifests[k][kind.split("-")[0]].indexOf(x.job),
            );
        assert.deepEqual(ids(ed), ids(control));
      }
    }
    const growth = block(pair[ed], manifests[ed], exports),
      fixed = block(pair[control], manifests[control], exports);
    item.matched = {
      growth,
      control: fixed,
      relative: growth.ms > fixed.ms * 1.2,
      absolute: Math.max(growth.ms, fixed.ms) > item.budget,
    };
  }
  assert.equal(data.length, pos, "unrequested matched batch");
}
function gate(dir) {
  const starts = [],
    ends = [];
  const root = dir + "/ladder/",
    done = json(root + "completed.json"),
    manifests = {},
    summary = { editions: {}, soak: {}, bursts: {}, recovery: {} };
  assert.equal(new Set(slots.map((k) => done[k].pid)).size, 4);
  assert.equal(new Set(slots.map((k) => done[k].group)).size, 1);
  for (const slot of slots) {
    const m = (manifests[slot] = json(root + slot + ".json"));
    const { drain, ...identity } = done[slot];
    tag(m.tag, slot, identity);
    valid(drain);
    assert(drain <= 120000);
    id(m.run);
    for (const k of ["small", "large"]) {
      assert.equal(m[k].length, 65);
      m[k].forEach(id);
    }
    assert.equal(new Set([...m.small, ...m.large]).size, 130);
    const rows = lines(dir + "/soak/" + slot + ".jsonl");
    summary.soak[slot] = soak(rows, identity);
    starts.push(rows[0].start);
    ends.push(rows[0].start + rows.at(-1).elapsed);
    const b = json(root + slot + "-burst.json");
    tag(b.tag, slot, identity);
    valid(b.drainedMs);
    assert(b.peak > 0 && b.drainedMs <= 120000);
    assert.equal(b.verified.length, 16);
    assert.equal(new Set(b.verified.map((x) => x.job)).size, 16);
    for (const x of b.verified) {
      id(x.job);
      valid(x.ms);
      valid(x.queue);
      valid(x.execution);
    }
    summary.bursts[slot] = { peak: b.peak, ms: b.drainedMs };
  }
  for (const ed of ["oss", "enterprise"]) {
    assert.equal(done[ed].build, done[ed + "C"].build);
    summary.editions[ed] = done[ed].build;
    const f = json(dir + "/fault/" + ed + ".json");
    assert.equal(f.build, done[ed].build);
    assert.equal(f.ed, ed);
    assert.deepEqual(f.exits, ["SIGKILL", "SIGKILL"]);
    assert.deepEqual(f.attempts, ["LEASE_LOST", "SUCCEEDED"]);
    assert.equal(f.staleStatus, 409);
    assert.equal(f.ledger, 1);
    assert.equal(f.keys.length, 2);
    id(f.keys[0]);
    assert.equal(f.keys[0], f.keys[1]);
    valid(f.recoveryMs);
    summary.recovery[ed] = {
      ms: f.recoveryMs,
      attempts: f.attempts,
      stale: f.staleStatus,
      exits: f.exits.length,
      callbacks: f.keys.length,
      accepted: f.ledger,
    };
  }
  const batches = lines(root + "batches.jsonl");
  summary.comparisons = compare(batches, manifests);
  const extra = lines(root + "matched.jsonl");
  matched(extra, manifests, summary.comparisons);
  summary.matchedDigest = digest(root + "matched.jsonl");
  summary.additionalSamples = extra.reduce((n, b) => n + b.samples.length, 0);
  summary.attempts = batches.reduce((n, b) => n + b.samples.length, 0);
  summary.rawDigest = digest(root + "batches.jsonl");
  const db = lines(dir + "/database.jsonl");
  assert(db.length >= 2 && db.every((x) => x.connections.length === 4));
  const counts = db.flatMap((x) => x.connections);
  counts.forEach((x) => {
    valid(x.slow);
    valid(x.connections);
    valid(x.locks);
  });
  const last = db.filter((x) => x.sql).at(-1).sql;
  assert.equal(new Set(last.map((row) => row.datname + row.phase)).size, 16);
  summary.database = {
    from: db[0].at,
    to: db.at(-1).at,
    samples: db.length,
    maxSlow: Math.max(...counts.map((x) => x.slow)),
    maxLockWaits: Math.max(...counts.map((x) => x.locks)),
    loadP95: p95(db.map((x) => x.load)),
    cores: db[0].cores,
    statements: last.map(({ datname, ...row }) => ({
      ...row,
      slot:
        datname.split("_").pop() + (datname.includes("_control_") ? "C" : ""),
    })),
  };
  summary.evidence = Object.fromEntries(
    [
      ...slots.flatMap((k) => [
        "soak/" + k + ".jsonl",
        "ladder/" + k + ".json",
        "ladder/" + k + "-burst.json",
      ]),
      "ladder/completed.json",
      "database.jsonl",
      "fault/oss.json",
      "fault/enterprise.json",
    ].map((k) => [k, digest(dir + "/" + k)]),
  );
  if (process.env.H03_EXCLUSIVE || fs.existsSync(dir + "/baseline.json")) {
    const { priorAlerts, verifyRun } = require("./isolation.cjs");
    const baseline = json(dir + "/baseline.json");
    verifyRun(baseline, summary.soak, db, starts, ends);
    summary.baseline = baseline;
    summary.database.busyP95 = p95(db.slice(1).map((r) => r.busy));
    summary.database.foreignSessions = Math.max(...db.map((r) => r.foreign));
    const original = priorAlerts();
    const history = lines(root + "historical.jsonl");
    matched(history, manifests, original);
    summary.evidence["windows.jsonl"] = digest(dir + "/windows.jsonl");
    const windows = lines(dir + "/windows.jsonl");
    assert.equal(windows.length, 5);
    summary.windows = windows.map((w, i) => {
      assert.equal(w.label, "window" + (i + 1));
      assert.equal(w.target, starts[0] + (10 + i * 9) * 60000);
      assert(
        w.begin >= w.target - 10 &&
          w.begin < w.target + 180000 &&
          w.end > w.begin &&
          w.end < Math.min(...ends),
      );
      assert.equal(w.preflight.length, 3);
      const path = "ladder/" + w.label + ".jsonl";
      const input = lines(dir + "/" + path);
      assert(input.every((s) => s.at >= w.begin && s.at <= w.end));
      summary.evidence[path] = digest(dir + "/" + path);
      const items = priorAlerts();
      matched(input, manifests, items);
      const busy = db
        .filter((r) => r.at >= w.begin && r.at <= w.end)
        .map((r) => r.busy);
      assert(busy.length);
      return {
        ...w,
        busyP95: p95(busy),
        quietStart: w.preflight.every((v) => v < 0.55),
        items: items.map((x) => [x.matched.growth.ms, x.matched.control.ms]),
      };
    });
    for (const [i, group] of original.entries()) {
      const values = summary.windows.map((w) => w.items[i]);
      const ratios = values.map(([g, c]) => g / c).sort((a, b) => a - b);
      group.trend = {
        medianRatio: ratios[2],
        alerts: ratios.filter((x) => x > 1.2).length,
        peak: Math.max(...values.flat()),
      };
    }
    summary.historical = original;
    summary.historicalSamples = history.reduce(
      (n, r) => n + r.samples.length,
      0,
    );
    summary.evidence["ladder/historical.jsonl"] = digest(
      root + "historical.jsonl",
    );
    summary.evidence["baseline.json"] = digest(dir + "/baseline.json");
  }
  summary.capacity =
    summary.historical?.some(
      (x) =>
        x.matched.absolute ||
        x.matched.relative ||
        x.trend.alerts > 0 ||
        x.trend.peak > x.budget,
    ) ||
    Object.values(summary.soak).some(
      (x) => x.readP95 > 1000 || x.exportP95 > 5000,
    ) ||
    summary.comparisons.some((x) =>
      x.pairs.some((p) => p.relative || p.absolute),
    )
      ? "REVIEW"
      : "PASS";
  return summary;
}
module.exports = { tag, soak, block, compare, matched, gate };
if (require.main === module) {
  const summary = gate(process.argv[2]);
  fs.writeFileSync(process.argv[3], JSON.stringify(summary, null, 2) + "\n");
  console.log(summary.capacity);
  if (summary.capacity !== "PASS") process.exitCode = 2;
}
