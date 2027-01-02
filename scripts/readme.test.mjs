// Offline checks for the public landing pages. Remote availability is checked separately.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8');
const en = read('README.md');
const zh = read('README.zh-CN.md');
const blocks = text => [...text.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(m => m[1]);
const references = text => [...text.matchAll(/\]\(([^)]+)\)|(?:href|src)="([^"]+)"/g)].map(m => m[1] ?? m[2]);

test('Both landing pages link to one another, use their own locale and resolve local assets', () => {
  for (const [text, locale, other] of [[en, 'en', 'README.zh-CN.md'], [zh, 'zh-CN', 'README.md']]) {
    const refs = references(text);
    assert.ok(refs.includes(other));
    assert.ok(refs.includes('docs/assets/readme/wordmark.svg'));
    const sitePrefix = locale === 'en' ? '/' : '/zh/';
    const docPrefix = locale === 'en' ? '/docs/' : '/docs/zh-CN/';
    const headings = text.split('\n').filter(line => /^## /.test(line))
      .map(line => '#' + line.slice(3).toLowerCase().replaceAll(' ', '-'));
    for (const ref of refs) {
      if (ref.startsWith('#')) {
        assert.ok(headings.includes(ref), ref);
      } else if (/^https?:/.test(ref)) {
        const url = new URL(ref);
        if (url.hostname !== 'auraboot.com') continue;
        const docs = url.pathname.startsWith('/docs/');
        assert.ok(url.pathname.startsWith(docs ? docPrefix : sitePrefix), ref);
        if (locale === 'en') assert.doesNotMatch(url.pathname, /^\/(zh\/|docs\/zh-CN\/)/);
      } else {
        const path = resolve(root, ref.split('#')[0]);
        const bytes = readFileSync(path);
        assert.ok(bytes.length > 0, ref);
        if (ref.endsWith('.svg')) {
          assert.match(bytes.toString('utf8'), /^<svg .*aria-label="[^"]+">/);
          if (ref !== 'docs/assets/readme/wordmark.svg') assert.ok(ref.startsWith('docs/assets/readme/' + locale + '/'), ref);
          continue;
        }
        if (!/\.(png|webp)$/.test(ref)) continue;
        assert.ok(ref.startsWith('docs/assets/readme/' + locale + '/'), ref);
        assert.ok(bytes.length > 1000, ref);
        if (ref.endsWith('.png')) assert.equal(bytes.readUInt32BE(), 0x89504e47, ref);
        else assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', ref);
      }
    }
    for (const name of ['demo.svg','showcase.svg','board-1.webp','board-2.webp','board-3.webp','board-4.webp','kanban.png','gantt.png','quote.png','dashboard.png','filtered.png']) {
      assert.ok(refs.includes('docs/assets/readme/' + locale + '/' + name), name);
    }
  }
  assert.doesNotMatch(en.replace('简体中文', ''), /\p{Script=Han}/u);
});

test('Localized links, release assets and executable examples stay in sync', () => {
  const normalize = text => references(text).map(ref => ref
    .replace('README.zh-CN.md', 'README.md').replace('LICENSE-FAQ-en.md', 'LICENSE-FAQ.md')
    .replace('auraboot.com/zh/', 'auraboot.com/').replace('/docs/zh-CN/', '/docs/')
    .replace('readme/zh-CN/', 'readme/en/').replace('#快速开始', '#quick-start'));
  assert.deepEqual(normalize(en), normalize(zh));
  assert.equal(blocks(en).length, 9);
  assert.deepEqual(blocks(en), blocks(zh).map(block => block.replace('compose.cn.yaml', 'compose.yaml')));
  assert.ok(read('docs/system-reference/agent/development.md').includes(blocks(en).slice(0, 2).join('')));
  for (const text of [en, zh]) {
    const version = text.match(/releases\/tag\/v(\d+\.\d+\.\d+)\)/)?.[1];
    assert.ok(version);
    assert.ok(text.includes('**auraboot-' + version + '-source.tar.gz**'));
    assert.ok(text.includes('**source.sha256**'));
    const file = text === zh ? 'compose.cn.yaml' : 'compose.yaml';
    assert.equal(blocks(text)[2], 'curl -fsSL https://auraboot.com/install/1.0.0-3/' + file + ' -o compose.yaml &&\ndocker compose up -d --wait\n');
    const [bootstrap, preview, apply] = blocks(text).slice(3, 6);
    assert.ok(bootstrap.includes('pnpm@9.15.9') && bootstrap.indexOf('pnpm@9.15.9') < bootstrap.indexOf('pnpm create auraboot my-app'));
    assert.ok(bootstrap.endsWith('pnpm check\npnpm bundle tickets\npnpm dev\n'));
    assert.ok(preview.includes('pnpm exec aura login --tenant Huachen\npnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --dry-run'));
    assert.equal(apply, 'pnpm exec aura plugin import plugins/tickets --target "$AURA_API_URL" --yes\n');
    const quick = blocks(text)[6];
    assert.ok(quick.includes('git clone --depth 1 --branch v' + version + ' '));
    assert.match(quick, /test "\$\(git rev-parse HEAD\)" = "[a-f0-9]{40}" &&/);
    assert.ok(quick.endsWith('docker compose --profile full up --build -d --wait &&\nbash ./scripts/project-delivery-demo.sh\n'));
    assert.ok(blocks(text)[7].includes('tar -xzf auraboot-' + version + '-source.tar.gz\ncd auraboot-' + version + '\n'));
    assert.equal(blocks(text)[8].trim(), 'cd auraboot-' + version + ' && bash scripts/project-delivery-demo.sh');
  }
});
