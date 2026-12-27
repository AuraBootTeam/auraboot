/**
 * ResultContractView.test.tsx
 *
 * Pins renderer dispatch for each renderHint variant (table / summary / card /
 * timeline / fallback) and verifies status badge + skillCode + durationMs
 * display. Type shape matches the backend DTO at
 * auraboot/platform/src/main/java/com/auraboot/framework/agent/dto/ResultContract.java.
 */

import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { ResultContractView } from '../ResultContractView';
import type { ResultContract } from '../../types/ResultContract';

afterEach(() => {
  document.body.innerHTML = '';
});

const baseContract: ResultContract = {
  outputType: 'structured_result',
  actionability: 'read_only',
  status: 'success',
  skillCode: 'dsl.query',
  durationMs: 142,
};

describe('ResultContractView', () => {
  it('only links an unambiguous inserted record', () => {
    const recordPid = '01MATK9N4Q4EZWD11VAR17S4SW';
    const receipt = { ...baseContract, skillCode: 'cmd_orders_create', data: { recordPid, orders_inserted: 1 } };
    const view = render(<ResultContractView contract={receipt} />);
    expect(screen.getByTestId('created-record')).toHaveAttribute('href', '/p/orders/view/' + recordPid);
    view.rerender(<ResultContractView contract={{ ...receipt, data: { ...receipt.data, lines_inserted: 1 } }} />);
    expect(screen.queryByTestId('created-record')).toBeNull();
  });

  it('requires a matching private export URL before rendering a download', () => {
    const exportTaskPid = '01MATK9N4Q4EZWD11VAR17S4SW';
    const downloadUrl = '/api/meta/named-queries/export-tasks/' + exportTaskPid + '/download';
    const receipt = { ...baseContract, skillCode: 'xlsx_inventory',
      data: { exportTaskPid, downloadUrl, rows: 2, format: 'xlsx', success: true } };
    const view = render(<ResultContractView contract={receipt} />);
    expect(screen.getByTestId('workbook-download')).toHaveAttribute('href', downloadUrl);
    view.rerender(<ResultContractView contract={{ ...receipt, data: { ...receipt.data, downloadUrl: '//other.example/download' } }} />);
    expect(screen.queryByTestId('workbook-download')).toBeNull();
  });

  it('binds model workbook downloads to the returned model, tool and task', () => {
    const exportTaskPid = '01MATK9N4Q4EZWD11VAR17S4SW';
    const downloadUrl = '/api/dynamic/orders/exports/' + exportTaskPid + '/download';
    const receipt = { ...baseContract, skillCode: 'xlsx_model_orders',
      data: { modelCode: 'orders', exportTaskPid, downloadUrl, rows: 1, format: 'xlsx', success: true } };
    const view = render(<ResultContractView contract={receipt} />);
    expect(screen.getByTestId('workbook-download')).toHaveAttribute('href', downloadUrl);
    for (const change of [{ modelCode: 'other' }, { modelCode: '../orders' },
      { downloadUrl: downloadUrl + '?other=1' }, { exportTaskPid: '01MATK9N4Q4EZWD11VAR17S4SV' }]) {
      view.rerender(<ResultContractView contract={{ ...receipt, data: { ...receipt.data, ...change } }} />);
      expect(screen.queryByTestId('workbook-download')).toBeNull();
    }
  });

  it('keeps raw command receipts and fetched records behind explicit execution details', () => {
    render(<ResultContractView contract={{ ...baseContract, skillCode: 'cmd_tpm_create_task', renderHint: 'card',
      data: { recordPid: 'private-record', tpm_task_inserted: 1 } }} />);
    expect(screen.getByTestId('rc-card')).not.toBeVisible();
    expect(screen.getByTestId('rc-diagnostics')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText(/Execution details|执行详情/));
    expect(screen.getByTestId('rc-card')).toBeVisible();
    expect(screen.getByTestId('rc-card')).toHaveTextContent('private-record');
  });

  it('restores created model identity without exposing the execution envelope in the business card', () => {
    render(<ResultContractView contract={{ ...baseContract, skillCode: 'aurabot:model:create', renderHint: 'card',
      data: { data: { displayName: 'Acceptance ledger', modelCode: 'acceptance_ledger', modelPid: 'internal-pid', tableName: 'mt_acceptance_ledger' }, status: 'SUCCESS' } }} />);
    const result = screen.getByTestId('rc-created-model');
    expect(result).toHaveTextContent('Acceptance ledger');
    expect(result).toHaveTextContent('acceptance_ledger');
    expect(result).not.toHaveTextContent('internal-pid');
    expect(result).not.toHaveTextContent('SUCCESS');
    const details = screen.getByTestId('rc-diagnostics');
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent('internal-pid');
  });

  it('shows queried model identity and keeps the nested storage envelope collapsed', () => {
    render(<ResultContractView contract={{ ...baseContract, skillCode: 'aurabot:model:query', renderHint: 'card',
      data: { success: true, data: { matched: true, model: { displayName: 'Read-only ledger', code: 'readonly_ledger', pid: 'private-storage-pid', tableName: 'mt_readonly' } }, status: 'SUCCESS' } }} />);
    const result = screen.getByTestId('rc-queried-model');
    expect(result).toHaveTextContent('Read-only ledger');
    expect(result).toHaveTextContent('readonly_ledger');
    expect(result).not.toHaveTextContent('private-storage-pid');
    expect(result).not.toHaveTextContent('SUCCESS');
    expect(screen.getByTestId('rc-diagnostics')).not.toHaveAttribute('open');
    expect(screen.getByTestId('rc-card')).not.toBeVisible();
    fireEvent.click(screen.getByText(/Execution details|执行详情/));
    expect(screen.getByTestId('rc-card')).toBeVisible();
  });

  it('explains an unmatched model without displaying its protocol envelope', () => {
    render(<ResultContractView contract={{ ...baseContract, skillCode: 'aurabot:model:query', renderHint: 'card',
      data: { success: true, data: { matched: false, model: null }, status: 'SUCCESS' } }} />);
    expect(screen.getByTestId('rc-model-not-found')).toHaveTextContent(/Model not found|未找到该模型/);
    expect(screen.queryByTestId('rc-queried-model')).not.toBeInTheDocument();
    expect(screen.getByTestId('rc-card')).not.toBeVisible();
  });

  it('preserves the complete business code in a result table', () => {
    const code = 'long_' + 'business'.repeat(8);
    render(<ResultContractView contract={{ ...baseContract, renderHint: 'table', table: [{ code }] }} />);
    expect(screen.getByTestId('rc-table')).toHaveTextContent(code);
  });

  it('keeps protocol metadata in expandable execution details', () => {
    render(<ResultContractView contract={{ ...baseContract, renderHint: 'summary', textSummary: 'Ready' }} />);
    const metadata = screen.getByTestId('rc-protocol-meta');
    expect(metadata).not.toBeVisible();
    fireEvent.click(screen.getByText(/Execution details|执行详情/));
    expect(metadata).toBeVisible();
    expect(metadata).toHaveTextContent('output: structured_result');
  });

  it('keeps legacy persisted preview failures diagnostic without claiming failure or execution', () => {
    render(<ResultContractView contract={{ ...baseContract, status: 'failed',
      textSummary: 'AuraBot skill requires confirmation before execution.' }} />);
    const preview = screen.getByTestId('rc-approval-preview');
    expect(preview.querySelector('pre')).not.toBeVisible();
    expect(screen.queryByTestId('result-contract')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(/Approval preview details|审批预览详情/));
    expect(preview.querySelector('pre')).toBeVisible();
    expect(preview).toHaveTextContent('"status": "failed"');
  });

  it('renders status + skillCode + durationMs header', () => {
    render(<ResultContractView contract={baseContract} />);
    expect(screen.getByText('success')).toBeInTheDocument();
    expect(screen.getByText('dsl.query')).toBeInTheDocument();
    expect(screen.getByText('142ms')).toBeInTheDocument();
  });

  it('renders table when renderHint=table', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'table',
      table: [
        { pid: '01REC1', name: 'Acme', total: 100 },
        { pid: '01REC2', name: 'Globex', total: 250 },
      ],
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-table')).toBeInTheDocument();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('Globex')).toBeInTheDocument();
    // Headers
    const headers = screen.getAllByRole('columnheader');
    expect(headers.map((h: HTMLElement) => h.textContent)).toEqual(['记录标识', '名称', 'Total']);
  });

  it('renders protocol metadata for operator inspection', () => {
    const c: ResultContract = {
      ...baseContract,
      outputType: 'structured_result',
      actionability: 'read_only',
      renderHint: 'table',
      table: [
        { pid: '01REC1', name: 'Acme' },
        { pid: '01REC2', name: 'Globex' },
      ],
    };
    render(<ResultContractView contract={c} />);
    const meta = screen.getByTestId('rc-protocol-meta');
    expect(meta).toHaveTextContent('output: structured_result');
    expect(meta).toHaveTextContent('action: read_only');
    expect(meta).toHaveTextContent('render: table');
    expect(meta).toHaveTextContent('rows: 2');
  });

  it('falls back to data.records when table rows are nested there', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'table',
      data: {
        records: [
          { pid: '01REC1', name: 'Nested Acme', total: 100 },
          { pid: '01REC2', name: 'Nested Globex', total: 250 },
        ],
      },
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-table')).toBeInTheDocument();
    expect(screen.getByText('Nested Acme')).toBeInTheDocument();
    expect(screen.getByText('Nested Globex')).toBeInTheDocument();
  });

  it('renders summary when renderHint=summary', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'summary',
      textSummary: 'Found 42 active leads last month.',
      data: { totalLeads: 42, activeLeads: 30 },
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-summary')).toBeInTheDocument();
    expect(screen.getByText('Found 42 active leads last month.')).toBeInTheDocument();
    expect(screen.getByText('totalLeads')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('renders card when renderHint=card', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'card',
      textSummary: 'Customer: Acme Corp',
      data: { industry: 'Manufacturing', tier: 'Gold' },
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-card')).toBeInTheDocument();
    expect(screen.getByText('Customer: Acme Corp')).toBeInTheDocument();
    expect(screen.getByText('Manufacturing')).toBeInTheDocument();
  });

  it('renders timeline when renderHint=timeline', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'timeline',
      data: {
        events: [
          { at: '2026-04-18T09:00', label: 'Lead created' },
          { at: '2026-04-18T14:30', label: 'First contact' },
        ],
      },
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-timeline')).toBeInTheDocument();
    expect(screen.getByText('Lead created')).toBeInTheDocument();
    expect(screen.getByText('First contact')).toBeInTheDocument();
  });

  it('falls back to JSON when no renderHint and no textSummary', () => {
    const c: ResultContract = {
      ...baseContract,
      data: { some: 'raw', payload: 123 },
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-json')).toBeInTheDocument();
  });

  it('renders suggested actions as pills', () => {
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'summary',
      textSummary: 'Done.',
      suggestedActions: [
        { label: 'Create follow-up', skillCode: 'crm.activity.create' },
        { label: 'Export', skillCode: 'dsl.query' },
      ],
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByTestId('rc-suggested-actions')).toBeInTheDocument();
    expect(screen.getByText('Create follow-up')).toBeInTheDocument();
    expect(screen.getByText('Export')).toBeInTheDocument();
  });

  it('failed status uses red styling', () => {
    const c: ResultContract = {
      ...baseContract,
      status: 'failed',
      renderHint: 'summary',
      textSummary: 'Query failed: timeout',
    };
    render(<ResultContractView contract={c} />);
    const statusLabel = screen.getByText('failed');
    expect(statusLabel.className).toContain('text-red-600');
  });

  it('partial_success uses yellow styling', () => {
    const c: ResultContract = {
      ...baseContract,
      status: 'partial_success',
      renderHint: 'table',
      table: [{ a: 1 }],
    };
    render(<ResultContractView contract={c} />);
    const statusLabel = screen.getByText('partial_success');
    expect(statusLabel.className).toContain('text-yellow-600');
  });

  it('truncates table to first 20 rows and shows overflow indicator', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: i, value: `row-${i}` }));
    const c: ResultContract = {
      ...baseContract,
      renderHint: 'table',
      table: rows,
    };
    render(<ResultContractView contract={c} />);
    expect(screen.getByText('row-0')).toBeInTheDocument();
    expect(screen.getByText('row-19')).toBeInTheDocument();
    expect(screen.queryByText('row-20')).not.toBeInTheDocument();
    expect(screen.getByText(/5 more rows/)).toBeInTheDocument();
  });
});

