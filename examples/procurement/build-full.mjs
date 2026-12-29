import { awards, suite } from './award.mjs';
// Build an independent plugin from the adjacent procurement starter. No server access.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function build(dir, ns, version = '1.0.0', sandbox = false) {
  if (!/^[a-z][a-z0-9]{2,12}$/.test(ns)) throw new Error('Choose a fresh short namespace');
  const source = fileURLToPath(new URL('.', import.meta.url));
  const load = (path) =>
    JSON.parse(
      readFileSync(join(source, path + '.json'), 'utf8')
        .replaceAll('pofx', ns)
        .replaceAll('POFX', ns.toUpperCase()),
    );
  const id = (key) => ns + '_' + key,
    cmd = (key) => ns + ':' + key,
    grant = (key) => ns.toUpperCase() + '.request.' + key;
  const manifest = load('plugin');
  manifest.displayName = 'Procure to pay';
  manifest.version = version;
  const data = Object.fromEntries(
    ['models', 'fields', 'bindings', 'commands', 'roles', 'permissions', 'pages', 'menus', 'dicts'].map(
      (k) => [k, load('config/' + k)],
    ),
  );
  const label = (name, en = name) => ({ 'displayName:zh-CN': name, 'displayName:en': en });
  const titles = new Map(data.models.map((m) => [m.code, m.extension.titleField]));
  const states = (code, values) => ({
    code,
    name: 'State',
    'name:zh-CN': '状态',
    dictType: 'static',
    items: values.map(([value, title], i) => ({
      value,
      label: value,
      'label:zh-CN': title,
      sortNo: 10 + i,
      status: 'enabled',
    })),
  });
  data.dicts[0].items.push({
    value: 'reviewed',
    label: 'Reviewed',
    'label:zh-CN': '已初审',
    sortNo: 50,
    status: 'enabled',
  });
  const approval = data.commands.find((c) => c.code === cmd('approve_request'));
  approval.fromStates = ['reviewed'];
  approval.permissions = [grant('authorize')];
  function transition(model, code, field, from, to, permission, title) {
    data.commands.push({
      code: cmd(code),
      ...label(title, code),
      type: 'state_transition',
      modelCode: id(model),
      stateField: id(field),
      fromStates: [from],
      toState: to,
      permissions: [grant(permission)],
    });
  }
  transition('request', 'review_request', 'status', 'submitted', 'reviewed', 'approve', '采购初审');
  const actions = data.pages
    .find((p) => p.pageKey === id('request_list'))
    .blocks.find((b) => b.blockType === 'table').rowActions;
  const button = actions.find((a) => a.action?.command === approval.code);
  const review = structuredClone(button);
  review.code = 'review';
  review.label = { 'zh-CN': '初审', en: 'Review' };
  review.action.command = cmd('review_request');
  actions.push(review);
  button.permissionCode = grant('authorize');
  button.visibleWhen = 'row.' + id('status') + " === 'reviewed'";
  function model(name, title, role, columns) {
    const code = id(name),
      titleField = id(name + '_no');
    titles.set(code, titleField);
    data.models.push({
      code,
      ...label(title, name),
      modelType: 'entity',
      modelCategory: 'master',
      extension: { tableName: 'mt_' + code, softDelete: true, titleField },
    });
    const inputs = [],
      autoSetFields = {},
      table = [];
    for (const [key, display, type, target] of [[name + '_no', '单号', 'text'], ...columns]) {
      const field = id(key),
        fixed = type === 'enum';
      const def = { code: field, ...label(display, key), dataType: type, constraints: { required: !fixed } };
      if (type === 'text') def.constraints.maxLength = 80;
      if (type === 'integer') def.constraints.min = 0;
      if (type === 'reference')
        def.refTarget = { targetModel: id(target), targetField: titles.get(id(target)), valueField: 'pid' };
      if (fixed) {
        def.dictCode = field + '_values';
        def.defaultValue = target[0][0];
        data.dicts.push(states(def.dictCode, target));
        autoSetFields[field] = { strategy: 'fixed_value', value: def.defaultValue };
      } else inputs.push(field);
      data.fields.push(def);
      data.bindings.push({
        fieldCode: field,
        modelCode: code,
        sequence: data.bindings.length + 1,
        required: !fixed,
        visible: true,
        editable: !fixed,
      });
      table.push({
        field,
        label: { 'zh-CN': display, en: key },
        width: 150,
        ...(fixed ? { dictCode: def.dictCode } : {}),
      });
    }
    data.commands.push({
      code: cmd('create_' + name),
      ...label('新增' + title, 'Create ' + name),
      type: 'create',
      modelCode: code,
      inputFields: inputs,
      permissions: [grant(role)],
      ...(Object.keys(autoSetFields).length ? { autoSetFields } : {}),
    });
    const pageKey = code + '_list';
    data.pages.push({
      pageKey,
      modelCode: code,
      schemaVersion: 4,
      kind: 'list',
      'name:zh-CN': title,
      'name:en': name,
      title: { 'zh-CN': title, en: name },
      layout: { type: 'stack' },
      blocks: [{ id: code + '_table', blockType: 'table', area: 'main', columns: table }],
    });
    data.menus.push({
      code: code + '_menu',
      pageKey,
      path: '/p/' + code,
      icon: 'IconList',
      type: 1,
      'name:zh-CN': title,
      'name:en': name,
      permissionCode: grant('read'),
      orderNo: 200 + data.menus.length,
      visible: true,
    });
    manifest.requiredPermissions.push('model.' + code + '.read');
  }
  model('order', '采购订单', 'manage', [
    ['origin', '申请', 'reference', 'request'],
    ['units', '订购量', 'integer'],
    ['unit_cents', '单价分', 'integer'],
  ]);
  model('receipt', '到货批次', 'receive', [
    ['purchase', '订单', 'reference', 'order'],
    ['arrived', '到货量', 'integer'],
  ]);
  model('inspection', '质检', 'inspect', [
    ['batch', '批次', 'reference', 'receipt'],
    ['accepted', '合格量', 'integer'],
    ['rejected', '不合格量', 'integer'],
  ]);
  model('return', '退货', 'receive', [
    ['failed', '质检单', 'reference', 'inspection'],
    ['returned', '退货量', 'integer'],
  ]);
  model('stock', '库存流水', 'receive', [
    ['passed', '质检单', 'reference', 'inspection'],
    ['sku', '物料', 'text'],
    ['inbound', '入库量', 'integer'],
  ]);
  model('bill', '应付账款', 'invoice', [
    ['source_order', '订单', 'reference', 'order'],
    ['due_cents', '应付分', 'integer'],
  ]);
  model('payment', '付款', 'invoice', [
    ['debt', '应付单', 'reference', 'bill'],
    ['pay_cents', '付款分', 'integer'],
    [
      'pay_state',
      '付款状态',
      'enum',
      [
        ['pending', '待审批'],
        ['approved', '已批准'],
        ['paid', '已付款'],
      ],
    ],
  ]);
  transition('payment', 'approve_payment', 'pay_state', 'pending', 'approved', 'authorize', '批准付款');
  transition('payment', 'pay', 'pay_state', 'approved', 'paid', 'pay', '模拟付款');
  if (sandbox) awards({ model, transition, cmd, id, grant, data, label, manifest });
  for (const role of data.roles)
    role.permissions.push(...manifest.requiredPermissions.filter((p) => !role.permissions.includes(p)));
  for (const [role, permission] of Object.entries({
    director: 'authorize',
    warehouse: 'receive',
    quality: 'inspect',
    finance: 'invoice',
    cashier: 'pay',
  })) {
    data.permissions.push({
      code: grant(permission),
      'name:zh-CN': permission,
      'name:en': permission,
      resourceType: 'operation',
    });
    data.roles.push({
      code: id(role),
      'name:zh-CN': role,
      'name:en': role,
      description: 'Procurement ' + role,
      permissions: [
        grant('read'),
        grant(permission),
        ...manifest.requiredPermissions.filter((p) => !p.endsWith('.create') || role === 'director'),
      ],
    });
  }
  if (sandbox) {
    data.roles.find((r) => r.code === id('quality')).dataScopes = [
      { permissionCode: 'model.' + id('award') + '.read', scopeType: 'self', mergeStrategy: 'MIN' },
    ];
    const deletes = ['split', 'parcel'].map((k) => 'model.' + id(k) + '.delete');
    manifest.requiredPermissions.push(...deletes);
    data.roles.find((r) => r.code === id('buyer')).permissions.push(...deletes);
    const restricted = data.roles.find((r) => r.code === id('cashier'));
    restricted.permissions = restricted.permissions.filter(
      (p) => !p.startsWith('model.' + id('award') + '.'),
    );
  }
  data.rules = [
    {
      ruleCode: id('route'),
      field: id('total'),
      operator: 'gte',
      threshold: 100,
      onMatch: 'director',
      otherwise: 'standard',
    },
    {
      ruleCode: id('minutes'),
      field: id('total'),
      operator: 'gte',
      threshold: 100,
      onMatch: version === '1.0.0' ? '60' : '30',
      otherwise: '120',
    },
  ];
  data.sla = [
    {
      slaKey: id('review_deadline'),
      name: 'Review deadline',
      targetType: 'node',
      targetKey: cmd('review_request'),
      deadlineMode: 'RULE',
      deadlineValue: id('minutes'),
      warningRules: [
        { threshold: version === '1.0.0' ? '50%' : '40%', action: 'notify', recipients: 'assignee' },
        { threshold: '100%', action: 'escalate', recipients: 'director' },
      ],
    },
  ];
  manifest.metadata = {
    integrations: [
      {
        id: 'payment-receiver',
        modelCode: id('payment'),
        commandCode: cmd('pay'),
        fields: [id('pay_cents'), id('pay_state')],
      },
    ],
  };
  mkdirSync(join(dir, 'config'), { recursive: true });
  const save = (path, item) =>
    writeFileSync(join(dir, path + '.json'), JSON.stringify(item, null, 2) + '\n', { flag: 'wx' });
  save('plugin', manifest);
  if (sandbox) save('award-suite', suite(ns));
  for (const [name, items] of Object.entries(data)) save('config/' + name, items);
  return manifest;
}
