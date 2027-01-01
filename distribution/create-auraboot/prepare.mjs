import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verifyCli } from "./cli-archive.mjs";

function localBuild() {
  const stage = mkdtempSync(join(tmpdir(), "aura-tools-"));
  try {
    execFileSync("npm", ["pack", "--pack-destination", stage], {
      cwd: "../../plugins/cli",
      stdio: "inherit",
    });
    const { version } = JSON.parse(
      readFileSync("../../plugins/cli/package.json", "utf8"),
    );
    return readFileSync(join(stage, "auraboot-cli-" + version + ".tgz"));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function cliArchive() {
  const { AURA_CLI_ARCHIVE: path, AURA_CLI_INTEGRITY: integrity } = process.env;
  if (path === undefined && integrity === undefined) return localBuild();
  if (!path || !integrity)
    throw Error("Provide both AURA_CLI_ARCHIVE and AURA_CLI_INTEGRITY");
  const bytes = readFileSync(path);
  verifyCli(bytes, integrity);
  return bytes;
}

const bytes = cliArchive();
mkdirSync("dist", { recursive: true });
writeFileSync("dist/cli.tgz", bytes);
for (const file of ["LICENSE.txt", "NOTICE", "LICENSE-SCOPE.md"])
  copyFileSync("../../" + file, file);
