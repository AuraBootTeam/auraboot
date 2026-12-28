import { describe, expect, it } from 'vitest';
import { resolveCommandErrorMessage } from '../commandResponseErrors';

describe('resolveCommandErrorMessage — string context reason key', () => {
  it('explains revoked command access without exposing permission codes', () => {
    const detail = 'Command permission denied: required one of inv.shipping.manage, inv.shipping.review';
    const body = { code: '403', context: detail, message: 'Forbidden' };
    expect(resolveCommandErrorMessage(body, 'inv:cancel_shipment', key => key, 'zh-CN'))
      .toBe('当前账号没有执行此操作的权限。请刷新页面，或联系管理员核对岗位授权。');
    expect(resolveCommandErrorMessage({ code: 403, context: { detail } }, 'inv:cancel_shipment', undefined, 'en-US'))
      .toBe('Your account cannot perform this action. Refresh the page or ask an administrator to check your role.');
    expect(resolveCommandErrorMessage(body, 'inv:cancel_shipment',
      key => key === 'common.error.commandPermissionDenied' ? 'Check your access' : key))
      .toBe('Check your access');
  });

  it('localizes the deployed HTTP 400 string context rejection', () => {
    const response = { code: '35000', message: 'Bad parameter', data: null,
      context: 'Plugin handler execution failed: bom.error.dielectric_alias_target' };
    expect(resolveCommandErrorMessage(response, 'bom:create_material_rule_dict',
      key => key === 'bom.error.dielectric_alias_target'
        ? '别名的标准值必须是已启用的介质标准码，请先维护或启用该标准码。' : key, 'zh-CN'))
      .toBe('别名的标准值必须是已启用的介质标准码，请先维护或启用该标准码。');
  });

  it('does not expose an untranslated dotted key from string context', () => {
    expect(resolveCommandErrorMessage({ context: 'Plugin handler execution failed: bom.error.missing' },
      'bom:create_material_rule_dict', key => key, 'zh-CN'))
      .toBe('操作未完成，请检查输入后重试。');
  });

  it('removes transport wrappers from readable string context', () => {
    expect(resolveCommandErrorMessage({ context: 'Plugin handler execution failed: Check the alias target' },
      'bom:create_material_rule_dict')).toBe('Check the alias target');
  });

  it('translates a handler reason key after removing the platform wrapper', () => {
    expect(resolveCommandErrorMessage({code:'35000', context:{
      detail:'Plugin handler execution failed: qc.error.rework_source_pair_required',
    }}, 'qc:create_rework_order', key => key === 'qc.error.rework_source_pair_required'
      ? '请同时选择来源类型和来源单据，或同时留空' : key, 'zh-CN'))
      .toBe('请同时选择来源类型和来源单据，或同时留空');
  });

  it('does not expose an untranslated dotted handler error key', () => {
    expect(resolveCommandErrorMessage({code:'35000', context:{
      detail:'Plugin handler execution failed: qc.error.unavailable_translation',
    }}, 'qc:create_rework_order', key => key, 'zh-CN'))
      .toBe('操作未完成，请检查输入后重试。');
  });
  it('translates a bare context reason key through the locale catalog', () => {
    const result = resolveCommandErrorMessage(
      {
        code: '40000',
        message: 'Business error',
        context: 'annual_balance_not_found',
      },
      'wd:create_and_submit_leave_request',
      (key) => (key === 'annual_balance_not_found' ? '未找到该员工的年假余额记录' : key),
    );
    expect(result).toBe('未找到该员工的年假余额记录');
  });

  it('returns the raw context key when no catalog entry exists, never the generic envelope', () => {
    const result = resolveCommandErrorMessage(
      { code: '40000', message: 'Business error', context: 'unknown_reason_key' },
      'wd:some_command',
    );
    expect(result).toBe('unknown_reason_key');
  });

  it('keeps the legacy {messageKey, detail} object shape working', () => {
    const result = resolveCommandErrorMessage(
      {
        code: '40000',
        message: 'Business error',
        context: { messageKey: 'annual_balance_not_found', detail: '年假余额未登记' },
      },
      'wd:create_and_submit_leave_request',
    );
    expect(result).toBe('年假余额未登记');
  });
});

describe('warehouse shortage feedback', () => {
  it('localizes the real plugin rejection and removes technical prefix and identifiers', () => {
    expect(resolveCommandErrorMessage({ context: { detail:
      'Plugin handler execution failed: Insufficient stock for product [01SECRET-PID] at the line location: required 1000000.00, available 0.00',
    } }, 'inv:confirm_other_out', undefined, 'zh-CN')).toBe(
      '所选库位库存不足：需要 1000000.00，可用 0.00。请调整数量或选择其他库位。');
  });
  it('preserves the real quantities when translating through the catalog', () => {
    let params: Record<string, string> | undefined;
    const result = resolveCommandErrorMessage({ context: { detail:
      'Insufficient stock for product [Bearing] in source warehouse: required 5.00, available 2.00',
    } }, 'inv:confirm_stock_transfer', (_key, values) => { params = values; return 'Localized shortage'; }, 'en-US');
    expect(result).toBe('Localized shortage');
    expect(params).toEqual({ required: '5.00', available: '2.00' });
  });
});


