import { readRegularFile } from '../utils/local-files.js';
import { BusinessTests, businessSuite } from './suite.js';
import { scenario, RelatedTests } from './scenario.js';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { Command } from 'commander';
import { loadPlugin } from '../utils/plugin-loader.js';
import { localReport, localFailure } from '../output/local-report.js';

export function renderTests(
  dir: string,
  options: { suite?: string; model?: string; api?: boolean; playwright?: boolean },
) {
  const plugin = loadPlugin(dir);
  if (options.suite) {
    if (options.model || options.playwright) throw Error('Use --suite with API tests only');
    return businessSuite(plugin, JSON.parse(readFileSync(options.suite, 'utf8')));
  }
  const { resourceFiles } = plugin;
  const get = (name: string) => resourceFiles.get(name) ?? [];
  const browser = !!options.playwright || !options.api;
  const files = new Map<string, string>();
  for (const cmd of get('commands')) {
    const model = cmd.modelCode;
    if (
      cmd.type !== 'create' ||
      (options.model && model !== options.model) ||
      !/^[a-zA-Z][\w-]*$/.test(model) ||
      !/^[\w:-]+$/.test(cmd.code)
    )
      continue;
    if (
      options.model &&
      (get('commands').some((c) => c.modelCode === model && c.type === 'state_transition') ||
        get('bindings').some(
          (b) =>
            b.modelCode === model &&
            get('fields').some(
              (f) =>
                f.code === b.fieldCode &&
                f.dataType === 'reference' &&
                (f.constraints?.required || b.required),
            ),
        ))
    )
      return scenario(plugin, model, browser, !!options.api || !options.playwright);
    const fields = get('bindings')
      .filter((b) => b.modelCode === model)
      .map((b) => ({ b, f: get('fields').find((f) => f.code === b.fieldCode) }))
      .filter(({ b, f }) => b.required || f?.constraints?.required)
      .map(({ f }) => ({
        code: f?.code,
        label: f?.['displayName:zh-CN'],
        type: f?.dataType,
        length: Math.min(12, f?.constraints?.maxLength ?? 12),
      }));
    if (
      !fields.length ||
      fields.some(
        (f) =>
          !cmd.inputFields?.includes(f.code) ||
          f.type !== 'text' ||
          !(f.length >= 6) ||
          (browser && !f.label),
      )
    )
      continue;
    const page = get('pages').find((p) => p.modelCode === model && p.kind === 'list');
    const path = get('menus').find((m) => m.pageKey === page?.pageKey)?.path;
    const open = page?.blocks
      ?.flatMap((b: any) => b.buttons ?? [])
      .find((b: any) => b.commandCode === cmd.code)?.label?.['zh-CN'];
    if (browser && (!open || !/^\/p\/[\w-]+$/.test(path))) continue;
    const fixture = { command: cmd.code, fields, model, path, open };
    function add(name: string) {
      const source = readFileSync(new URL('../../templates/' + name, import.meta.url), 'utf8');
      files.set(
        name,
        (name.startsWith('create.') ? 'const fixture = ' + JSON.stringify(fixture, null, 2) + ';\n' : '') +
          source,
      );
    }
    if (options.api || !options.playwright) add('create.test.mjs');
    if (browser) {
      add('create.spec.mjs');
      add('playwright.config.mjs');
    }
    return files;
  }
  throw new Error(
    'No supported create command with required text inputs. Browser checks require a Chinese list toolbar and menu. Use test plan for custom fixtures.',
  );
}

export function registerTests(group: Command) {
  for (const mode of ['generate', 'run'])
    group
      .command(mode + ' [dir]')
      .description(
        mode === 'generate'
          ? 'Generate standard API and Playwright tests'
          : 'Run matching generated tests against an isolated tenant',
      )
      .option('--suite <file>', 'Generate a multi-role API suite from a fixture graph')
      .option('--model <code>')
      .option('--api')
      .option('--playwright')
      .option('--out <dir>', 'Test directory', '.aura-tests')
      .option('--yes', 'Allow test writes')
      .action((dir, options) => {
        try {
          const files = renderTests(dir ?? '.', options);
          if (mode === 'generate') mkdirSync(resolve(options.out), { recursive: true });
          const out = realpathSync(resolve(options.out));
          let summary: unknown;
          const pending = new Map<string, string>();
          for (const [name, source] of files) {
            const file = resolve(out, name);
            try {
              if (readRegularFile(file) !== source)
                throw new Error('Modified or stale test. Review and regenerate in a new directory: ' + name);
            } catch (error) {
              if (mode !== 'generate' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
              pending.set(file, source);
            }
          }
          if (mode === 'generate') {
            for (const [file, source] of pending) writeFileSync(file, source, { flag: 'wx' });
          } else {
            if (!options.yes) throw new Error('Test creates records. Supply --yes on a disposable tenant.');
            const run = (args: string[]) => {
              const allowed = [
                'HOME',
                'USERPROFILE',
                'PATH',
                'SystemRoot',
                'TMPDIR',
                'TEMP',
                'TMP',
                'LANG',
                'AURA_TEST_TENANT',
                'AURA_API_URL',
                ...(files instanceof BusinessTests
                  ? ['AURA_TEST_ACTORS', 'AURA_REPLAY_TENANT', 'AURA_REPLAY_TOKEN']
                  : files instanceof RelatedTests
                    ? ['AURA_TEST_AUTHOR', 'AURA_TEST_REVIEWER']
                    : args[0] === '--test'
                      ? ['AURA_TOKEN']
                      : []),
                ...(args[0] === '--test'
                  ? []
                  : ['PLAYWRIGHT_BASE_URL', 'PW_STORAGE_DIR', 'PLAYWRIGHT_BROWSERS_PATH']),
              ];
              const result = spawnSync(process.execPath, args, {
                env: Object.fromEntries(allowed.map((key) => [key, process.env[key]])),
                cwd: out,
                encoding: 'utf8',
                timeout: 120000,
              });
              process.stderr.write((result.stdout ?? '') + (result.stderr ?? ''));
              if (result.status !== 0) throw new Error('Generated test failed. See stderr.');
              if (files instanceof BusinessTests) {
                const line = result.stdout.split('\n').find((line) => line.includes('"remaining"'));
                if (!line) throw Error('Missing suite evidence');
                summary = JSON.parse(line.slice(line.indexOf('{')));
              }
            };
            if (files.has('create.test.mjs')) run(['--test', 'create.test.mjs']);
            if (files.has('create.spec.mjs'))
              run([
                createRequire(resolve(out, 'package.json')).resolve('@playwright/test/cli'),
                'test',
                '--config',
                'playwright.config.mjs',
              ]);
          }
          localReport('test.' + mode, { out, files: [...files.keys()], executed: mode === 'run', summary });
        } catch (err) {
          localFailure('test.' + mode, 'E-TEST', err);
        }
      });
}
