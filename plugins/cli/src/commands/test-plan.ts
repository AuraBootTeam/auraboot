import { loadPlugin } from '../utils/plugin-loader.js';
import { localFailure, localReport } from '../output/local-report.js';

export function planTests(dir: string) {
  try {
    const { manifest, resourceFiles } = loadPlugin(dir);
    const cases: { resource: string; check: string; input?: unknown }[] = [];
    const required = new Set((resourceFiles.get('bindings') ?? []).filter(b => b.required).map(b => b.fieldCode));
    for (const field of resourceFiles.get('fields') ?? []) {
      const { code: resource, constraints, dictCode } = field;
      if (constraints?.required || required.has(resource)) cases.push({ resource, check: 'Omit required value and verify no row is written' });
      if (Number.isInteger(constraints?.maxLength)) cases.push({ resource,
        check: 'Try maximum length and one character over', input: [constraints.maxLength, constraints.maxLength + 1] });
      if (dictCode) cases.push({ resource, check: 'Compare persisted code with the localized label after reload', input: dictCode });
    }
    for (const cmd of resourceFiles.get('commands') ?? []) {
      cases.push({ resource: cmd.code, check: 'Execute with an authorized fixture and read back the effects',
        input: { model: cmd.modelCode, fields: cmd.inputFields } });
      if (cmd.permissions?.length) cases.push({ resource: cmd.code,
        check: 'Repeat without the grant and verify denial and unchanged data', input: cmd.permissions });
    }
    for (const page of resourceFiles.get('pages') ?? []) {
      cases.push({ resource: page.pageKey ?? page.code, check: 'Compare visible actions for both identities and reload', input: page.kind });
    }
    localReport('test.plan', { pluginId: manifest.pluginId, executed: false, cases });
  } catch (err) { localFailure('test.plan', 'E-TEST-PLAN', err); }
}