describe('resolveCommandErrorMessage concurrency guidance', () => {
  it('localizes the actual 40900 response without requiring a context error code', () => {
    const body = { code: '40900', message: 'Record changed concurrently. Reload the current record before retrying.', data: null, context: null };
    const original = structuredClone(body);
    expect(resolveCommandErrorMessage(body, 'task:confirm_purchase', key => key, 'zh-CN'))
      .toBe('这条记录已被其他操作更新，请刷新查看最新内容后再提交。');
    expect(resolveCommandErrorMessage(body, 'task:confirm_purchase', key => key, 'en-US'))
      .toBe('This record was updated by someone else. Refresh to review the latest data before saving.');
    expect(body).toEqual(original);
  });

  it('distinguishes a rolled-back transaction from a stale version or an uncertain network outcome', () => {
    const body = { code: '40900', message: 'Record changed concurrently. Reload the current record before retrying.',
      context: { errorCode: 'SERIALIZATION_ROLLBACK' } };
    expect(resolveCommandErrorMessage(body, 'task:submit', key => key, 'zh-CN')).toContain('本次提交未生效');
    expect(resolveCommandErrorMessage(body, 'task:submit', key => key, 'en-US')).toContain('rolled back');
  });

  it('keeps specific conflict classification and unrelated failure reasons intact', () => {
    expect(resolveCommandErrorMessage({code:'40900', context:{errorCode:'REQUEST_INTENT_CONFLICT'}},
      'task:confirm_purchase', key => key, 'zh-CN')).toContain('原请求内容不一致');
    expect(resolveCommandErrorMessage({code:'403', message:'Access forbidden'},
      'task:confirm_purchase', key => key, 'zh-CN')).toBe('Access forbidden');
  });
  it.each(['SERIALIZATION_ROLLBACK', 'CAS_VERSION_CONFLICT', 'REQUEST_INTENT_CONFLICT', 'CAS_VERSION_REQUIRED'])(
    'uses Chinese guidance without leaking technical details for %s', (errorCode) => {
      const message = resolveCommandErrorMessage({ context: { errorCode, detail: 'SECRET-PID in internal_model' } },
        'task:update', key => key, 'zh-CN');
      expect(message).toContain('刷新');
      expect(message).not.toMatch(/SECRET-PID|internal_model|CAS_|REQUEST_|This/);
    });
  it('uses a translated conflict message when provided by the page catalog', () => {
    expect(resolveCommandErrorMessage({ context: { errorCode: 'CAS_VERSION_CONFLICT' } }, 'task:update',
      key => key === 'common.error.recordVersionConflict' ? 'Translated version conflict' : key, 'zh-CN'))
      .toBe('Translated version conflict');
  });
  it('preserves actionable English guidance when the catalog is missing', () => {
    expect(resolveCommandErrorMessage({ context: { errorCode: 'CAS_VERSION_CONFLICT' } }, 'task:update', key => key, 'en-US'))
      .toBe('This record was updated by someone else. Refresh to review the latest data before saving.');
  });
});

describe('workflow configuration feedback', () => {
  it('explains missing engine variables without exposing transport errors', () => {
    const body={context:{detail:"Command execution failed: unable to resolve token: unable to resolve variable 'route'"}};
    expect(resolveCommandErrorMessage(body,'any:submit',undefined,'zh-CN')).toContain('规则输出与流程变量映射');
    expect(resolveCommandErrorMessage(body,'any:submit',undefined,'en-US')).toContain('Required workflow data is missing');
  });
  it('explains a rejected transaction and gives a recovery step', () => {
    const body={message:'Transaction rolled back because it has been marked as rollback-only'};
    expect(resolveCommandErrorMessage(body,'any:submit',undefined,'zh-CN')).toContain('数据已回滚');
    expect(resolveCommandErrorMessage(body,'any:submit',undefined,'en-US')).toContain('rolled back');
  });
});


describe('coded transport failure feedback', () => {
  it.each(['zh-CN', 'en-US'])('localizes an uncertain network result in %s without exposing transport diagnostics', locale => {
    const result = resolveCommandErrorMessage({ code: 'network_error', message: 'Network error: Failed to fetch SECRET-DIAGNOSTIC' }, '', key => key, locale);
    expect(result).toContain(locale === 'zh-CN' ? '暂时无法确认操作结果' : 'the operation result is uncertain');
    expect(result).not.toContain('SECRET-DIAGNOSTIC');expect(result).not.toContain('Failed to fetch');
  });
  it('uses the shared locale catalog for a coded network failure', () => {
    expect(resolveCommandErrorMessage({code:'network_error'},'',key=>key==='common.error.networkRequestUncertain' ? 'Localized uncertain operation' : key,'en-US'))
      .toBe('Localized uncertain operation');
  });
  it('does not classify a business rejection from transport-looking text', () => {
    expect(resolveCommandErrorMessage({code:'35000',message:'Network error: Check the configured connector'},'',key=>key,'en-US'))
      .toBe('Network error: Check the configured connector');
  });
});
