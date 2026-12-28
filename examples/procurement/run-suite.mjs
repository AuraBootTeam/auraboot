import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function runSuite(ns, actors, dir, repeats = 1) {
  const out = mkdtempSync(join(tmpdir(), 'award-tests-'));
  const credentials = Object.fromEntries(Object.entries(actors).map(([k, v]) => [ns + '_' + k, v]));
  try {
    for (const mode of ['generate', ...Array(repeats).fill('run')]) {
      const result = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL('../../plugins/cli/dist/index.js', import.meta.url)),
          '--json',
          'test',
          mode,
          dir,
          '--suite',
          join(dir, 'award-suite.json'),
          '--api',
          '--out',
          out,
          ...(mode === 'run' ? ['--yes'] : []),
        ],
        { encoding: 'utf8', env: { ...process.env, AURA_TEST_ACTORS: JSON.stringify(credentials) } },
      );
      if (result.status !== 0) throw Error(result.stderr + result.stdout);
      if (mode === 'run') console.error(JSON.stringify(JSON.parse(result.stdout).summary));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
