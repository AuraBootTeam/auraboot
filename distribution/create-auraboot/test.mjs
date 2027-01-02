import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const run = (cwd, ...args) =>
  execFileSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
  });
function create(t, ...flags) {
  const cwd = mkdtempSync(join(tmpdir(), "create-auraboot-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const start = (...args) =>
    run(cwd, join(import.meta.dirname, "index.mjs"), ...args, "--no-install");
  const app = join(cwd, "service");
  start(app, ...flags);
  return { app, start, cwd };
}
test("preserves existing directories, hidden files and symlink targets", (t) => {
  const { app, start, cwd } = create(t);
  assert.throws(() => start(app), /empty real directory/);
  const target = join(cwd, "existing");
  mkdirSync(target);
  symlinkSync(target, join(cwd, "link"));
  assert.throws(() => start("link"), /empty real directory/);
  writeFileSync(join(target, ".keep"), "user");
  assert.throws(() => start(target), /empty real directory/);
  assert.deepEqual(readdirSync(target), [".keep"]);
});
test("pins mirror images, checks the project lock before starting services", (t) => {
  const { app } = create(t, "--cn", "--blank", "--client", "claude");
  const read = (f) => readFileSync(join(app, f), "utf8");
  const guide = read("README.md");
  const steps = [
    "export AURA_API_URL=http://127.0.0.1:3000",
    "pnpm exec aura login --tenant Huachen",
    'pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run',
    'pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes',
  ];
  let position = -1;
  for (const step of steps) {
    const next = guide.indexOf(step);
    assert.ok(next > position, step);
    position = next;
  }
  assert.doesNotMatch(guide, /AURA_PASSWORD=/);
  const lock = JSON.parse(read("runtime.lock.json"));
  assert.equal(lock.client, "claude");
  assert.equal(lock.starter, false);
  const images = read("compose.yaml").match(/image: .+/g);
  assert.equal(images.length, 4);
  for (const image of images)
    assert.match(
      image,
      /^image: ccr\.ccs\.tencentyun\.com\/aurabootteam\/[\w-]+@sha256:[a-f0-9]{64}$/,
    );
  writeFileSync(join(app, "compose.yaml"), "changed");
  assert.throws(() => run(app, "app.mjs", "dev"), /lock mismatch/);
});
test("rejects unknown clients, missing plugins and invalid network overrides", (t) => {
  const { app, start } = create(t);
  assert.throws(
    () => start("invalid", "--client", "unknown"),
    /supported client/,
  );
  assert.throws(() => run(app, "app.mjs", "apply", ".."), /Select a plugin/);
  assert.throws(
    () =>
      execFileSync(process.execPath, ["app.mjs", "dev"], {
        cwd: app,
        env: { ...process.env, AURA_DEV_SUBNET: "bad" },
        stdio: "pipe",
      }),
    /IPv4 CIDR/,
  );
});

test("ships the local development instructions in a generated project", (t) => {
  const { app } = create(t, "--blank");
  const instructions = readFileSync(join(app, "AGENTS.md"), "utf8");
  assert.match(instructions, /pnpm exec aura schema/);
  assert.match(instructions, /pnpm check/);
  assert.match(instructions, /Never derive approval automatically/);
});

test("resolves only declared local dependencies and rejects missing or ambiguous IDs", (t) => {
  const { app } = create(t, "--blank");
  const plugin = (name, pluginId, dependencies = []) => {
    const dir = join(app, "plugins", name);
    mkdirSync(dir);
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ pluginId, dependencies }));
  };
  plugin("child", "corp.child", [{ pluginId: "corp.parent", version: "^1" }]);
  assert.throws(() => run(app, "app.mjs", "bundle", "child"), /requires corp.parent/);
  plugin("parent", "corp.parent", ["corp.base"]);
  assert.throws(() => run(app, "app.mjs", "bundle", "child"), /requires corp.base/);
  plugin("base", "corp.base");
  plugin("unrelated", "corp.other", ["missing"]);
  const bin = join(app, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "aura"), '#!/usr/bin/env node\nconsole.log(process.argv.slice(2).join(" "))', { mode: 0o755 });
  const calls = run(app, "app.mjs", "bundle", "child").trim().split("\n");
  assert.equal(calls.length, 2);
  for (const call of calls)
    assert.match(call, /--dependency plugins\/parent --dependency plugins\/base$/);
  plugin("duplicate", "corp.base");
  assert.throws(() => run(app, "app.mjs", "bundle", "child"), /duplicate plugin ID/);
});

test("release CLI must match both the receipt and package identity", async (t) => {
  const { digest, verifyCli } = await import("./cli-archive.mjs");
  const cli = readFileSync(join(import.meta.dirname, "dist/cli.tgz"));
  verifyCli(cli, digest(cli));
  assert.throws(() => verifyCli(cli, digest(Buffer.from("other"))), /differs/);
  const dir = mkdtempSync(join(tmpdir(), "creator-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "package"));
  for (const [name, error] of [
    ["unrelated", /Unexpected CLI package/],
    ["@auraboot/cli", /Unexpected CLI version/],
  ]) {
    writeFileSync(join(dir, "package/package.json"), JSON.stringify({ name, version: "0.0.0" }));
    const bytes = execFileSync("tar", ["-czf", "-", "package/package.json"], { cwd: dir });
    assert.throws(() => verifyCli(bytes, digest(bytes)), error);
  }
});