it('renders analytics payloads through the chart card even when the query is empty', () => {
  render(
    <ResultContractView
      contract={{
        ...baseContract,
        skillCode: 'aurabot:chat-bi',
        renderHint: 'card',
        data: { success: true, data: { chartType: 'table', records: [], columns: [], total: 0 } },
      }}
    />,
  );
  expect(screen.getByTestId('chatbi-result-card')).toBeInTheDocument();
  expect(screen.queryByTestId('rc-card')).not.toBeInTheDocument();
});


describe('reference lookup presentation', () => {
  it('asks for clarification without presenting internal lookup errors as results', () => {
    render(<ResultContractView contract={{ ...baseContract, status: 'failed',
      skillCode: 'platform_resolve_reference', data: { message: 'Internal lookup failure' } }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/选择具体记录|select a specific record/);
    expect(screen.queryByText('Internal lookup failure')).toBeNull();
  });

  it.each(['platform.resolve_reference', 'platform_resolve_reference'])(
    'shows the matched business label and keeps %s protocol fields in collapsed details', (skillCode) => {
      render(<ResultContractView contract={{...baseContract,skillCode,renderHint:'card',data:{
        success:true,displayValue:'Huachen Manufacturing',storedValue:'01CUSTOMER',
        modelCode:'projects',targetModel:'customers',fieldCode:'customer_id',durationMs:5,
      }}} />);
      expect(screen.getByTestId('reference-resolution-result')).toHaveTextContent('Huachen Manufacturing');
      expect(screen.getByText('storedValue')).not.toBeVisible();
      expect(screen.getByText('01CUSTOMER')).not.toBeVisible();
      const details=screen.getByTestId('reference-resolution-details');
      expect(details).not.toHaveAttribute('open');
      fireEvent.click(details.querySelector('summary')!);
      expect(details).toHaveAttribute('open');
      expect(screen.getByText('01CUSTOMER')).toBeVisible();
    },
  );
  it('does not certify an incomplete reference result or expose its internal identifier', () => {
    render(<ResultContractView contract={{...baseContract,skillCode:'platform.resolve_reference',renderHint:'card',data:{storedValue:'01CUSTOMER'}}} />);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByText('01CUSTOMER')).not.toBeInTheDocument();
  });
});

