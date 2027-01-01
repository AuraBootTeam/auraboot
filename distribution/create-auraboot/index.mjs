#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { constants } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    client: { type: "string", default: "codex" },
    cn: { type: "boolean" },
    help: { type: "boolean" },
    "no-install": { type: "boolean" },
    blank: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "create-auraboot <empty-directory> [--client codex|claude|cursor] [--cn] [--blank] [--no-install]",
  );
  process.exit(0);
}
if (
  positionals.length !== 1 ||
  !positionals[0] ||
  !["codex", "claude", "cursor"].includes(values.client)
)
  throw Error(
    "Provide one target directory and a supported client. See --help.",
  );
const dir = resolve(positionals[0]);
const name = basename(dir).toLowerCase();
if (!/^[a-z][a-z0-9_-]{0,62}$/.test(name))
  throw Error("Use a short application directory name starting with a letter.");
const source = import.meta.dirname;
const cli = readFileSync(join(source, "dist/cli.tgz"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
let compose = readFileSync(join(source, "template/compose.yaml"), "utf8");
if (values.cn)
  compose = compose.replaceAll("ghcr.io/", "ccr.ccs.tencentyun.com/");
const stat = lstatSync(dir, { throwIfNoEntry: false });
if (stat && (!stat.isDirectory() || readdirSync(dir).length))
  throw Error("Expected an empty real directory. No files changed.");
if (!stat) mkdirSync(dir);
const write = (file, content) =>
  writeFileSync(join(dir, file), content, { flag: "wx" });
const json = (path, obj) => write(path, JSON.stringify(obj, null, 2) + "\n");
mkdirSync(join(dir, "tools"));
mkdirSync(join(dir, "plugins"));
mkdirSync(join(dir, "tests"));
write("tools/cli.tgz", cli);
write("compose.yaml", compose);
for (const file of ["AGENTS.md", "README.md", "app.mjs"])
  copyFileSync(
    join(source, "template", file === "AGENTS.md" ? "AGENTS.md.template" : file),
    join(dir, file),
    constants.COPYFILE_EXCL,
  );
write(".gitignore", "node_modules/\n.env*\n.aura/\n**/.aura/\n*.log\n");
json("runtime.lock.json", {
  schema: 1,
  trial: "1.0.0-3",
  cliSha256: digest(cli),
  composeSha256: digest(compose),
  client: values.client,
  starter: !values.blank,
});
json("package.json", {
  name,
  version: "0.1.0",
  private: true,
  type: "module",
  packageManager: "pnpm@9.15.9",
  scripts: Object.fromEntries(
    ["setup", "dev", "stop", "check", "plan", "apply", "verify", "bundle"].map(
      (k) => [k, "node app.mjs " + k],
    ),
  ),
  devDependencies: { "@auraboot/cli": "file:tools/cli.tgz" },
});
if (!values["no-install"]) {
  execFileSync("pnpm", ["install", "--ignore-scripts"], {
    cwd: dir,
    stdio: "inherit",
  });
  execFileSync(process.execPath, ["app.mjs", "setup"], {
    cwd: dir,
    stdio: "inherit",
  });
}
console.log(
  "Created " +
    dir +
    ". " +
    (values["no-install"]
      ? "Run pnpm install --ignore-scripts and pnpm run setup first. "
      : "") +
    "Run pnpm dev inside the project. After web setup, follow README.md to sign in with the CLI before importing plugins.",
);
