import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

process.chdir(import.meta.dirname);
const [command, ...args] = process.argv.slice(2);
const lock = JSON.parse(readFileSync("runtime.lock.json", "utf8"));
const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
if (
  lock.schema !== 1 ||
  lock.cliSha256 !== hash("tools/cli.tgz") ||
  lock.composeSha256 !== hash("compose.yaml")
)
  throw Error(
    "Runtime lock mismatch. Restore the locked files before running this project.",
  );
const names = () =>
  readdirSync("plugins", { withFileTypes: true })
    .filter(
      (e) =>
        e.isDirectory() && existsSync(join("plugins", e.name, "plugin.json")),
    )
    .map((e) => e.name);
const run = (bin, ...argv) => execFileSync(bin, argv, { stdio: "inherit" });
const binary = resolve("node_modules/.bin/aura");
const aura = (...argv) => run(binary, ...argv);
// Forward only the declared closure. CLI validation enforces versions and cycles.
function dependencies(dir) {
  const byId = new Map();
  for (const name of names().sort()) {
    const path = join("plugins", name);
    const manifest = JSON.parse(readFileSync(join(path, "plugin.json"), "utf8"));
    const id = manifest.pluginId;
    if (!id || byId.has(id)) throw Error("Missing or duplicate plugin ID in " + path);
    byId.set(id, { path, manifest });
  }
  const visited = new Set([dir]);
  const flags = [];
  function visit(manifest) {
    for (const dep of manifest.dependencies ?? []) {
      const id = typeof dep === "string" ? dep : dep.pluginId;
      const entry = byId.get(id);
      if (!entry) throw Error("Missing dependency: " + manifest.pluginId + " requires " + id);
      if (visited.has(entry.path)) continue;
      visited.add(entry.path);
      flags.push("--dependency", entry.path);
      visit(entry.manifest);
    }
  }
  visit(JSON.parse(readFileSync(join(dir, "plugin.json"), "utf8")));
  return flags;
}
const validate = (dir) =>
  aura("plugin", "validate", dir, "--strict", "--json", ...dependencies(dir));
if (command === "setup") {
  aura("skills", "install", "--client", lock.client, "--root", ".");
  aura("skills", "check", "--client", lock.client, "--root", ".");
  if (lock.starter && !existsSync("plugins/tickets")) {
    process.chdir("plugins");
    aura(
      "plugin",
      "init",
      "tickets",
      "--non-interactive",
      "--plugin-id",
      "com.example.tickets",
      "--namespace",
      "tix",
      "--display-name",
      "Tickets",
      "--plugin-type",
      "config",
      "--ide",
    );
    process.chdir("..");
    for (const type of ["commands", "pages"])
      aura("dsl", "scaffold", type, "tix_sample", "--dir", "plugins/tickets");
    validate("plugins/tickets");
  }
} else if (command === "dev" || command === "stop") {
  const port = process.env.AURABOOT_PORT || "3000";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw Error("Invalid AURABOOT_PORT");
  const project = "aura-" + hashPath(process.cwd());
  const dockerArgs = ["compose", "-p", project, "-f", "compose.yaml"];
  const subnet = process.env.AURA_DEV_SUBNET;
  if (subnet) {
    const [ip, prefix, ...rest] = subnet.split("/");
    if (
      !isIPv4(ip) ||
      rest.length ||
      !/^([1-2][0-9]|30)$/.test(prefix) ||
      Number(prefix) > 28
    )
      throw Error(
        "Expected AURA_DEV_SUBNET in IPv4 CIDR notation, /10 through /28",
      );
    runCompose(
      dockerArgs,
      JSON.stringify({
        networks: { default: { ipam: { config: [{ subnet }] } } },
      }),
    );
  } else runCompose(dockerArgs);
  function runCompose(argv, input) {
    execFileSync(
      "docker",
      [
        ...argv,
        ...(input ? ["-f", "-"] : []),
        ...(command === "dev" ? ["up", "-d", "--wait"] : ["stop"]),
      ],
      { input, stdio: ["pipe", "inherit", "inherit"] },
    );
  }
  if (command === "dev")
    console.log(
      "Open http://127.0.0.1:" +
        port +
        " and choose a blank workspace or the official demo on first use.",
    );
} else if (command === "check") {
  if (!names().length)
    throw Error("No plugin found. Create a plugin under plugins/ first.");
  for (const name of names()) validate(join("plugins", name));
} else if (["bundle", "plan", "apply", "verify"].includes(command)) {
  const [name, approval] = args;
  if (!names().includes(name))
    throw Error("Select a plugin directory under plugins/.");
  const dir = join("plugins", name);
  validate(dir);
  if (command === "bundle") aura("plugin", "build", dir, ...dependencies(dir));
  else {
    const tenant = process.env.AURA_TEST_TENANT;
    if (!tenant || !process.env.AURA_API_URL)
      throw Error(
        "Set AURA_API_URL and AURA_TEST_TENANT for the intended instance.",
      );
    if (command === "apply" && !approval)
      throw Error("Provide the plan digest after review.");
    aura(
      "plugin",
      command,
      dir,
      ...dependencies(dir),
      "--expect-tenant",
      tenant,
      ...(command === "apply" ? ["--approve", approval, "--yes"] : []),
    );
  }
} else throw Error("Unknown project command");
function hashPath(path) {
  return createHash("sha256").update(path).digest("hex").slice(0, 18);
}
