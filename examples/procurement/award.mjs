// Extra declarations for a disposable award sandbox only.
export function awards({ model, transition, cmd, id, grant, data, label, manifest }) {
  model('material', '采购物料', 'manage', []);
  const states = {
    draft: '草稿',
    review: '待审',
    joint: '联合会签',
    first: '已初审',
    second: '已复核',
    either: '或签',
    approved: '已定标',
    returned: '已退回',
    cancelled: '已撤销',
  };
  model('award', '供应商定标', 'manage', [
    ['offer', '报价', 'integer'],
    ['bidder', '投标人', 'reference', 'supplier'],
    ['product', '物料', 'reference', 'material'],
    ['phase', '状态', 'enum', Object.entries(states)],
  ]);
  // Only the disposable award parent uses hard deletion. Recoverable parents retain their children.
  data.models.find((m) => m.code === id('award')).extension.softDelete = false;
  model('split', '采购分配', 'manage', [
    ['award_ref', '定标', 'reference', 'award'],
    ['units_sum', '分配数', 'integer'],
  ]);
  model('parcel', '分配批次', 'manage', [
    ['split_ref', '分配', 'reference', 'split'],
    ['parcel_qty', '数量', 'integer'],
  ]);
  const sum = {
    type: 'aggregate',
    function: 'sum',
    targetModel: id('split'),
    childModel: id('parcel'),
    childField: id('parcel_qty'),
    parentField: id('units_sum'),
    parentFk: id('split_ref'),
  };
  data.commands.find((c) => c.code === cmd('create_parcel')).sideEffects = [{ actions: [sum] }];
  for (const name of ['supplier', 'material', 'award', 'split', 'parcel']) {
    data.commands.push({
      code: cmd('remove_' + name),
      modelCode: id(name),
      ...label('删除测试记录 ' + name),
      type: 'delete',
      permissions: [grant('manage')],
      ...(name === 'parcel' ? { sideEffects: [{ actions: [sum] }] } : {}),
    });
  }
  data.commands.find((c) => c.code === cmd('remove_award')).cascadeDelete = [
    {
      childModel: id('split'),
      parentField: id('award_ref'),
      cascadeDelete: [{ childModel: id('parcel'), parentField: id('split_ref') }],
    },
  ];
  const edges = [
    ['send', 'draft', 'review', 'manage'],
    ['back', 'review', 'returned', 'approve'],
    ['again', 'returned', 'review', 'manage'],
    ['withdraw', 'review', 'cancelled', 'manage'],
    ['forward', 'review', 'first', 'approve'],
    ['confirm', 'first', 'approved', 'authorize'],
    ['joint', 'draft', 'joint', 'manage'],
    ['first_vote', 'joint', 'first', 'approve'],
    ['second_vote', 'joint', 'second', 'authorize'],
    ['finish', 'second', 'approved', 'approve'],
    ['either', 'draft', 'either', 'manage'],
    ['accept', 'either', 'approved', 'approve'],
    ['endorse', 'either', 'approved', 'authorize'],
    ['fault', 'draft', 'review', 'manage'],
  ];
  for (const [code, from, to, permission] of edges)
    transition('award', code, 'phase', from, to, permission, code);
  // Invoke a second write with invalid integer data after changing the award.
  const makeSplit = (qty) => ({
    type: 'create_record',
    modelCode: id('split'),
    fields: { [id('award_ref')]: '${recordPid}', [id('split_no')]: '${recordPid}', [id('units_sum')]: qty },
  });
  data.commands.at(-1).sideEffects = [{ actions: [makeSplit(2), makeSplit('invalid')] }];
  manifest.requiredPermissions.push('model.' + id('split') + '.create');
}
export function suite(ns) {
  const id = (k) => ns + '_' + k,
    cmd = (k) => ns + ':' + k;
  const rows = [];
  const row = (name, model, values = {}, extra = {}) =>
    rows.push({
      id: name,
      model: id(model),
      values: Object.fromEntries(Object.entries(values).map(([k, v]) => [id(k), v])),
      ...extra,
    });
  const bid = (name, bidder, product, path, extra = {}) => {
    const offer = path[0] === 'either' ? 99 : 100;
    const route =
      path[0] === 'send'
        ? undefined
        : {
            rule: id('route'),
            input: id('offer'),
            branches: { director: cmd('joint'), standard: cmd('either') },
          };
    row(name, 'award', { bidder, product, offer }, { path: path.map(cmd), route, ...extra });
  };
  row('lot1', 'parcel', { split_ref: 'split1', parcel_qty: 6 });
  row('lot2', 'parcel', { split_ref: 'split1', parcel_qty: 4 });
  row('split1', 'split', { award_ref: 'serial', units_sum: 0 });
  bid('serial', 'vendorA', 'paper', ['send', 'back', 'again', 'forward', 'confirm'], {
    protectedField: id('phase'),
    rollback: cmd('fault'),
  });
  bid('reverse', 'vendorB', 'paper', ['joint', 'second_vote', 'finish']);
  bid('both', 'vendorA', 'ink', ['joint', 'first_vote', 'confirm']);
  bid('cancel', 'vendorB', 'ink', ['send', 'withdraw']);
  bid('one', 'vendorB', 'pens', ['either', 'accept']);
  bid('two', 'vendorA', 'pens', ['either', 'endorse']);
  bid('race', 'vendorA', 'tape', ['either'], { race: [cmd('accept'), cmd('endorse')], stale: cmd('accept') });
  bid('duplicate', 'vendorB', 'tape', ['either'], { race: [cmd('accept'), cmd('accept')] });
  row('split2', 'split', { award_ref: 'both', units_sum: 0 });
  row('lot3', 'parcel', { split_ref: 'split2', parcel_qty: 3 });
  row('vendorA', 'supplier', {}, { replay: true });
  row('vendorB', 'supplier');
  for (const item of ['paper', 'ink', 'pens', 'tape']) row(item, 'material');
  return {
    roles: ['buyer', 'reviewer', 'director', 'warehouse', 'quality', 'finance', 'cashier'].map(id),
    rows,
    checks: [{ row: 'split1', field: id('units_sum'), value: 10 }],
    nativeCascade: 'both',
    cascade: 'serial',
    unrelated: 'reverse',
  };
}
