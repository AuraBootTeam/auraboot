import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { assertSameContract, canonicalJson, normalizeDocument } from './contract.mjs';

const snapshot = 'contracts/internal-web-admin/openapi.json';
const types = 'web-admin/app/generated/internal-api/schema.d.ts';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

async function check() {
  const files = git('diff', '--cached', '--no-renames', '--name-only', '-z').split('\0');
  const generated = files.includes(snapshot) || files.includes(types);
  const java = files.filter(file => /^platform\/(?:[^/]+\/)?src\/main\/java\/.*\.java$/.test(file));
  const capture = process.env.AURA_INTERNAL_API_CAPTURE;
  if (!generated && !java.length && !capture) return;

  const raw = git('show', ':' + snapshot);
  const document = JSON.parse(raw);
  if (capture) assertSameContract(document, JSON.parse(readFileSync(capture, 'utf8')));
  if (generated) {
    if (raw !== canonicalJson(normalizeDocument(document))) throw new Error('Noncanonical staged OpenAPI snapshot');
    const { generateTypes } = await import('./toolchain/generate.mjs');
    if (git('show', ':' + types) !== await generateTypes(document)) throw new Error('Staged internal API types are stale');
  }
  if (!capture && !files.includes(snapshot) && java.length) {
    const diff = git('diff', '--cached', '--no-ext-diff', '--no-renames', '-U0', '--', ...java);
    const schemas = document.components?.schemas ?? {};
    for (const line of diff.split('\n')) {
      if (!/^[+-]/.test(line)) continue;
      const record = line.match(/\bpublic\s+record\s+(\w+)/)?.[1];
      if (/^[-+]\s*@(Request|Get|Put|Post|Patch|Delete)Mapping\b/.test(line) ||
          (record && Object.hasOwn(schemas, record))) {
        throw new Error('API declaration changed without a staged snapshot. Stage regenerated files or set AURA_INTERNAL_API_CAPTURE to a fresh Core OpenAPI export for the staged backend.');
      }
    }
  }
}

check().catch(error => {
  console.error(error.message);
  console.error('See contracts/internal-web-admin/README.md for setup and regeneration.');
  process.exitCode = 1;
});