it('projects canonical DSL lists as business tables without storage identities or inferred charts', () => {
  render(<ResultContractView contract={{ ...baseContract, skillCode: 'list:customer', renderHint: 'table', table: [{ tenant_id: 'private-tenant', pid: 'private-pid', name: 'Customer', active: true, created_at: 'private-date', row_version: 3 }] }} />);
  expect(screen.getByTestId('chatbi-result-card')).toHaveAttribute('data-chart-type', 'table');
  expect(screen.getByText('Customer')).toBeVisible();
  expect(screen.queryByText('private-tenant')).not.toBeInTheDocument();
  expect(screen.queryByText('private-pid')).not.toBeInTheDocument();
  expect(screen.queryByText('private-date')).not.toBeInTheDocument();
});

describe('related record evidence', () => {
  it('keeps scope and partial coverage visible while collapsing business facts', () => {
    const receipt = { ...baseContract, skillCode: 'platform.related_records',
      data: { outcome: 'visible_records', route: ['设备', '工单'], partial: true, rows: [{ 主题: '泵维修' }] } };
    const view = render(<ResultContractView contract={receipt} />);
    const card = screen.getByTestId('related-evidence');
    expect(card).toHaveTextContent('设备 → 工单');
    expect(card).toHaveTextContent(/部分结果|Partial results/);
    expect(screen.getByText('泵维修')).not.toBeVisible();
    fireEvent.click(card.querySelector('summary')!);
    expect(screen.getByText('泵维修')).toBeVisible();
    view.rerender(<ResultContractView contract={{ ...receipt, data: { outcome: 'unavailable' } }} />);
    expect(screen.queryByTestId('related-evidence')).toBeNull();
    expect(screen.getByTestId('related-unavailable')).toBeVisible();
  });
});

