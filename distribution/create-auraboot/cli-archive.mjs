import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const digest = (bytes) =>
  "sha512-" + createHash("sha512").update(bytes).digest("base64");

export function verifyCli(bytes, integrity) {
  assert.equal(digest(bytes), integrity, "Embedded CLI differs from the approved archive");
  const expected = JSON.parse(
    readFileSync(new URL("../../plugins/cli/package.json", import.meta.url)),
  );
  const manifest = JSON.parse(
    execFileSync("tar", ["-xOzf", "-", "package/package.json"], { input: bytes }),
  );
  assert.equal(manifest.name, expected.name, "Unexpected CLI package");
  assert.equal(manifest.version, expected.version, "Unexpected CLI version");
}
