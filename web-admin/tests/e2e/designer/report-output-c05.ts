import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import * as x from 'xlsx';

export const token = () => ({ 'Idempotency-Key': randomUUID() });
export const checksum = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export async function read(client: APIRequestContext, path: string) {
  const r = await client.get(path);
  expect(r.status(), path + ' ' + (await r.text()).slice(0, 140)).toBe(200);
  return (await r.json()).data;
}
export async function release(client: APIRequestContext, pid: string, revision: number) {
  const path = '/api/report-publications/' + pid;
  const r = await client.post(path, {
    data: { action: 'PUBLISH', expected: revision - 1, revision, role: '*' },
  });
  expect(r.status(), (await r.text()).slice(0, 320)).toBe(200);
}
export async function revise(client: APIRequestContext, pid: string, dsl: unknown) {
  const r = await client.put('/api/report-definitions/' + pid, {
    data: { revision: 1, title: 'Second edition', dsl },
  });
  expect(r.status(), (await r.text()).slice(0, 350)).toBe(200);
  expect((await r.json()).data.version).toBe(2);
}
export async function download(client: APIRequestContext, job: string) {
  const r = await client.get('/api/report-artifacts/' + job + '/content');
  expect(r.status()).toBe(200);
  return r.body();
}
export function pdf(bytes: Buffer) {
  return execFileSync('pdftotext', ['-raw', '-', '-'], { input: bytes, encoding: 'utf8' })
    .trim()
    .split('\f');
}
export function workbook(bytes: Buffer) {
  const book = x.read(bytes, { type: 'buffer' });
  return book.SheetNames.filter((n) => !n.startsWith('Detail ')).map((n) =>
    x.utils.sheet_to_csv(book.Sheets[n]),
  );
}
export async function outputs(page: Page, run: { runId: string; pages: number }, name: string) {
  const client = page.request;
  const root = '/api/report-runs/' + run.runId;
  const view = page.getByTestId('sealed-preview'),
    sheet = view.getByTestId('paper-sheet');
  const web: string[] = [];
  const save = (file: string, bytes: Buffer) =>
    writeFileSync(test.info().outputPath(name + '-' + file), bytes);
  for (let i = 1; i <= run.pages; i++) {
    if (i > 1) {
      const next = page.waitForResponse((r) => r.url().endsWith(root + '/pages/' + i));
      await view.getByRole('button', { name: /向后翻页|Forward/ }).click();
      await next;
    }
    await expect(view).toContainText(i + ' / ' + run.pages, { timeout: 20000 });
    await expect(sheet).toBeVisible();
    web.push(
      name.startsWith('cross')
        ? await sheet.innerText()
        : (await sheet.locator('[data-physical]').allTextContents()).join(' '),
    );
    if (i === 1) save('page.png', await sheet.screenshot());
  }
  const copy = await client.get(root + '/print');
  expect(copy.ok()).toBeTruthy();
  const print = pdf(await copy.body());
  save('print.pdf', await copy.body());
  async function file(format: string) {
    const r = await client.post(root + '/exports?format=' + format, { headers: token() });
    expect(r.ok(), (await r.text()).slice(0, 180)).toBeTruthy();
    const job = (await r.json()).data.jobId;
    await expect
      .poll(async () => (await read(client, '/api/report-jobs/' + job)).state, { timeout: 45000 })
      .toBe('SUCCEEDED');
    const bytes = await download(client, job);
    save('export.' + format, bytes);
    return bytes;
  }
  const [document, excel] = await Promise.all([file('pdf'), file('xlsx')]);
  const result = { web, print, pdf: pdf(document), xlsx: workbook(excel) };
  for (const [kind, pages] of Object.entries(result)) expect(pages, kind).toHaveLength(run.pages);
  return { result, excel, document, root };
}
