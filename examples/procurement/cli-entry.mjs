import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Release checks must fail closed when the external install is missing or stale.
function entry() {
  const project = process.env.AURA_CLI_PROJECT;
  if (project === undefined) return fileURLToPath(new URL('../../plugins/cli/dist/index.js', import.meta.url));
  assert.ok(isAbsolute(project), 'Provide the absolute consumer project path');
  const dir = join(realpathSync(project), 'node_modules/@auraboot/cli');
  assert.equal(realpathSync(dir), dir, 'Use an installed package, not a linked checkout');
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@auraboot/cli');
  assert.equal(pkg.version, process.env.AURA_CLI_VERSION, 'Unexpected installed CLI version');
  const file = join(dir, 'dist/index.js');
  assert.equal(realpathSync(file), file);
  return file;
}
export const cliEntry = entry();
