// Verify the exact archives selected for release, never a rebuilt CLI.
import { strict as assert } from "node:assert";
import { digest, verifyCli } from "./cli-archive.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [archive, approvedIntegrity, trial, ...extra] = process.argv.slice(2);
assert.ok(archive && !extra.length, "Expected creator.tgz CLI-SRI trial-version");
assert.match(approvedIntegrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
assert.match(trial, /^\d+\.\d+\.\d+-\d+$/);
const member = (name) =>
  execFileSync("tar", ["-xOzf", archive, "package/" + name], {
    maxBuffer: 32 * 1024 * 1024,
  });
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const creator = json("package.json");
const manifest = JSON.parse(member("package.json"));
assert.equal(manifest.name, creator.name);
assert.equal(manifest.version, creator.version);
const cli = json("../../plugins/cli/package.json");
verifyCli(member("dist/cli.tgz"), approvedIntegrity);
assert.ok(member("index.mjs").toString().includes('trial: "' + trial + '"'), "Trial version mismatch");
const get = async (url) => {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
  assert.equal(response.status, 200, url);
  return response;
};
const meta = await (await get("https://registry.npmjs.org/@auraboot%2fcli/" + cli.version)).json();
assert.equal(meta.name, cli.name);
assert.equal(meta.version, cli.version);
assert.equal(meta.dist.integrity, approvedIntegrity);
assert.equal(new URL(meta.dist.tarball).origin, "https://registry.npmjs.org");
assert.equal(digest(Buffer.from(await (await get(meta.dist.tarball)).arrayBuffer())), approvedIntegrity);
const template = member("template/compose.yaml").toString();
for (const file of ["compose.yaml", "compose.cn.yaml"]) {
  const expected = file === "compose.yaml" ? template : template.replaceAll("ghcr.io/", "ccr.ccs.tencentyun.com/");
  assert.equal(await (await get("https://auraboot.com/install/" + trial + "/" + file)).text(), expected);
}
console.log(JSON.stringify({ creator: creator.version, archive: digest(readFileSync(archive)), cli: cli.version, approvedIntegrity, trial }));
