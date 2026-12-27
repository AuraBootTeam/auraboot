// Pre-specified, independent sessions. Never discard a window after it has started.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs"),
  assert = require("node:assert/strict");
const dir = process.argv[2];
const read = (name) =>
  fs
    .readFileSync(dir + "/" + name, "utf8")
    .trim()
    .split("\n");
const start = JSON.parse(read("soak/oss.jsonl")[0]).start;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function sample(i) {
  const target = start + (10 + i * 9) * 60000;
  if (Date.now() < target) await pause(target - Date.now());
  assert(Date.now() < target + 180000, "missed window");
  let recent;
  do {
    recent = read("database.jsonl").slice(-3).map(JSON.parse);
    assert(recent.length === 3 && Date.now() - recent.at(-1).at < 15000);
    assert(recent.every((s) => s.foreign === 0));
    if (recent.every((s) => s.busy < 0.55)) break;
    await pause(5000);
  } while (Date.now() < target + 120000);
  const label = "window" + (i + 1);
  const begin = Date.now();
  const run = spawnSync(
    process.execPath,
    [__dirname + "/paired.cjs", dir, dir + "/ladder", label],
    { stdio: "inherit" },
  );
  assert.equal(run.status, 0);
  fs.appendFileSync(
    dir + "/windows.jsonl",
    JSON.stringify({
      label,
      target,
      begin,
      end: Date.now(),
      preflight: recent.map((s) => s.busy),
    }) + "\n",
  );
}
(async () => {
  for (let i = 0; i < 5; i++) await sample(i);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
