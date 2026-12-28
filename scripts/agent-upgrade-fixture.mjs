import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function fixture(root, prefix, upgrade) {
  const base = prefix + 'base',
    app = prefix + 'app';
  const model = app + '_customer',
    from = app + '_name',
    to = app + '_label';
  const command = app + ':set_label';
  function plugin(name, config) {
    const dir = join(root, name);
    mkdirSync(join(dir, 'config'), { recursive: true });
    const save = (file, data) => writeFileSync(join(dir, file + '.json'), JSON.stringify(data, null, 2));
    save('plugin', {
      pluginId: 'org.example.' + name,
      namespace: name,
      version: upgrade && name === app ? '1.1.0' : '1.0.0',
      displayName: name,
      dslVersion: 1,
      pluginType: 'config',
      minPlatformVersion: '1.0.0',
      dependencies: name === app ? [{ pluginId: 'org.example.' + base, version: '^1.0.0' }] : [],
    });
    for (const [key, items] of Object.entries(config)) save('config/' + key, items);
    return dir;
  }
  const permission = base.toUpperCase() + '.customer.manage';
  const dependency = plugin(base, {
    permissions: [
      {
        code: permission,
        'name:zh-CN': '客户维护',
        'name:en': 'Manage customers',
        resourceType: 'operation',
      },
    ],
  });
  const fields = upgrade ? [from, to] : [from];
  const labels = (name) => ({ 'displayName:zh-CN': name, 'displayName:en': name });
  const dir = plugin(app, {
    models: [
      {
        code: model,
        ...labels('Customer'),
        modelType: 'entity',
        modelCategory: 'master',
        extension: { titleField: from, tableName: 'mt_' + model, softDelete: true },
      },
    ],
    fields: fields.map((code) => ({
      code,
      ...labels(code),
      dataType: 'text',
      constraints: { required: code === from, maxLength: 80 },
    })),
    bindings: fields.map((fieldCode, i) => ({
      modelCode: model,
      fieldCode,
      sequence: i + 1,
      required: i === 0,
      visible: true,
      editable: true,
    })),
    commands: [
      {
        code: app + ':create',
        ...labels('Create'),
        type: 'create',
        modelCode: model,
        inputFields: [from],
        permissions: [permission],
      },
      ...(upgrade
        ? [
            {
              code: command,
              ...labels('Label'),
              type: 'update',
              modelCode: model,
              inputFields: [to],
              permissions: [permission],
            },
          ]
        : []),
    ],
  });
  return { dir, dependency, model, from, to, command, create: app + ':create' };
}