it('shows the full population and the business conditions without exposing discovery metadata', () => {
  const receipt = { ...baseContract, skillCode: 'platform.filter_set',
    data: { outcome: 'set_result', scope: '当前筛选', scanned: 23, count: 1, conditions: '维修中',
      coverage: '当前成员可见', rows: ['循环泵'] } };
  const view = render(<ResultContractView contract={receipt} />);
  const card = screen.getByTestId('set-evidence');
  expect(card).toHaveTextContent('1 / 23');
  fireEvent.click(card.querySelector('summary')!);
  expect(screen.getByText('循环泵')).toBeVisible();
  expect(card).toHaveTextContent('当前成员可见');
  view.rerender(<ResultContractView contract={{ ...receipt, data: { outcome: 'metric_notice' } }} />);
  expect(screen.queryByTestId('related-unavailable')).toBeNull();
  view.rerender(<ResultContractView contract={{ ...receipt, data: { outcome: 'definitions' } }} />);
  expect(screen.queryByTestId('related-unavailable')).toBeNull();
  expect(screen.queryByTestId('set-evidence')).toBeNull();
});

it('shows business values and keeps full paths in calculation details', () => {
  const receipt = { ...baseContract, skillCode: 'platform.filter_set',
    data: { outcome: 'aggregate_result', dimension: '设备', conditions: '按设备分组',
      columns: ['工单（设备） → 耗材（工单） · 数量合计'],
      rows: [{group:'设备甲',values:['12']},{group:'设备乙',values:['—']}] } };
  render(<ResultContractView contract={receipt} />);
  const card = screen.getByTestId('aggregate-evidence');
  expect(card).toHaveTextContent('设备甲');
  expect(card).toHaveTextContent('12');
  expect(card).toHaveTextContent('—');
  fireEvent.click(card.querySelector('summary')!);
  expect(screen.getByText('按设备分组')).toBeVisible();
  expect(screen.getByText(receipt.data.columns[0])).toBeVisible();
});
