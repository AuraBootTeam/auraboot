import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stage = mkdtempSync(join(tmpdir(), "aura-tools-"));
try {
  execFileSync("npm", ["pack", "--pack-destination", stage], {
    cwd: "../../plugins/cli",
    stdio: "inherit",
  });
  const { version } = JSON.parse(
    readFileSync("../../plugins/cli/package.json", "utf8"),
  );
  mkdirSync("dist", { recursive: true });
  copyFileSync(join(stage, "auraboot-cli-" + version + ".tgz"), "dist/cli.tgz");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
for (const file of ["LICENSE.txt", "NOTICE", "LICENSE-SCOPE.md"])
  copyFileSync("../../" + file, file);
