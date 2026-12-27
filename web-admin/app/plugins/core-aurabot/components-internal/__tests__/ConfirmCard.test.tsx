import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ConfirmCard } from '../ConfirmCard';

const {get} = vi.hoisted(() => ({get: vi.fn()}));
vi.mock('~/shared/services/http-client', () => ({get}));
get.mockImplementation(async (path: string) => {
  if (path === '/api/agent/tools/registry') return {code: '0', data: {tools: [
    {toolCode: 'cmd:crm:update_account', modelCode: 'crm_account'},
    {toolCode: 'cmd:private:create_record', modelCode: 'private_record'},
  ]}};
  if (path === '/api/dynamic/crm_account/field-meta') return {code: '0', data: [{code: 'crm_acc_name', displayName: '名称'}]};
  if (path === '/api/dynamic/private_record/field-meta') return {code: '0', data: [{code: 'private_name', displayName: '名称'}]};
  throw new Error('Unexpected metadata request');
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ConfirmCard', () => {
  it('rendersBusinessLabelsWithoutLeakingToolOrFieldCodes', () => {
    render(
      <ConfirmCard
        toolId="tool-1"
        toolName="crm:create_account"
        description="Execute crm:create_account with 3 argument(s)."
        input={{
          crm_acc_name: '示例客户',
          crm_acc_industry: '软件',
          crm_acc_rating: 'A',
        }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    const card = screen.getByTestId('aurabot-confirm-card');
    expect(card).toHaveTextContent('CRM › 新建客户');
    expect(card).toHaveTextContent('执行前请核对 3 项参数');
    expect(card).toHaveTextContent('名称');
    expect(card).toHaveTextContent('行业');
    expect(card).toHaveTextContent('评级');
    expect(card).not.toHaveTextContent('create_account');
    expect(card).not.toHaveTextContent('crm_acc_');
    expect(card).not.toHaveTextContent('Execute');
  });

  it('hides generated command descriptions even with numeric namespace segments', () => {
    render(<ConfirmCard toolId="test" toolName="crm:create_account"
      description="Execute assets:3741d06b_create_assets_3741d06b_record with 1 argument(s)."
      input={{ name: '示例' }} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByTestId('aurabot-confirm-card')).not.toHaveTextContent(/Execute|3741d06b/);
  });

  it('shows the complete business filter without JSON in a workbook confirmation', () => {
    render(<ConfirmCard toolId="book" toolName="xlsx_model_assets" description="Export"
      input={{ filters: ['状态 IN 预约|借出', '数量 >= 3'] }} onConfirm={() => {}} onCancel={() => {}} />);
    const card = screen.getByTestId('aurabot-confirm-card');
    expect(card).toHaveTextContent('筛选条件');
    expect(card).toHaveTextContent('状态 属于 预约 或 借出');
    expect(card).toHaveTextContent('且 数量 >= 3');
    expect(card).not.toHaveTextContent('["');
  });

  it('summarizesAnalyticsSuggestionWithoutExposingQueryOrIdentifiers', () => {
    render(
      <ConfirmCard
        toolId="proposal"
        toolName="cmd_core_dashboard_propose_suggestion"
        description="Execute command"
        input={{
          title: '建议标题示例',
          content: '核实订单',
          analysisId: 'secret-analysis',
          requestId: 'secret-request',
          query: { modelCode: 'private_model' },
        }}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const card = screen.getByTestId('aurabot-confirm-card');
    expect(card).toHaveTextContent('保存建议版本');
    expect(card).toHaveTextContent('核实订单');
    expect(card).toHaveTextContent('保存不代表采纳');
    expect(card).not.toHaveTextContent('secret-');
    expect(card).not.toHaveTextContent('private_model');
  });

  it('keepsConfirmationCallbacksAndLocalizedLabels', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmCard
        toolId="tool-2"
        toolName="cmd_crm_update_account"
        description=""
        input={{ crm_acc_name: '示例客户' }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('aurabot-confirm-approve')).toBeEnabled());
    fireEvent.click(screen.getByTestId('aurabot-confirm-approve'));
    fireEvent.click(screen.getByTestId('aurabot-confirm-cancel'));
    expect(onConfirm).toHaveBeenCalledWith('tool-2');
    expect(onCancel).toHaveBeenCalledWith('tool-2');
    expect(screen.getByTestId('aurabot-confirm-approve')).toHaveTextContent('确认');
    expect(screen.getByTestId('aurabot-confirm-cancel')).toHaveTextContent('取消');
  });
});


describe('L3 approval envelope', () => {
  it('shows business parameters without exposing approval transport metadata', async () => {
    const confirm = vi.fn();
    render(<ConfirmCard toolId="approval-secret" toolName="agent_approval_gate"
      description="This tool requires human approval. Approval request approval-secret has been created."
      input={{ toolName: 'cmd_private_create_record', input: { private_name: '验收记录' } }}
      onConfirm={confirm} onCancel={() => {}} />);
    const card = screen.getByTestId('aurabot-confirm-card');
    await screen.findByText('验收记录');
    expect(card).toHaveTextContent('审批业务操作');
    expect(card).toHaveTextContent('名称');
    expect(card).toHaveTextContent('验收记录');
    expect(card).not.toHaveTextContent('approval-secret');
    expect(card).not.toHaveTextContent('cmd_private');
    expect(card).not.toHaveTextContent('private_name');
    expect(card).not.toHaveTextContent('This tool');
    expect(card).not.toHaveTextContent('{');
    fireEvent.click(screen.getByTestId('aurabot-confirm-approve'));
    expect(confirm).toHaveBeenCalledWith('approval-secret');
  });
});
