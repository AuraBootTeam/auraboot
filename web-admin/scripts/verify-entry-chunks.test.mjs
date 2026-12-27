import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyEntryChunks } from './verify-entry-chunks.mjs';

test('rejects transitive PDF imports while allowing lazy export and cycles', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-chunks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => verifyEntryChunks(dir), /Missing browser entry/);
  fs.writeFileSync(path.join(dir, 'entry.client-a.js'), 'import "./shared.js"');
  const shared = path.join(dir, 'shared.js');
  fs.writeFileSync(
    shared,
    'import "./entry.client-a.js"; export const pdf = () => import("./vendor-jspdf-b.js");',
  );
  assert.equal(verifyEntryChunks(dir), 2);
  fs.writeFileSync(shared, 'export * from "./vendor-jspdf-b.js"');
  assert.throws(() => verifyEntryChunks(dir), /Eager PDF dependency/);
});

test('keeps designer editors out of the read-only dashboard graph', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-chunks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'entry.client-a.js'), '');
  fs.writeFileSync(path.join(dir, 'DashboardViewer-b.js'), 'import "./shared.js"');
  const shared = path.join(dir, 'shared.js');
  fs.writeFileSync(
    shared,
    'import "./designerI18n-c.js"; export const edit = () => import("./PropertyFieldRenderer-d.js");',
  );
  fs.writeFileSync(path.join(dir, 'designerI18n-c.js'), '');
  assert.equal(verifyEntryChunks(dir), 1);
  fs.appendFileSync(shared, 'export * from "./PropertyFieldRenderer-d.js";');
  assert.throws(() => verifyEntryChunks(dir), /Eager designer property editor/);
});

test('loads the dock eagerly but keeps the chat body out of root and layout imports', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-chunks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'entry.client-a.js'), '');
  fs.writeFileSync(path.join(dir, 'DefaultLayout-a.js'), 'export * from "./AdminLayout-b.js"');
  fs.writeFileSync(path.join(dir, 'AdminLayout-b.js'), 'import "./panel.js"');
  const panel = path.join(dir, 'panel.js');
  fs.writeFileSync(panel, 'export const load = () => import("./AuraBotChat-c.js")');
  assert.equal(verifyEntryChunks(dir), 1);
  fs.writeFileSync(panel, 'export const props = {"data-testid":"aurabot-input"}');
  assert.throws(() => verifyEntryChunks(dir), /Eager chat body in panel/);
  fs.writeFileSync(panel, '');
  fs.writeFileSync(path.join(dir, 'root-d.js'), 'export * from "./AuraBotChat-c.js"');
  assert.throws(() => verifyEntryChunks(dir), /Eager chat body from root/);
});

test('keeps optional search, icon groups and widgets out of startup', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-chunks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, code) => fs.writeFileSync(path.join(dir, name), code);
  write('entry.client-a.js', '');
  write('root-b.js', 'import "./icon-resolver-a.js"');
  write('icon-resolver-a.js', 'export const load = () => import("./LucideGroup1-a.js")');
  write('boot-plugins-a.js', 'export const load = () => import("./CalendarWidget-a.js")');
  assert.equal(verifyEntryChunks(dir), 1);
  write('boot-plugins-a.js', 'export * from "./CalendarWidget-a.js"');
  assert.throws(() => verifyEntryChunks(dir), /Eager optional shell dependency/);
  write('boot-plugins-a.js', '');
  write('LucideGroup1-a.js', '');
  write('icon-resolver-a.js', 'export * from "./LucideGroup1-a.js"');
  assert.throws(() => verifyEntryChunks(dir), /Eager optional shell dependency/);
  write('icon-resolver-a.js', ' '.repeat(100_001));
  assert.throws(() => verifyEntryChunks(dir), /Icon resolver exceeds/);
  write('icon-resolver-a.js', '');
  write('root-b.js', 'export const props = {"data-testid":"command-palette-input"}');
  assert.throws(() => verifyEntryChunks(dir), /Eager optional shell dependency/);
});
