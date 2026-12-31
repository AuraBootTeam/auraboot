import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BlockConfig } from '~/framework/meta/schemas/types';
import type { SchemaRuntime } from '~/framework/meta/runtime/schema-runtime';
import { evaluateCondition as evaluateExpressionCondition } from '~/framework/meta/runtime/expression/evaluator';

import { MetricStripBlockRenderer } from '../MetricStripBlockRenderer';
import { CandidateListBlockRenderer } from '../CandidateListBlockRenderer';
import {
  parseLadderRungs,
  ReviewDrawerBlockRenderer,
  safeExternalUrl,
} from '../ReviewDrawerBlockRenderer';
import { RecordInspectorBlockRenderer } from '../RecordInspectorBlockRenderer';
import { WorkbenchActionBarBlockRenderer } from '../WorkbenchActionBarBlockRenderer';
import { EvidencePanelBlockRenderer } from '../EvidencePanelBlockRenderer';
import { ArtifactTimelineBlockRenderer } from '../ArtifactTimelineBlockRenderer';
import { StatusBannerBlockRenderer } from '../StatusBannerBlockRenderer';
import { StageRailBlockRenderer } from '../StageRailBlockRenderer';
import { FiltersBlockRenderer } from '../FiltersBlockRenderer';
import { useRuntimeStateSubscription } from '../workbenchBlockUtils';
import { fetchResult } from '~/shared/services/http-client';
import { registerConfirmDialog, unregisterConfirmDialog } from '~/utils/confirmDialog';
import * as timezoneContext from '~/contexts/TimezoneContext';
import { useDictWithExtras } from '~/framework/smart/hooks/useDictWithExtras';
vi.mock('~/framework/smart/hooks/useDictWithExtras', () => ({
  useDictWithExtras: vi.fn(() => ({ items: [], loading: false })),
}));

vi.mock('~/shared/services/http-client', () => ({
  fetchResult: vi.fn(() => Promise.resolve({ code: '0', data: {} })),
}));

function makeRuntime(overrides: Partial<any> = {}): SchemaRuntime {
  const context: Record<string, any> = {
    locale: 'en-US',
    t: (k: string) => k,
    form: {},
    global: {},
    state: {},
  };
  const updateState = vi.fn((scopeId: string, key: string, value: any) => {
    context.state[key] = value;
  });
  const data = overrides.data ?? {};
  const reload = vi.fn().mockResolvedValue(undefined);
  const stub = {
    getContext: () => context,
    getEvaluator: () => ({
      evaluateCondition: (expr: string, expressionContext = context) =>
        evaluateExpressionCondition(expr, expressionContext as any),
      evaluateTemplate: (tpl: string) => tpl,
      evaluateObject: (obj: any) => obj,
    }),
    getDataSourceManager: () => ({
      getData: (id: string) => data[id],
      has: (id: string) => Object.prototype.hasOwnProperty.call(data, id),
      register: vi.fn(),
      reload,
    }),
    getStateManager: () => ({
      updateState,
      getContext: () => context,
      getFieldMeta: () => undefined,
      getFieldValue: (_scopeId: string, field: string) => context.form[field],
      updateField: (_scopeId: string, field: string, value: unknown) => {
        context.form[field] = value;
      },
    }),
    getScopeId: () => 'scope-1',
    getSchema: () => ({ id: 'test_schema', modelCode: 'test_model' }),
    __updateState: updateState,
    __reload: reload,
    triggerFieldLinkage: vi.fn(),
    ...overrides,
  };
  return stub as unknown as SchemaRuntime;
}

describe('FiltersBlockRenderer', () => {
  it('removes hidden filter wrappers from the grid and restores them when their condition changes', () => {
    const runtime = makeRuntime();
    runtime.getContext().form = { scope: 'ALL' };
    const block = {
      id: 'conditional-filters',
      blockType: 'filters',
      fields: [
        { field: 'scope', label: 'Scope' },
        { field: 'category', label: 'Category', visibleWhen: "form.scope == 'CATEGORY'" },
      ],
    } as any;
    const view = render(<FiltersBlockRenderer block={block} runtime={runtime} />);
    expect(view.container.querySelector('[data-authoring-node-id="category"]')).toBeNull();
    runtime.getContext().form = { scope: 'CATEGORY' };
    view.rerender(<FiltersBlockRenderer block={block} runtime={runtime} />);
    expect(view.container.querySelector('[data-authoring-node-id="category"]')).not.toBeNull();
  });
  it('resets only declared filter inputs before the configured reset action when enabled', async () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().form = { keyword: 'old query', status: 'ARCHIVED', unrelated: 'keep' };
    const block = {
      id: 'reset-inputs',
      blockType: 'filters',
      resetFieldsOnReset: true,
      fields: [
        { field: 'keyword', label: 'Keyword' },
        { field: 'status', label: 'Status' },
      ],
      onReset: { action: 'state.set', args: { appliedFilters: null } },
    } as any;
    render(<FiltersBlockRenderer block={block} runtime={runtime} />);
    fireEvent.click(screen.getByTestId('filter-btn-reset'));
    await waitFor(() =>
      expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'appliedFilters', null),
    );
    expect(runtime.getContext().form).toEqual({
      keyword: null,
      status: null,
      unrelated: 'keep',
    });
  });
  it('executes direct workbench search and reset actions without page-level handlers', async () => {
    const runtime = makeRuntime() as any;
    const block = {
      id: 'queue_filters',
      blockType: 'filters',
      fields: [],
      onSearch: { action: 'dataSource.reload', args: { dataSourceId: 'queue' } },
      onReset: { action: 'state.set', args: { searchKeyword: '' } },
    } as unknown as BlockConfig;

    render(<FiltersBlockRenderer block={block} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('filter-btn-search'));
    await waitFor(() => expect(runtime.__reload).toHaveBeenCalledWith('queue'));

    fireEvent.click(screen.getByTestId('filter-btn-reset'));
    await waitFor(() =>
      expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'searchKeyword', ''),
    );
  });

  it('renders the compact workbench filter surface without changing action semantics', () => {
    const runtime = makeRuntime();
    const block = {
      id: 'queue_filters',
      blockType: 'filters',
      density: 'compact',
      fields: [{ id: 'lead_status_filter', field: 'status', label: 'Status' }],
    } as unknown as BlockConfig;

    const { container } = render(<FiltersBlockRenderer block={block} runtime={runtime} />);

    const filter = container.querySelector('.filters-block');
    expect(filter).toHaveAttribute('data-density', 'compact');
    expect(filter).toHaveClass('bg-panel', 'px-4', 'py-1.5');
    expect(container.querySelector('[data-authoring-node-id="lead_status_filter"]')).not.toBeNull();
  });
});

describe('MetricStripBlockRenderer', () => {
  it('maps queue status colors and only opens valid links in an isolated tab', () => {
    const record = { state: 'pending', url: 'https://shop.example.com/?store=west' };
    const runtime = makeRuntime({
      getContext: () => ({ locale: 'en-US', t: (key: string) => key, record, state: {}, global: {}, form: {} }),
    });
    const block = { id: 'checks', blockType: 'metric-strip', variant: 'queue', columns: 2, context: '${record}',
      metrics: [{ key: 'profile', label: 'Visit', valueField: 'state', linkField: 'url',
        tone: 'gray', toneMap: { pending: 'amber', ready: 'green' } }] } as any;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      const view = render(<MetricStripBlockRenderer block={block} runtime={runtime} />);
      expect(screen.getByTestId('metric-strip')).toHaveClass('lg:grid-cols-2');
      expect(screen.getByText('pending')).toHaveClass('text-status-amber');
      fireEvent.click(screen.getByTestId('metric-strip-item-profile'));
      expect(open).toHaveBeenCalledWith(record.url, '_blank', 'noopener,noreferrer');
      record.url = 'invalid';
      record.state = 'ready';
      view.rerender(<MetricStripBlockRenderer block={block} runtime={runtime} />);
      expect(screen.getByText('ready')).toHaveClass('text-status-green');
      expect(screen.getByTestId('metric-strip-item-profile')).toBeDisabled();
    } finally {
      open.mockRestore();
    }
  });

  it('reads nested metrics from the loaded parent record without fetching a second statistics source', () => {
    const record = { summary: { recipients: 5, read: 2, acknowledged: null } };
    const getData = vi.fn(() => { throw new Error('A second data source must not be read'); });
    const runtime = makeRuntime({
      getContext: () => ({ locale: 'en-US', t: (key: string) => key, record, state: {}, global: {}, form: {} }),
      getDataSourceManager: () => ({ getData }),
    });
    const block = { id: 'parent-metrics', blockType: 'metric-strip', context: '${record}', metrics: [
      { key: 'recipients', label: 'Recipients', valueField: 'summary.recipients' },
      { key: 'read', label: 'Read', valueField: 'summary.read' },
      { key: 'ack', label: 'Acknowledged', valueField: 'summary.acknowledged', valueMap: { __empty: 'Not applicable' } },
    ] } as BlockConfig;
    const view = render(<MetricStripBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('metric-strip-item-recipients')).toHaveTextContent('5');
    expect(screen.getByTestId('metric-strip-item-read')).toHaveTextContent('2');
    expect(screen.getByTestId('metric-strip-item-ack')).toHaveTextContent('Not applicable');
    record.summary.read = 4;view.rerender(<MetricStripBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('metric-strip-item-read')).toHaveTextContent('4');expect(getData).not.toHaveBeenCalled();
  });
  it('fits four compact indicators in two columns on phones', () => {
    const runtime = makeRuntime({ data: { summary: { count: 12 } } });
    const block = {
      id: 'compact-four', blockType: 'metric-strip', density: 'compact', columns: 4,
      dataSource: 'summary',
      metrics: ['a','b','c','d'].map(key => ({ key, label: key, valueField: 'count' })),
    } as unknown as BlockConfig;
    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('metric-strip')).toHaveClass('min-[360px]:grid-cols-2','xl:grid-cols-4');
  });

  it('renders compact cards for dense operational workbenches', () => {
    const runtime = makeRuntime({ data: { summary: { availableCount: 12 } } });
    const block = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      density: 'compact',
      metrics: [
        {
          key: 'available',
          label: 'Available',
          valueField: 'availableCount',
          subText: 'Still in the pool',
        },
      ],
    } as unknown as BlockConfig;

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-metrics')).toHaveAttribute('data-density', 'compact');
    expect(screen.getByTestId('metric-strip-item-available')).toHaveClass('h-20', 'p-3');
    expect(screen.getByTestId('metric-strip-item-available')).toHaveAttribute(
      'aria-description',
      'Still in the pool',
    );
    expect(screen.queryByTestId('metric-strip-subtext-available')).not.toBeInTheDocument();
  });

  it('renders a stable empty state when no metrics are configured', () => {
    const runtime = makeRuntime();
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-empty')).toHaveTextContent('No data');
  });

  it('renders the data source loading state before metric data arrives', () => {
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => null,
        getState: () => ({ data: null, loading: true, error: null }),
        has: () => true,
        register: vi.fn(),
        reload: vi.fn(),
      }),
    });
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [{ key: 'confirmed', label: 'Confirmed', valueField: 'confirmedCount' }],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-loading')).toHaveTextContent('Loading...');
  });

  it('renders the data source error state', () => {
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => null,
        getState: () => ({
          data: null,
          loading: false,
          error: new Error('metrics failed'),
        }),
        has: () => true,
        register: vi.fn(),
        reload: vi.fn(),
      }),
    });
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [{ key: 'confirmed', label: 'Confirmed', valueField: 'confirmedCount' }],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByRole('alert')).toHaveTextContent('metrics failed');
  });

  it('renders multiple metrics from one data source and writes state on click', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          confirmedCount: 2,
          pendingCount: 7,
          pendingText: 'manual review',
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        { key: 'confirmed', label: 'Confirmed', valueField: 'confirmedCount', tone: 'green' },
        {
          key: 'pending',
          label: 'Pending',
          valueField: 'pendingCount',
          subTextField: 'pendingText',
          tone: 'amber',
          onClick: {
            action: 'state.set',
            args: { lineFilter: { status: 'pending' } },
          },
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByText('Confirmed')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('manual review')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('metric-strip-item-pending'));

    expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'lineFilter', {
      status: 'pending',
    });
  });

  it('formats numeric metrics with the configured maximum precision', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          matchability: 68.23529411764706,
          complete: '100.0000',
          revenue: 1234,
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'quality_metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      variant: 'chips',
      metrics: [
        {
          key: 'matchability',
          label: 'Matchability',
          valueField: 'matchability',
          precision: 2,
          unit: '%',
        },
        {
          key: 'complete',
          label: 'Complete',
          valueField: 'complete',
          precision: 2,
          unit: '%',
        },
        {
          key: 'revenue',
          label: 'Revenue',
          valueField: 'revenue',
          valueType: 'currency',
          currencyCode: 'CNY',
          precision: 0,
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-matchability')).toHaveTextContent('68.24 %');
    expect(screen.getByTestId('metric-strip-item-complete')).toHaveTextContent('100 %');
    expect(screen.getByTestId('metric-strip-item-revenue')).toHaveTextContent('CN¥1,234');
  });

  it('surfaces metric cards on a white token surface, not a large tinted fill', () => {
    const runtime = makeRuntime({ data: { summary: { c: 3 } } });
    const block: BlockConfig = {
      id: 'm',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [{ key: 'k', label: 'Done', valueField: 'c', tone: 'green' }],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    const card = screen.getByTestId('metric-strip-item-k');
    // Design-system §1.2: cards are white-surfaced (bg-panel); the tone must not
    // paint the whole card with a legacy pastel fill.
    expect(card.className).toContain('bg-panel');
    expect(card.className).not.toMatch(/bg-(emerald|amber|rose|violet|green|blue)-50/);
  });

  it('renders a tone-tinted lucide icon chip when a metric declares one', async () => {
    const runtime = makeRuntime({ data: { summary: { c: 3 } } });
    const block: BlockConfig = {
      id: 'm',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [{ key: 'k', label: 'Pending', valueField: 'c', tone: 'amber', icon: 'Inbox' }],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    const card = screen.getByTestId('metric-strip-item-k');
    // A real lucide <svg> renders, inside a chip carrying the amber status token.
    await waitFor(() => expect(card.querySelector('svg.lucide-inbox')).not.toBeNull());
    expect(card.querySelector('.text-status-amber')).not.toBeNull();
  });

  it('renders no icon glyph for an unresolvable icon name (no fallback abbreviation)', () => {
    const runtime = makeRuntime({ data: { summary: { c: 3 } } });
    const block: BlockConfig = {
      id: 'm',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [{ key: 'k', label: 'X', valueField: 'c', icon: 'DefinitelyNotALucideIcon_zzz' }],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-k').querySelector('svg')).toBeNull();
  });

  it('renders a trend delta colored by its direction', () => {
    const runtime = makeRuntime({ data: { summary: { c: 42 } } });
    const block: BlockConfig = {
      id: 'm',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        { key: 'k', label: 'Revenue', valueField: 'c', trend: '+12%', trendDirection: 'up' },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    const trend = screen.getByTestId('metric-strip-trend-k');
    expect(trend).toHaveTextContent('+12%');
    // up is good → green status token; a flat/down direction would not use this class.
    expect(trend.className).toContain('text-status-green');
  });

  it('renders localized metric subText without leaking object text', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          confirmedCount: 3,
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        {
          key: 'confirmed',
          label: 'Confirmed',
          valueField: 'confirmedCount',
          subText: {
            'zh-CN': '含 MOQ/SPQ/币种/有效期',
            'en-US': 'Includes MOQ/SPQ/currency/validity',
          },
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-confirmed')).toHaveTextContent(
      'Includes MOQ/SPQ/currency/validity',
    );
    expect(screen.queryByText('[object Object]')).toBeNull();
  });

  it('rerenders when its data source publishes data after initial render', () => {
    const data: Record<string, any> = {
      summary: null,
    };
    const subscribers = new Set<(state: any) => void>();
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: (id: string) => data[id],
        has: (id: string) => Object.prototype.hasOwnProperty.call(data, id),
        register: vi.fn(),
        reload: vi.fn(),
        subscribe: (_id: string, callback: (state: any) => void) => {
          subscribers.add(callback);
          return () => subscribers.delete(callback);
        },
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        { key: 'confirmed', label: 'Confirmed', valueField: 'confirmedCount', tone: 'green' },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('metric-strip-item-confirmed')).toHaveTextContent('-');

    act(() => {
      data.summary = { confirmedCount: 2 };
      subscribers.forEach((callback) =>
        callback({
          data: data.summary,
          loading: false,
          error: null,
          lastFetch: Date.now(),
        }),
      );
    });

    expect(screen.getByTestId('metric-strip-item-confirmed')).toHaveTextContent('2');
  });

  it('renders compact chips and reads values from JSON string fields', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          reasonBreakdown: '{"match_multi_candidate":48,"unrecognized_category":1}',
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'reason_filters',
      blockType: 'metric-strip',
      dataSource: 'summary',
      variant: 'chips',
      title: 'Reason Breakdown',
      metrics: [
        {
          key: 'multi',
          label: 'Multiple Candidates',
          valueField: 'reasonBreakdown.match_multi_candidate',
          onClick: {
            action: 'state.set',
            args: { reasonFilterCodes: ['match_multi_candidate'] },
          },
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-reason_filters')).toHaveTextContent('Reason Breakdown');
    expect(screen.getByTestId('metric-strip-item-multi')).toHaveTextContent('48');
    fireEvent.click(screen.getByTestId('metric-strip-item-multi'));
    expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'reasonFilterCodes', [
      'match_multi_candidate',
    ]);
  });

  it('hides conditional chip metrics until their visibleWhen state is true', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          reasonBreakdown: {
            match_multi_candidate: 48,
          },
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'reason_filters',
      blockType: 'metric-strip',
      dataSource: 'summary',
      variant: 'chips',
      metrics: [
        {
          key: 'multi',
          label: 'Multiple Candidates',
          valueField: 'reasonBreakdown.match_multi_candidate',
        },
        {
          key: 'clear',
          label: 'Clear Filter',
          value: 'x',
          align: 'end',
          visibleWhen: 'state.reasonFilterCodes != null && state.reasonFilterCodes.length > 0',
        },
      ],
    };

    const { rerender } = render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-multi')).toBeVisible();
    expect(screen.queryByTestId('metric-strip-item-clear')).toBeNull();

    runtime.getContext().state.reasonFilterCodes = ['match_multi_candidate'];
    rerender(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-clear')).toHaveClass('ml-auto');
  });

  it('maps boolean metric values to configured display text', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          dirty: true,
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        {
          key: 'dirty',
          label: 'Export State',
          valueField: 'dirty',
          valueMap: {
            true: 'Dirty',
            false: 'Synced',
          },
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip-item-dirty')).toHaveTextContent('Dirty');
  });

  it('keeps card metrics fixed-size when a value is long', () => {
    const runtime = makeRuntime({
      data: {
        summary: {
          feeAmount: 0,
          ruleFile:
            'Acme-PCBA-process-fee-pricing-rule-V1.3-20260126-updated-copy-with-a-very-long-name.xls',
          importedAt: '2026-06-15 10:23:03.589449+00',
        },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'process_fee_metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      metrics: [
        { key: 'fee', label: 'Process Fee', valueField: 'feeAmount', tone: 'blue' },
        {
          key: 'rule_file',
          label: 'Rule Excel',
          valueField: 'ruleFile',
          subTextField: 'importedAt',
        },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip')).toHaveClass('items-stretch');
    expect(screen.getByTestId('metric-strip-item-fee')).toHaveClass('h-28', 'overflow-hidden');
    expect(screen.getByTestId('metric-strip-item-rule_file')).toHaveClass(
      'h-28',
      'overflow-hidden',
    );
    expect(screen.getByTestId('metric-strip-value-rule_file')).toHaveClass('min-w-0', 'truncate');
    expect(screen.getByTestId('metric-strip-subtext-rule_file')).toHaveClass('line-clamp-2');
  });

  it('supports configured card columns for full-row metric layouts', () => {
    const runtime = makeRuntime({
      data: {
        summary: { discovered: 9, followed: 6, skipped: 7 },
      },
    }) as any;
    const block: BlockConfig = {
      id: 'run_metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      columns: 3,
      metrics: [
        { key: 'discovered', label: 'Discovered', valueField: 'discovered' },
        { key: 'followed', label: 'Followed', valueField: 'followed' },
        { key: 'skipped', label: 'Skipped', valueField: 'skipped' },
      ],
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip')).toHaveClass(
      'grid-cols-1',
      'sm:grid-cols-2',
      'lg:grid-cols-3',
    );
  });

  it('keeps a configured four-card strip responsive before the desktop breakpoint', () => {
    const runtime = makeRuntime({
      data: { summary: { a: 1, b: 2, c: 3, d: 4 } },
    }) as any;
    const block: BlockConfig = {
      id: 'forecast_metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      columns: 4,
      metrics: ['a', 'b', 'c', 'd'].map((key) => ({ key, label: key, valueField: key })),
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip')).toHaveClass(
      'grid-cols-1',
      'sm:grid-cols-2',
      'xl:grid-cols-4',
    );
  });

  it('keeps a configured five-card strip on one row at wide desktop widths', () => {
    const runtime = makeRuntime({
      data: { summary: { a: 1, b: 2, c: 3, d: 4, e: 5 } },
    }) as any;
    const block: BlockConfig = {
      id: 'lead_pool_metrics',
      blockType: 'metric-strip',
      dataSource: 'summary',
      columns: 5,
      metrics: ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, label: key, valueField: key })),
    };

    render(<MetricStripBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('metric-strip')).toHaveClass(
      'grid-cols-1',
      'sm:grid-cols-2',
      'lg:grid-cols-3',
      'xl:grid-cols-5',
    );
  });
});

describe('WorkbenchActionBarBlockRenderer', () => {
  it('subscribes action readiness to its declared data source and releases the subscription', async () => {
    const runtime = makeRuntime() as any;
    const ctx = runtime.getContext();
    ctx.dataSourceStatus = { media: { loading: true, error: false } };
    let changed: (() => void) | undefined;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((_id, callback) => {
      changed = callback;
      return unsubscribe;
    });
    runtime.getDataSourceManager = () => ({ subscribe });
    const block = {
      id: 'media_actions',
      blockType: 'workbench-action-bar',
      dataSource: 'media',
      actions: [
        {
          code: 'add',
          label: 'Add',
          disabledWhen: '\$\{dataSourceStatus.media.loading || dataSourceStatus.media.error}',
          onClick: { action: 'state.set', args: { added: true } },
        },
      ],
    } as BlockConfig;
    const view = render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('workbench-action-add')).toBeDisabled();
    expect(subscribe).toHaveBeenCalledWith('media', expect.any(Function));
    act(() => {
      ctx.dataSourceStatus.media.loading = false;
      changed?.();
    });
    expect(screen.getByTestId('workbench-action-add')).toBeEnabled();
    act(() => {
      ctx.dataSourceStatus.media.error = true;
      changed?.();
    });
    expect(screen.getByTestId('workbench-action-add')).toBeDisabled();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('keeps the clicked target and revision through confirmation without interpreting business text twice', async () => {
    const runtime = makeRuntime() as any;
    const ctx = runtime.getContext();
    ctx.state.selectedProduct = { pid: 'product-1', title: '\$\{state.secret}' };
    ctx.state.secret = 'must-not-replace-title';
    ctx.dataSource = { media: { revision: 'revision-1' } };
    let confirm: ((accepted: boolean) => void) | undefined;
    registerConfirmDialog(
      () =>
        new Promise<boolean>((resolve) => {
          confirm = resolve;
        }),
    );
    try {
      const block = {
        id: 'media_actions',
        blockType: 'workbench-action-bar',
        actions: [
          {
            code: 'remove',
            label: 'Remove',
            confirm: { en: 'Unlink this image?' },
            onClick: {
              action: 'command.execute',
              args: {
                command: 'catalog:unlink',
                payload: {
                  productPid: '\$\{state.selectedProduct.pid}',
                  title: '\$\{state.selectedProduct.title}',
                  expectedRevision: '\$\{dataSource.media.revision}',
                },
              },
            },
          },
        ],
      } as BlockConfig;
      render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);
      fireEvent.click(screen.getByTestId('workbench-action-remove'));
      expect(confirm).toBeTypeOf('function');
      expect(screen.getByTestId('workbench-action-remove')).toBeDisabled();
      expect(screen.getByTestId('workbench-action-remove')).toHaveTextContent('Remove');
      expect(fetchResult).not.toHaveBeenCalled();
      ctx.state.selectedProduct = { pid: 'product-2', title: 'Another product' };
      ctx.dataSource.media.revision = 'revision-2';
      await act(async () => {
        confirm?.(true);
      });
      expect(fetchResult).toHaveBeenCalledWith(
        '/api/meta/commands/execute/catalog:unlink',
        expect.objectContaining({
          params: expect.objectContaining({
            payload: {
              productPid: 'product-1',
              title: '\$\{state.secret}',
              expectedRevision: 'revision-1',
            },
          }),
        }),
      );
    } finally {
      unregisterConfirmDialog();
    }
  });

  it('executes no command when a prepared confirmation is cancelled', async () => {
    registerConfirmDialog(async () => false);
    try {
      const runtime = makeRuntime() as any;
      const block = {
        id: 'media_actions',
        blockType: 'workbench-action-bar',
        actions: [
          {
            code: 'remove_cancel',
            label: 'Remove',
            confirm: { en: 'Unlink?' },
            onClick: {
              action: 'command.execute',
              args: { command: 'catalog:unlink', payload: { productPid: 'product-1' } },
            },
          },
        ],
      } as BlockConfig;
      render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('workbench-action-remove_cancel'));
      });
      expect(fetchResult).not.toHaveBeenCalled();
    } finally {
      unregisterConfirmDialog();
    }
  });

  beforeEach(() => {
    vi.mocked(fetchResult).mockReset();
    vi.mocked(fetchResult).mockResolvedValue({ code: '0', data: {} } as any);
  });

  it('renders configured actions and executes their lifecycle', async () => {
    const runtime = makeRuntime() as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'download_new_bom',
          label: 'Download New BOM',
          variant: 'primary',
          onClick: {
            action: 'dataSource.reload',
            args: { ids: ['summary', 'lines'] },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    const button = screen.getByTestId('workbench-action-download_new_bom');
    expect(button).toHaveTextContent('Download New BOM');

    fireEvent.click(button);

    expect(runtime.__reload).toHaveBeenCalledWith(['summary', 'lines']);
  });

  it('supports bare compact action bars for workbench headers', () => {
    const runtime = makeRuntime() as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      surface: 'bare',
      density: 'compact',
      actions: [
        {
          code: 'download',
          label: 'Download',
          variant: 'primary',
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    const bar = screen.getByTestId('workbench-action-bar');
    expect(bar).not.toHaveClass('border');
    expect(screen.getByTestId('workbench-action-download')).toHaveClass(
      'text-xs',
      'max-sm:min-h-[44px]',
      'max-sm:min-w-[44px]',
      'max-sm:text-sm',
    );
  });

  it('renders an optional section title beside the action group', () => {
    const runtime = makeRuntime() as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      title: 'Price Waterfall',
      surface: 'bare',
      actions: [
        {
          code: 'run_sourcing',
          label: 'Run Sourcing',
          variant: 'primary',
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByRole('heading', { name: 'Price Waterfall' })).toBeInTheDocument();
    expect(screen.getByTestId('workbench-action-run_sourcing')).toHaveTextContent('Run Sourcing');
  });

  it('supports JSON-like string fields in action visibility conditions', () => {
    const context: Record<string, any> = {
      locale: 'zh-CN',
      t: (k: string) => k,
      form: {
        bom_task_status: 'completed',
        bom_task_header_mapping: JSON.stringify({
          llmDecision: { status: 'suggested' },
        }),
      },
      global: {},
      state: {},
    };
    const runtime = makeRuntime({
      getContext: () => context,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          variant: 'primary',
          visibleWhen:
            "form.bom_task_status == 'completed' && form.bom_task_header_mapping.llmDecision.status == 'suggested'",
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('workbench-action-review_format_with_llm')).toHaveTextContent(
      'LLM 复核格式',
    );
  });

  it('shows configured success feedback after a command action completes', async () => {
    const showToast = vi.fn();
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      data: { success: true, applied: true },
    } as any);
    const runtime = makeRuntime({
      getShowToast: () => showToast,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              reload: ['taskSummary'],
              feedback: {
                loadingLabel: '复核中...',
                successMessage: 'LLM 已复核格式，已重新解析 BOM',
                rejectedMessage: 'LLM 未能给出可自动应用的格式建议',
                errorMessage: 'LLM 复核失败，请稍后重试',
              },
            },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    const action = screen.getByTestId('workbench-action-review_format_with_llm');
    expect(action).not.toHaveAttribute('aria-busy');
    fireEvent.click(action);
    expect(action).toBeDisabled();
    expect(action).toHaveAttribute('aria-busy', 'true');
    expect(action).toHaveTextContent('复核中...');

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('LLM 已复核格式，已重新解析 BOM', 'success');
    });
    await waitFor(() => expect(action).not.toHaveAttribute('aria-busy'));
    expect(runtime.__reload).toHaveBeenCalledWith(['taskSummary']);
  });

  it('renders a command result receipt with links to created business records', async () => {
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      data: {
        success: true,
        accountId: 'ACC-1',
        opportunityId: 'OPP-1',
        accountCount: 1,
        skippedCount: 2,
      },
    } as any);
    const navigateTo = vi.fn();
    const runtime = makeRuntime({ navigateTo }) as any;
    const block = {
      id: 'lead_actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'convert_lead',
          label: 'Convert',
          resultReceipt: {
            title: 'Conversion completed',
            warningCountField: 'skippedCount',
            warningDescription: 'Review skipped items',
            fields: [
              {
                key: 'accounts',
                label: 'Accounts created',
                resultField: 'accountCount',
                tone: 'green',
              },
              {
                key: 'skipped',
                label: 'Skipped',
                resultField: 'skippedCount',
                tone: 'amber',
              },
            ],
            links: [
              {
                key: 'account',
                label: 'Open account',
                resultField: 'accountId',
                to: '/p/crm_account_common/view/${value}',
              },
              {
                key: 'opportunity',
                label: 'Open opportunity',
                resultField: 'opportunityId',
                to: '/p/crm_opportunity_common/view/${value}',
              },
            ],
          },
          onClick: {
            action: 'command.execute',
            args: {
              command: 'crm:convert_lead',
              targetRecordPid: 'LEAD-1',
            },
          },
        },
      ],
    } as unknown as BlockConfig;

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);
    fireEvent.click(screen.getByTestId('workbench-action-convert_lead'));

    await waitFor(() => {
      expect(screen.getByTestId('workbench-result-receipt')).toHaveTextContent(
        'Conversion completed',
      );
    });
    expect(screen.getByTestId('workbench-result-receipt')).toHaveClass('border-status-amber');
    expect(screen.getByText('Review skipped items')).toBeVisible();
    expect(screen.getByTestId('workbench-result-receipt-field-accounts')).toHaveTextContent(
      'Accounts created1',
    );
    expect(screen.getByTestId('workbench-result-receipt-field-skipped')).toHaveTextContent(
      'Skipped2',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open opportunity' }));
    expect(navigateTo).toHaveBeenCalledWith('/p/crm_opportunity_common/view/OPP-1');
  });

  it('shows configured rejected feedback when a command returns business failure', async () => {
    const showToast = vi.fn();
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      data: { success: false, applied: false, reason: 'low_confidence' },
    } as any);
    const runtime = makeRuntime({
      getShowToast: () => showToast,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              reload: ['taskSummary'],
              feedback: {
                rejectedMessage: 'LLM 未能给出可自动应用的格式建议',
              },
            },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('workbench-action-review_format_with_llm'));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('LLM 未能给出可自动应用的格式建议', 'warning');
    });
    expect(runtime.__reload).toHaveBeenCalledWith(['taskSummary']);
  });

  it('unwraps platform command envelopes before deciding command feedback', async () => {
    const showToast = vi.fn();
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      message: 'OK',
      data: {
        commandCode: 'bom:explore_format',
        phaseReached: 'completed',
        data: {
          success: false,
          applied: false,
          reason: 'empty_result',
          taskId: 'TASK-1',
        },
        executionTimeMs: 606,
      },
    } as any);
    const runtime = makeRuntime({
      getShowToast: () => showToast,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              feedback: {
                successMessage: 'LLM 已复核格式，已重新解析 BOM',
                rejectedMessage: 'LLM 未能给出可自动应用的格式建议',
              },
            },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('workbench-action-review_format_with_llm'));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('LLM 未能给出可自动应用的格式建议', 'warning');
    });
    expect(showToast).not.toHaveBeenCalledWith('LLM 已复核格式，已重新解析 BOM', 'success');
  });

  it('prefers business rejection message over generic configured rejected feedback', async () => {
    const showToast = vi.fn();
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      message: 'OK',
      data: {
        commandCode: 'bom:explore_format',
        phaseReached: 'completed',
        data: {
          success: false,
          applied: false,
          reason: 'llm_unavailable',
          message: 'LLM 服务未配置,暂不能复核格式',
          taskId: 'TASK-1',
        },
      },
    } as any);
    const runtime = makeRuntime({
      getShowToast: () => showToast,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              feedback: {
                rejectedMessage: 'LLM 未能给出可自动应用的格式建议',
              },
            },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('workbench-action-review_format_with_llm'));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('LLM 服务未配置,暂不能复核格式', 'warning');
    });
    expect(showToast).not.toHaveBeenCalledWith('LLM 未能给出可自动应用的格式建议', 'warning');
  });

  it('falls back to global toast events when command feedback has no runtime toast bridge', async () => {
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '0',
      data: {
        commandCode: 'bom:explore_format',
        phaseReached: 'completed',
        data: { success: false, applied: false, reason: 'empty_result' },
      },
    } as any);
    const runtime = makeRuntime() as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              feedback: {
                rejectedMessage: 'LLM 未能给出可自动应用的格式建议',
              },
            },
          },
        },
      ],
    };
    const toastEvents: CustomEvent[] = [];
    const onToast = (event: Event) => toastEvents.push(event as CustomEvent);
    window.addEventListener('aura:toast', onToast);

    try {
      render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

      fireEvent.click(screen.getByTestId('workbench-action-review_format_with_llm'));

      await waitFor(() => {
        expect(toastEvents.map((event) => event.detail)).toContainEqual(
          expect.objectContaining({
            message: 'LLM 未能给出可自动应用的格式建议',
            variant: 'warning',
          }),
        );
      });
    } finally {
      window.removeEventListener('aura:toast', onToast);
    }
  });

  it('shows configured error feedback when a command action fails technically', async () => {
    const showToast = vi.fn();
    vi.mocked(fetchResult).mockResolvedValueOnce({
      code: '500',
      message: 'provider unavailable',
    } as any);
    const runtime = makeRuntime({
      getShowToast: () => showToast,
    }) as any;
    const block: BlockConfig = {
      id: 'actions',
      blockType: 'workbench-action-bar',
      actions: [
        {
          code: 'review_format_with_llm',
          label: 'LLM 复核格式',
          onClick: {
            action: 'command.execute',
            args: {
              command: 'bom:explore_format',
              targetRecordId: 'TASK-1',
              feedback: {
                errorMessage: 'LLM 复核失败，请稍后重试',
              },
            },
          },
        },
      ],
    };

    render(<WorkbenchActionBarBlockRenderer block={block} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('workbench-action-review_format_with_llm'));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('LLM 复核失败，请稍后重试', 'error');
    });
    expect(screen.getByTestId('workbench-action-review_format_with_llm')).toHaveTextContent(
      'LLM 复核格式',
    );
  });
});

describe('StatusBannerBlockRenderer', () => {
  it.each([false, true])(
    'detects a completed first summary after an older parent record (delayed=%s)',
    async (delayed) => {
      let record: Record<string, unknown> | undefined = delayed
        ? undefined
        : { bom_task_status: 'completed' };
      const reload = vi.fn().mockResolvedValue(undefined);
      const runtime = makeRuntime({
        getDataSourceManager: () => ({
          getData: () => record,
          getState: () => ({ data: record, loading: !record, error: null }),
          subscribe: vi.fn(() => () => undefined),
          reload,
        }),
      }) as any;
      runtime.getContext().form.bom_task_status = 'parsing';
      const block: BlockConfig = {
        id: 'task_status',
        blockType: 'status-banner',
        dataSource: 'summary',
        statusField: 'bom_task_status',
        titleMap: { completed: 'Completed' },
        poll: { enabledWhenStatuses: ['parsing'], reloadOnStatusChange: ['statistics', 'exports'] },
      };
      const view = render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
      if (delayed) {
        expect(reload).not.toHaveBeenCalled();
        record = { bom_task_status: 'completed' };
        view.rerender(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
      }
      await waitFor(() => expect(reload).toHaveBeenCalledWith(['statistics', 'exports']));
      view.rerender(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
      expect(reload).toHaveBeenCalledTimes(1);
    },
  );

  it('does not refresh an already completed parent and first summary', () => {
    const record = { bom_task_status: 'completed' };
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => record,
        getState: () => ({ data: record, loading: false }),
        reload,
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    runtime.getContext().form.bom_task_status = 'completed';
    render(
      <StatusBannerBlockRenderer
        block={
          {
            id: 'settled',
            blockType: 'status-banner',
            dataSource: 'summary',
            statusField: 'bom_task_status',
            poll: { enabledWhenStatuses: ['parsing'], reloadOnStatusChange: ['statistics'] },
          } as BlockConfig
        }
        runtime={runtime}
      />,
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('localizes an i18n-backed failure message from the task record', () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().locale = 'zh-CN';
    runtime.getContext().t = (key: string) =>
      key === 'bom.error.auto_continue_permission_denied'
        ? '当前账号缺少完成 BOM 转换所需的数据权限'
        : key;
    runtime.getContext().state.task = {
      status: 'failed',
      error_message: '$i18n:bom.error.auto_continue_permission_denied',
    };
    const block: BlockConfig = {
      id: 'task_status',
      blockType: 'status-banner',
      context: '${state.task}',
      statusField: 'status',
      errorField: 'error_message',
      failedStatuses: ['failed'],
      titleMap: { failed: 'Conversion failed' },
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    const banner = screen.getByTestId('status-banner-task_status');
    expect(banner).toHaveTextContent('当前账号缺少完成 BOM 转换所需的数据权限');
    expect(banner).not.toHaveTextContent('$i18n:');
  });

  it('formats datetime summary values instead of exposing raw transport timestamps', () => {
    const releasedAt = '2026-08-20T05:13:40.519+00:00';
    const runtime = makeRuntime() as any;
    runtime.getContext().locale = 'zh-CN';
    runtime.getContext().state.selectedCustomer = {
      operational_state: 'ready',
      released_at: releasedAt,
    };
    const block: BlockConfig = {
      id: 'customer_pool_status',
      blockType: 'status-banner',
      context: '${state.selectedCustomer}',
      statusField: 'operational_state',
      titleMap: { ready: 'Ready' },
      summaryFields: [{ label: 'Available At', field: 'released_at', valueType: 'datetime' }],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    const banner = screen.getByTestId('status-banner-customer_pool_status');
    expect(banner).toHaveTextContent(new Date(releasedAt).toLocaleString('zh-CN'));
    expect(banner).not.toHaveTextContent(releasedAt);
  });

  it('formats configured currency summary values as readable business amounts', () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().state.selectedAccount = {
      attention_reason: 'pipeline',
      pipeline_amount: 1886000,
    };
    const block: BlockConfig = {
      id: 'account_attention',
      blockType: 'status-banner',
      context: '${state.selectedAccount}',
      statusField: 'attention_reason',
      titleMap: { pipeline: 'Open pipeline' },
      summaryFields: [
        {
          label: 'Pipeline',
          field: 'pipeline_amount',
          valueType: 'currency',
          currencyCode: 'CNY',
          precision: 0,
        },
      ],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('status-banner-account_attention')).toHaveTextContent('CN¥1,886,000');
  });

  it('renders directly from a runtime-state context without a duplicate detail query', () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().state.selectedQdp = {
      crm_qdp_code: 'QDP-001',
      crm_qdp_status: 'superseded',
    };
    const block: BlockConfig = {
      id: 'qdp_status',
      blockType: 'status-banner',
      context: '${state.selectedQdp}',
      statusField: 'crm_qdp_status',
      titleMap: { superseded: 'Historical revision' },
      summaryFields: [{ label: 'QDP Code', field: 'crm_qdp_code' }],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('status-banner-qdp_status')).toHaveTextContent('Historical revision');
    expect(screen.getByTestId('status-banner-qdp_status')).toHaveTextContent('QDP-001');
  });

  it('renders a running task banner and polls configured data sources', () => {
    vi.useFakeTimers();
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => ({
          bom_task_status: 'parsing',
          bom_task_raw_filename: 'raw.xlsx',
          bom_task_total_rows: 88,
        }),
        getState: () => ({
          data: {
            bom_task_status: 'parsing',
            bom_task_raw_filename: 'raw.xlsx',
            bom_task_total_rows: 88,
          },
          loading: false,
          error: null,
        }),
        has: () => true,
        register: vi.fn(),
        reload,
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'task_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'bom_task_status',
      hideStatuses: ['completed'],
      failedStatuses: ['failed'],
      titleMap: {
        parsing: 'Parsing BOM',
      },
      descriptionMap: {
        parsing: 'Parsing ${record.bom_task_raw_filename}; the page will refresh automatically.',
      },
      summaryFields: [{ key: 'total', label: 'Total Rows', field: 'bom_task_total_rows' }],
      poll: {
        enabledWhenStatuses: ['parsing'],
        intervalMs: 3000,
        reload: ['summary', 'lines'],
      },
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('status-banner-task_status')).toHaveTextContent('Parsing BOM');
    expect(screen.getByTestId('status-banner-task_status')).toHaveTextContent('raw.xlsx');
    expect(screen.getByTestId('status-banner-task_status')).toHaveTextContent('Total Rows');
    expect(screen.getByTestId('status-banner-task_status')).toHaveTextContent('88');

    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(reload).toHaveBeenCalledWith(['summary', 'lines']);
    vi.useRealTimers();
  });

  it('waits for a status poll reload to finish before scheduling the next one', async () => {
    vi.useFakeTimers();
    let pending = true;
    let resolveReload: (() => void) | undefined;
    const reload = vi.fn(() => {
      if (!pending) return Promise.resolve();
      return new Promise<void>((resolve) => {
        resolveReload = () => {
          pending = false;
          resolve();
        };
      });
    });
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => ({ bom_task_status: 'parsing' }),
        getState: () => ({
          data: { bom_task_status: 'parsing' },
          loading: false,
          error: null,
        }),
        has: () => true,
        register: vi.fn(),
        reload,
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'task_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'bom_task_status',
      titleMap: { parsing: 'Parsing BOM' },
      poll: {
        enabledWhenStatuses: ['parsing'],
        intervalMs: 3000,
        reload: ['summary', 'lines'],
      },
    };

    try {
      render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(reload).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(9000);
      });
      expect(reload).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveReload?.();
        await Promise.resolve();
      });
      act(() => {
        vi.advanceTimersByTime(3000);
      });

      expect(reload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['exhaust', 'switch', 'leave', 'recover', 'denied', 'endpoint', 'manual'])(
    'bounds status polling after transport loss: %s',
    async (scenario) => {
      vi.useFakeTimers();
      try {
        let error: Error | null = null;
        let label = 'board-1';
        let endpoint = '/status/1';
        let loading = false;
        const reload = vi.fn(async () => {});
        const manager = {
          reload,
          getState: () => ({ loading, error }),
          getData: () => (error ? null : { status: 'pending' }),
          getConfig: () => ({ endpoint, params: { label } }),
          subscribe: () => () => {},
        };
        const runtime = makeRuntime({ getDataSourceManager: () => manager });
        runtime.getContext().locale = 'zh-CN';
        const block = {
          id: 'trace',
          blockType: 'status-banner',
          dataSource: 'summary',
          poll: { enabledWhenStatuses: ['pending'], reload: ['summary'], intervalMs: 1000 },
        } as BlockConfig;
        const element = () => <StatusBannerBlockRenderer block={block} runtime={runtime} />;
        const view = render(element());
        const tick = async (ms: number) =>
          act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
          });
        await tick(1000);
        expect(reload).toHaveBeenCalledTimes(1);
        error = new Error(scenario === 'denied' ? 'Forbidden' : 'Network error: Failed to fetch');
        view.rerender(element());
        if (scenario === 'denied') {
          await tick(15000);
          expect(reload).toHaveBeenCalledTimes(1);
          return;
        }
        expect(view.getByRole('alert').textContent).toContain('正在自动重试');
        if (scenario === 'leave') view.unmount();
        if (scenario === 'switch') {
          label = 'board-2';
          view.rerender(element());
        }
        // Change the live target before React can clean up the scheduled retry.
        if (scenario === 'endpoint') endpoint = '/status/2';
        if (scenario === 'manual') loading = true;
        if (['leave', 'switch', 'endpoint', 'manual'].includes(scenario)) {
          await tick(15000);
          expect(reload).toHaveBeenCalledTimes(1);
          return;
        }
        for (const delay of [1000, 2000, 4000]) {
          await tick(delay);
          error = scenario === 'recover' ? null : new Error('Failed to fetch');
          view.rerender(element());
          if (!error) {
            expect(view.queryByRole('alert')).toBeNull();
            await tick(1000);
            expect(reload).toHaveBeenCalledTimes(3);
            return;
          }
        }
        await tick(30000);
        expect(reload).toHaveBeenCalledTimes(4);
        expect(view.getByRole('alert').textContent).toContain('重新查询');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('polls only the lightweight source and reloads heavy sources on revision or phase changes', async () => {
    let record = {
      bom_task_status: 'parsing',
      bom_task_result_revision: 3,
      bom_task_current_phase: 'parsing',
    };
    const reload = vi.fn().mockResolvedValue(undefined);
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => record,
        getState: () => ({ data: record, loading: false, error: null }),
        has: () => true,
        register: vi.fn(),
        reload,
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'task_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'bom_task_current_phase',
      titleMap: { parsing: 'Parsing', matching: 'Matching' },
      poll: {
        enabledWhenStatuses: ['parsing', 'matching'],
        intervalMs: 1500,
        reload: ['summary'],
        revisionField: 'bom_task_result_revision',
        reloadOnRevisionChange: ['lines', 'candidates', 'evidence'],
        reloadOnStatusChange: ['statistics', 'exports'],
      },
    };

    const view = render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
    expect(reload).not.toHaveBeenCalled();

    record = { ...record, bom_task_result_revision: 4 };
    view.rerender(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
    await waitFor(() => {
      expect(reload).toHaveBeenCalledWith(['lines', 'candidates', 'evidence']);
    });
    expect(reload).not.toHaveBeenCalledWith(['statistics', 'exports']);

    reload.mockClear();
    record = { ...record, bom_task_current_phase: 'matching' };
    view.rerender(<StatusBannerBlockRenderer block={block} runtime={runtime} />);
    await waitFor(() => {
      expect(reload).toHaveBeenCalledWith(['statistics', 'exports']);
    });
    expect(reload).not.toHaveBeenCalledWith(['lines', 'candidates', 'evidence']);
  });

  it('keeps long summary values inside their grid cells', () => {
    const longCustomerName = 'Golden SmartHub_MAIN_REV1.3_Design_MFG';
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => ({
          quote_status: 'draft',
          quote_customer: longCustomerName,
        }),
        getState: () => ({
          data: {
            quote_status: 'draft',
            quote_customer: longCustomerName,
          },
          loading: false,
          error: null,
        }),
        has: () => true,
        register: vi.fn(),
        reload: vi.fn(),
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'quote_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'quote_status',
      titleMap: {
        draft: 'Draft',
      },
      summaryFields: [{ key: 'customer', label: 'Customer', field: 'quote_customer' }],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    const value = screen.getByText(longCustomerName);
    expect(value).toHaveClass('break-words');
    expect(value).toHaveAttribute('title', longCustomerName);
    expect(value.closest('div')).toHaveClass('min-w-0');
  });

  it('renders linked summary values and skips system pid fields', () => {
    const quoteRecord = {
      qo_quote_status: 'draft',
      qo_quote_customer: 'Golden SmartHub_MAIN_REV1.3_Design_MFG',
      qo_quote_crm_account_id: '01KV1FYEZC514WPMAFHYNMGRQM',
      qo_quote_customer_request_id: '01KV1FYF0SN7N2H5FVMJNJKGEN',
      pcba_rfq_url: '/p/crm_customer_request_pcba_rfq/view/01KV1FYF1ZMFFAQX08Y7REXAQ0',
      pid: '01KV1FYF344J67GYF96ZJQEZDS',
    };
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => quoteRecord,
        getState: () => ({ data: quoteRecord, loading: false, error: null }),
        has: () => true,
        register: vi.fn(),
        reload: vi.fn(),
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'quote_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'qo_quote_status',
      titleMap: {
        draft: 'Draft',
      },
      summaryFields: [
        {
          key: 'customer',
          label: 'Customer',
          field: 'qo_quote_customer',
          linkTo: '/p/crm_account_common/view/${record.qo_quote_crm_account_id}',
        },
        {
          key: 'customerRequest',
          label: 'Customer Request',
          field: 'qo_quote_customer_request_id',
          linkField: ['missing_url', 'pcba_rfq_url'],
        },
        { key: 'pid', label: 'PID', field: 'pid' },
      ],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    const customerLink = screen.getByRole('link', {
      name: 'Golden SmartHub_MAIN_REV1.3_Design_MFG',
    });
    expect(customerLink).toHaveAttribute(
      'href',
      '/p/crm_account_common/view/01KV1FYEZC514WPMAFHYNMGRQM',
    );
    expect(customerLink).toHaveClass('text-accent', 'underline');
    expect(screen.getByRole('link', { name: '01KV1FYF0SN7N2H5FVMJNJKGEN' })).toHaveAttribute(
      'href',
      '/p/crm_customer_request_pcba_rfq/view/01KV1FYF1ZMFFAQX08Y7REXAQ0',
    );
    expect(screen.queryByText('01KV1FYF344J67GYF96ZJQEZDS')).not.toBeInTheDocument();
  });

  it('hides when the current status is configured as hidden', () => {
    const runtime = makeRuntime({
      getDataSourceManager: () => ({
        getData: () => ({ bom_task_status: 'completed' }),
        getState: () => ({ data: { bom_task_status: 'completed' }, loading: false, error: null }),
        has: () => true,
        register: vi.fn(),
        reload: vi.fn(),
        subscribe: vi.fn(() => () => undefined),
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'task_status',
      blockType: 'status-banner',
      dataSource: 'summary',
      statusField: 'bom_task_status',
      hideStatuses: ['completed'],
    };

    render(<StatusBannerBlockRenderer block={block} runtime={runtime} />);

    expect(screen.queryByTestId('status-banner-task_status')).not.toBeInTheDocument();
  });
});

describe('StageRailBlockRenderer', () => {
  it('shows completed, current, upcoming, and lost outcome states from the detail record', () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().record = { crm_opp_stage: 'proposal' };
    const block = {
      id: 'sales_stage',
      blockType: 'stage-rail',
      context: '${record}',
      stageField: 'crm_opp_stage',
      title: { 'zh-CN': '销售阶段', en: 'Sales stage' },
      stages: [
        { value: 'discovery', label: 'Discovery' },
        { value: 'qualification', label: 'Qualification' },
        { value: 'proposal', label: 'Proposal' },
        { value: 'negotiation', label: 'Negotiation' },
        { value: 'closed_won', label: 'Won' },
      ],
      terminalStages: [{ value: 'closed_lost', label: 'Lost', tone: 'red' }],
    } as unknown as BlockConfig;

    const { rerender } = render(<StageRailBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('stage-rail-sales_stage')).toHaveTextContent('Sales stage');
    expect(screen.getByTestId('stage-rail-step-discovery')).toHaveAttribute(
      'data-stage-state',
      'complete',
    );
    expect(screen.getByTestId('stage-rail-step-proposal')).toHaveAttribute(
      'data-stage-state',
      'current',
    );
    expect(screen.getByTestId('stage-rail-step-negotiation')).toHaveAttribute(
      'data-stage-state',
      'upcoming',
    );

    runtime.getContext().record = { crm_opp_stage: 'closed_lost' };
    rerender(<StageRailBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('stage-rail-terminal-closed_lost')).toHaveAttribute(
      'data-stage-state',
      'current',
    );
  });

  it('uses the detail page record binding before a stale runtime context', () => {
    const runtime = makeRuntime() as any;
    runtime.getContext().record = {};
    const block = {
      id: 'detail_stage',
      blockType: 'stage-rail',
      context: '${record}',
      record: { crm_opp_stage: 'proposal' },
      stageField: 'crm_opp_stage',
      stages: [
        { value: 'discovery', label: 'Discovery' },
        { value: 'proposal', label: 'Proposal' },
      ],
      terminalStages: [{ value: 'closed_lost', label: 'Lost' }],
    } as unknown as BlockConfig;

    render(<StageRailBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('stage-rail-step-discovery')).toHaveAttribute(
      'data-stage-state',
      'complete',
    );
    expect(screen.getByTestId('stage-rail-step-proposal')).toHaveAttribute(
      'data-stage-state',
      'current',
    );
    expect(screen.queryByTestId('stage-rail-terminal-closed_lost')).not.toBeInTheDocument();
  });
});

describe('CandidateListBlockRenderer', () => {
  it('renders a stable empty state when no candidates are available', () => {
    const runtime = makeRuntime({
      data: {
        candidates: [],
      },
    });
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      item: {
        titleField: 'materialCode',
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('candidate-list-empty')).toBeInTheDocument();
  });

  it('writes selected candidate into runtime state', () => {
    const runtime = makeRuntime({
      data: {
        rawItems: [
          {
            pid: 'RAW-1',
            bom_raw_row_no: 11,
            bom_raw_extra_columns_json:
              '{"__parse_evidence":{"profileCode":"ACME_WB_FLEX_MAIN_V1","composition":{"match":"Description + Value + Footprint"},"llm":{"confidence":0.88}}}',
          },
        ],
        candidates: [
          {
            pid: 'C-1',
            materialCode: 'D410000098100',
            materialName: 'Resistor',
            spec: '62R 1% 0603',
            score: 98,
          },
        ],
      },
    }) as any;
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      selection: { mode: 'single', bind: 'selectedCandidate' },
      item: {
        titleField: 'materialCode',
        subtitleField: 'materialName',
        descriptionField: 'spec',
        scoreField: 'score',
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);
    fireEvent.click(screen.getByTestId('candidate-list-item-C-1'));

    expect(runtime.__updateState).toHaveBeenCalledWith(
      'scope-1',
      'selectedCandidate',
      expect.objectContaining({ pid: 'C-1', materialCode: 'D410000098100' }),
    );
  });

  it('selects the first candidate when defaultFirst is configured', async () => {
    const runtime = makeRuntime({
      data: {
        candidates: [
          { pid: 'C-1', materialCode: 'D410000098100' },
          { pid: 'C-2', materialCode: 'D410000098200' },
        ],
      },
    }) as any;
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      selection: { mode: 'single', bind: 'selectedCandidate', defaultFirst: true },
      item: {
        rowKey: 'pid',
        titleField: 'materialCode',
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    await waitFor(() => {
      expect(runtime.__updateState).toHaveBeenCalledWith(
        'scope-1',
        'selectedCandidate',
        expect.objectContaining({ pid: 'C-1' }),
      );
    });
    expect(screen.getByTestId('candidate-list-item-C-1')).toHaveAttribute('aria-pressed', 'true');
  });

  it('moves the default selection when the state record is filtered out', async () => {
    const data = {
      candidates: [
        { pid: 'C-1', materialCode: 'D410000098100' },
        { pid: 'C-2', materialCode: 'D410000098200' },
      ],
    };
    const runtime = makeRuntime({ data }) as any;
    runtime.getContext().state.selectedCandidate = data.candidates[1];
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      selection: { mode: 'single', bind: 'selectedCandidate', defaultFirst: true },
      item: {
        rowKey: 'pid',
        titleField: 'materialCode',
      },
    };

    const { rerender } = render(<CandidateListBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('candidate-list-item-C-2')).toHaveAttribute('aria-pressed', 'true');

    data.candidates = [data.candidates[0]];
    rerender(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    await waitFor(() => {
      expect(runtime.__updateState).toHaveBeenCalledWith(
        'scope-1',
        'selectedCandidate',
        expect.objectContaining({ pid: 'C-1' }),
      );
    });
    expect(screen.getByTestId('candidate-list-item-C-1')).toHaveAttribute('aria-pressed', 'true');
  });

  it('clears the bound selection when all candidates are filtered out', async () => {
    const data = {
      candidates: [{ pid: 'C-1', materialCode: 'D410000098100' }],
    };
    const runtime = makeRuntime({ data }) as any;
    runtime.getContext().state.selectedCandidate = data.candidates[0];
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      selection: { mode: 'single', bind: 'selectedCandidate', defaultFirst: true },
      item: {
        rowKey: 'pid',
        titleField: 'materialCode',
      },
    };

    const { rerender } = render(<CandidateListBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('candidate-list-item-C-1')).toHaveAttribute('aria-pressed', 'true');

    data.candidates = [];
    rerender(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    await waitFor(() => {
      expect(runtime.__updateState).toHaveBeenCalledWith('scope-1', 'selectedCandidate', null);
    });
    expect(screen.getByTestId('candidate-list-empty')).toBeInTheDocument();
  });

  it('renders queue-style record metadata from generic item configuration', () => {
    const runtime = makeRuntime({
      data: {
        candidates: [
          {
            pid: 'URL-1',
            cr_cu_canonical_url: 'https://supplier-demo.auraboot.cn/private/quote/316l-pump',
            cr_cu_domain: 'supplier-demo.auraboot.cn',
            cr_cu_status: 'SKIPPED_ROBOTS',
            cr_cu_last_error: 'Robots 规则禁止访问报价私有目录',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {},
      }),
    }) as any;
    const block: BlockConfig = {
      id: 'url_queue',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      item: {
        rowKey: 'pid',
        titleField: 'cr_cu_canonical_url',
        titleRules: [
          {
            when: "row.cr_cu_status == 'SKIPPED_ROBOTS'",
            text: { 'zh-CN': '私有报价目录 / 316L 泵', en: 'Private quote catalog / 316L pump' },
          },
        ],
        domainField: 'cr_cu_domain',
        pathFromUrlField: 'cr_cu_canonical_url',
        reasonField: 'cr_cu_last_error',
        statusField: 'cr_cu_status',
        statusValueMap: {
          SKIPPED_ROBOTS: { 'zh-CN': 'Robots 拒绝', en: 'Skipped by Robots' },
        },
        statusToneMap: {
          SKIPPED_ROBOTS: 'amber',
        },
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    const item = screen.getByTestId('candidate-list-item-URL-1');
    expect(item).toHaveTextContent('私有报价目录 / 316L 泵');
    expect(item).toHaveTextContent('supplier-demo.auraboot.cn');
    expect(item).toHaveTextContent('/private/quote/316l-pump');
    expect(item).toHaveTextContent('Robots 拒绝');
    expect(item).toHaveTextContent('Robots 规则禁止访问报价私有目录');
  });

  it('runs configured candidate actions after a candidate is selected', async () => {
    const runtime = makeRuntime({
      data: {
        candidates: [
          {
            pid: 'C-1',
            materialCode: 'D410000098100',
            materialName: 'Resistor',
          },
        ],
      },
    }) as any;
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      selection: { mode: 'single', bind: 'selectedCandidate' },
      item: {
        titleField: 'materialCode',
        subtitleField: 'materialName',
      },
      actions: [
        {
          code: 'confirm',
          label: 'Confirm',
          onClick: {
            action: 'dataSource.reload',
            args: { ids: ['summary', 'lines'] },
          },
        },
      ],
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);
    const actionButton = screen.getByTestId('candidate-list-action-confirm');
    expect(actionButton).toBeDisabled();

    fireEvent.click(screen.getByTestId('candidate-list-item-C-1'));
    expect(actionButton).not.toBeDisabled();
    fireEvent.click(actionButton);

    expect(runtime.__reload).toHaveBeenCalledWith(['summary', 'lines']);
  });

  it('renders configured candidate detail fields from a JSON snapshot', () => {
    const runtime = makeRuntime({
      data: {
        candidates: [
          {
            pid: 'C-1',
            materialCode: 'D410000098100',
            snapshot: '{"materialName":"Resistor","spec":"62R 1% 0603","brand":"YAGEO"}',
          },
        ],
      },
    }) as any;
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      item: {
        titleField: 'materialCode',
        descriptionField: 'snapshot',
        detailFields: [
          { key: 'name', label: 'Material Name', sourceField: 'snapshot', field: 'materialName' },
          { key: 'spec', label: 'Spec', sourceField: 'snapshot', field: 'spec', span: 2 },
          { key: 'brand', label: 'Brand', sourceField: 'snapshot', field: 'brand' },
        ],
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    const candidate = screen.getByTestId('candidate-list-item-C-1');
    expect(candidate).toHaveTextContent('Material Name');
    expect(candidate).toHaveTextContent('Resistor');
    expect(candidate).toHaveTextContent('62R 1% 0603');
    expect(candidate).toHaveTextContent('YAGEO');
    expect(candidate).not.toHaveTextContent('{"materialName"');
  });

  it('constrains long candidate lists when maxHeight is configured', () => {
    const runtime = makeRuntime({
      data: {
        candidates: [{ pid: 'C-1', materialCode: 'D410000098100' }],
      },
    }) as any;
    const block: BlockConfig = {
      id: 'candidate_list',
      blockType: 'candidate-list',
      dataSource: 'candidates',
      maxHeight: 480,
      item: {
        titleField: 'materialCode',
      },
    };

    render(<CandidateListBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('candidate-list')).toHaveClass('min-h-0');
    expect(screen.getByTestId('candidate-list')).toHaveStyle({ maxHeight: '480px' });
  });
});

describe('ReviewDrawerBlockRenderer', () => {
  const reviewDrawerStorageKey =
    'auraboot:review-drawer-layout:test_model:test_schema:review_drawer';
  const selectedLine: Record<string, unknown> = {
    pid: 'std-1',
    bom_std_row_no: 5,
    bom_std_raw_row_no: 11,
    bom_std_refdes: 'LED1',
    bom_std_status_label: '待确认',
    bom_std_material_code: '',
    bom_std_material_name: '贴片 LED',
    bom_std_spec: '绿色 0603 高亮 20mA + BL-HG034A-TRB',
    bom_std_qty: 1,
    bom_std_reason_code: 'match_multi_candidate',
    bom_std_parse_confidence: 92,
    bom_std_source_hash: 'a9f3',
    bom_std_profile_score: 96,
    bom_std_llm_mode: 'field_parse',
    bom_std_llm_translation_policy: 'none',
    bom_std_parse_json: '{"profileCode":"ACME_WB_FLEX_MAIN_V1","llm":{"mode":"field_parse"}}',
  };

  function makeReviewDrawerRuntime(
    line: Record<string, unknown> = selectedLine,
    candidatePatch: Record<string, unknown> = {},
  ) {
    return makeRuntime({
      data: {
        rawItems: [
          {
            pid: 'raw-1',
            bom_raw_row_no: 11,
            bom_raw_extra_columns_json: JSON.stringify({
              __parse_evidence: {
                profileCode: 'ACME_WB_FLEX_MAIN_V1',
                composition: {
                  matchRule: 'Description + Value + Footprint',
                },
                llm: {
                  confidence: 0.88,
                },
              },
            }),
          },
        ],
        candidates: [
          {
            pid: 'ME-1',
            bom_me_material_code: 'D410000006100',
            bom_me_score: 92,
            bom_me_candidate_snapshot_json:
              '{"materialCode":"D410000006100","materialName":"贴片电阻","specModel":"贴片电阻 240Ω ±1% 0201","brand":"","mpn":"","packageCode":"0201","attributes":{"resistance":"240Ω","tolerance_pct":0.01}}',
            bom_me_evidence_json: '{"matchSource":"mpn_exact"}',
            ...candidatePatch,
          },
        ],
        exports: [
          {
            pid: 'export-1',
            bom_er_revision_no: 3,
            bom_er_filename: 'standard-bom.xlsx',
            bom_er_status: 'dirty',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: { selectedBomLine: line },
      }),
    }) as any;
  }

  const reviewDrawerBlock: BlockConfig = {
    id: 'review_drawer',
    blockType: 'review-drawer',
    context: '${state.selectedBomLine}',
    titleTemplate:
      'Row ${record.bom_std_row_no} · ${record.bom_std_refdes} · ${record.bom_std_status_label}',
    summaryBadges: [
      {
        key: 'profile',
        label: 'Profile',
        valueField: 'bom_std_profile_score',
        unit: '%',
        tone: 'blue',
      },
      {
        key: 'parse',
        label: '解析',
        valueField: 'bom_std_parse_confidence',
        unit: '%',
        tone: 'green',
      },
      { key: 'llm', label: 'LLM', valueField: 'bom_std_llm_mode', tone: 'purple' },
    ],
    compare: {
      rawTitle: '原始 BOM',
      canonicalTitle: 'Canonical Line',
      rawFields: [
        { key: 'refdes', label: 'Designator', field: 'bom_std_refdes' },
        { key: 'qty', label: 'Qty', field: 'bom_std_qty' },
        { key: 'sourceHash', label: 'source_hash', field: 'bom_std_source_hash' },
      ],
      canonicalFields: [
        { key: 'name', label: '物料名称', field: 'bom_std_material_name' },
        { key: 'spec', label: 'match_spec', field: 'bom_std_spec' },
        {
          key: 'code',
          label: '标准编码',
          field: 'bom_std_material_code',
          emptyText: '待确认候选后写入',
        },
      ],
    },
    source: {
      record: {
        dataSource: 'rawItems',
        matchField: 'bom_raw_row_no',
        recordField: 'bom_std_raw_row_no',
      },
      summary: {
        items: [
          {
            key: 'profile',
            label: 'Profile',
            sourceField: 'bom_raw_extra_columns_json',
            field: '__parse_evidence.profileCode',
          },
          {
            key: 'composition',
            label: '字段融合',
            sourceField: 'bom_raw_extra_columns_json',
            field: '__parse_evidence.composition.matchRule',
          },
          {
            key: 'llm',
            label: 'LLM',
            sourceField: 'bom_raw_extra_columns_json',
            field: '__parse_evidence.llm.confidence',
            emptyText: '未调用',
          },
        ],
      },
      cards: [
        {
          key: 'profile',
          title: 'Profile Detector',
          sourceField: 'bom_raw_extra_columns_json',
          field: '__parse_evidence.profileCode',
        },
        {
          key: 'composition',
          title: '字段融合规则',
          sourceField: 'bom_raw_extra_columns_json',
          field: '__parse_evidence.composition.matchRule',
        },
        {
          key: 'llm',
          title: 'LLM 辅助',
          sourceField: 'bom_raw_extra_columns_json',
          field: '__parse_evidence.llm.confidence',
        },
      ],
      policies: [
        { key: 'allowed', title: '允许行为', items: ['extract_fields', 'compose_match_spec'] },
        {
          key: 'forbidden',
          title: '禁止行为',
          items: ['generate_material_code', 'auto_select_candidate'],
        },
      ],
      jsonField: 'bom_raw_extra_columns_json',
    },
    candidates: {
      dataSource: 'candidates',
      selection: { bind: 'selectedCandidate' },
      item: {
        titleField: 'bom_me_material_code',
        scoreField: 'bom_me_score',
        statusColorField: 'bom_me_status_color',
        detailFields: [
          {
            key: 'name',
            label: '物料名称',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'materialName',
          },
          {
            key: 'spec',
            label: '规格',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'specModel',
          },
          {
            key: 'package',
            label: '封装',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'packageCode',
          },
          {
            key: 'resistance',
            label: '阻值',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'attributes.resistance',
          },
          {
            key: 'tolerance',
            label: '误差',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'attributes.tolerance_pct',
            format: 'percent',
          },
          {
            key: 'brand',
            label: '品牌',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'brand',
            hideWhenEmpty: true,
          },
          {
            key: 'mpn',
            label: 'MPN',
            sourceField: 'bom_me_candidate_snapshot_json',
            field: 'mpn',
            hideWhenEmpty: true,
          },
        ],
      },
      selectedFields: [
        {
          key: 'matchSource',
          label: '匹配来源',
          sourceField: 'bom_me_evidence_json',
          field: 'matchSource',
        },
      ],
      actions: [
        {
          code: 'confirm_candidate',
          label: '确认候选',
          disabledWhen:
            "record.bom_std_material_code !== undefined && record.bom_std_material_code !== null && record.bom_std_material_code !== ''",
          onClick: { action: 'dataSource.reload', args: { ids: ['taskSummary', 'standardLines'] } },
        },
        {
          code: 'undo_decision',
          label: '撤销决策',
          variant: 'secondary',
          requiresSelection: false,
          disabledWhen:
            "record.bom_std_reason_code !== 'manual_confirm' && record.bom_std_reason_code !== 'manual_override'",
          onClick: { action: 'dataSource.reload', args: { ids: ['taskSummary', 'standardLines'] } },
        },
      ],
    },
    exportImpact: {
      dataSource: 'exports',
      fields: [{ key: 'dirty', label: '导出状态', value: '确认/撤销后需重新生成' }],
      actions: [
        {
          code: 'download_new_bom',
          label: '重新生成并下载',
          variant: 'primary',
          onClick: { action: 'dataSource.reload', args: { ids: ['exports'] } },
        },
      ],
    },
  };

  beforeEach(() => {
    window.localStorage.clear();
  });

  it('hides absent drawer summary values when requested and preserves zero', () => {
    const config = JSON.parse(JSON.stringify(reviewDrawerBlock));
    config.source.summary.items = [
      { key: 'missing', field: 'missing', label: 'Missing note', hideWhenEmpty: true },
      { key: 'duration', value: 0, label: 'Minutes', hideWhenEmpty: true, wrap: true },
      { key: 'existing', field: 'missing', label: 'Legacy placeholder' },
    ];
    render(<ReviewDrawerBlockRenderer block={config} runtime={makeReviewDrawerRuntime()} />);
    const summary = screen.getByTestId('review-drawer-parse-summary');
    expect(summary).not.toHaveTextContent('Missing note');
    expect(summary).toHaveTextContent('Minutes0');
    expect(summary).toHaveTextContent('Legacy placeholder');
  });

  it('renders row context evidence without a selected candidate or repeated status', () => {
    const runtime = makeRuntime({
      data: { matchEvidence: [] },
      getContext: () => ({
        locale: 'zh-CN',
        t: (key: string) => key,
        form: {},
        global: {},
        state: {
          selectedBomLine: { ...selectedLine, note: '描述16V；型号25V；双方未找到可用候选' },
        },
      }),
    });
    render(
      <ReviewDrawerBlockRenderer
        block={
          {
            ...reviewDrawerBlock,
            candidates: {
              dataSource: 'matchEvidence',
              showDecisionStatus: false,
              contextFields: [{ key: 'notice', label: '来源与确认', field: 'note' }],
            },
          } as BlockConfig
        }
        runtime={runtime}
      />,
    );
    expect(screen.getByTestId('review-drawer-context-evidence')).toHaveTextContent(
      '描述16V；型号25V',
    );
    expect(screen.queryByTestId('review-drawer-decision-status')).not.toBeInTheDocument();
  });

  it('renders the selected row in a unified floating review drawer', () => {
    const runtime = makeReviewDrawerRuntime(selectedLine, {
      bom_me_evidence_json:
        '{"matchSource":"mpn_brand_exact","comparisons":[{"key":"brand","reason":"source and candidate brand differ"}]}',
    });

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    const drawer = screen.getByTestId('review-drawer');
    expect(drawer).toHaveTextContent('Row 5 · LED1 · 待确认');
    expect(drawer).toHaveClass('fixed');
    expect(drawer).toHaveStyle({ left: '24px', top: '24px', width: '1100px' });
    expect(screen.getByTestId('review-drawer-badge-profile')).toHaveTextContent('Profile');
    expect(screen.getByTestId('review-drawer-badge-profile')).toHaveTextContent('96%');
    expect(screen.queryByRole('tab', { name: '原始 vs 转换' })).not.toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-tab-compare')).toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-tab-source')).toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-tab-candidates')).toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-parse-summary')).toHaveTextContent(
      'ACME_WB_FLEX_MAIN_V1',
    );
    expect(screen.getByTestId('review-drawer-parse-summary')).toHaveTextContent(
      'Description + Value + Footprint',
    );
    expect(screen.getByText('Designator')).toBeInTheDocument();
    expect(screen.getByText('LED1')).toBeInTheDocument();
    expect(screen.getByText('待确认候选后写入')).toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-tab-source')).not.toHaveAttribute('open');
    expect(screen.getByText('Profile Detector')).not.toBeVisible();
    expect(screen.getByText('generate_material_code')).not.toBeVisible();
    expect(screen.getByTestId('review-drawer-source-json')).not.toBeVisible();
    expect(screen.getByTestId('review-drawer-export-action-download_new_bom')).toHaveTextContent(
      '重新生成并下载',
    );
    expect(screen.queryByText('Rev 04')).not.toBeInTheDocument();

    // The drawer minimizes to a floating "展开行级复核" pill no longer exists: close fully
    // dismisses the drawer. The minimize affordance and its restore pill are removed.
    expect(screen.queryByRole('button', { name: '收起复核浮层' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-drawer-minimized')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关闭复核浮层' })).toBeInTheDocument();
  });

  it('can dismiss the drawer without clearing the selected context row', () => {
    const runtime = makeReviewDrawerRuntime();

    render(
      <ReviewDrawerBlockRenderer
        block={{ ...reviewDrawerBlock, closeClearsContext: false } as BlockConfig}
        runtime={runtime}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '关闭复核浮层' }));

    expect(runtime.__updateState).not.toHaveBeenCalledWith('scope-1', 'selectedBomLine', {});
    expect(screen.queryByTestId('review-drawer')).not.toBeInTheDocument();
    expect(screen.getByTestId('review-drawer-minimized')).toHaveTextContent('展开行级复核');

    fireEvent.click(screen.getByTestId('review-drawer-minimized'));

    expect(screen.getByTestId('review-drawer')).toHaveTextContent('Row 5 · LED1 · 待确认');
  });

  it('restores the last review drawer position and size from local storage', () => {
    window.localStorage.setItem(
      reviewDrawerStorageKey,
      JSON.stringify({ left: 88, top: 66, width: 900, height: 560 }),
    );
    const runtime = makeReviewDrawerRuntime();

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    expect(screen.getByTestId('review-drawer')).toHaveStyle({
      left: '88px',
      top: '66px',
      width: '900px',
      height: '560px',
    });
  });

  it('persists the review drawer position after dragging', () => {
    const runtime = makeReviewDrawerRuntime();

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    fireEvent.mouseDown(screen.getByText('Row 5 · LED1 · 待确认'), {
      clientX: 100,
      clientY: 100,
    });
    fireEvent.mouseMove(window, { clientX: 150, clientY: 130 });
    fireEvent.mouseUp(window);

    const stored = JSON.parse(window.localStorage.getItem(reviewDrawerStorageKey) || '{}');
    expect(stored).toMatchObject({
      left: 74,
      top: 54,
    });
  });

  it('renders configured decision fields instead of BOM defaults', () => {
    const runtime = makeReviewDrawerRuntime({
      ...selectedLine,
      referenced_rule: '规则A · Excel行 12',
      rule_formula: '数量×点数×单价；最低收费已纳入',
      review_note: '完全匹配，自动核算',
    });

    render(
      <ReviewDrawerBlockRenderer
        block={{
          ...reviewDrawerBlock,
          compare: {
            rawTitle: '加工费输入',
            canonicalTitle: '加工费规则',
            rawFields: [{ key: 'line', label: '报价行', field: 'bom_std_refdes' }],
            canonicalFields: [{ key: 'rule', label: '引用规则', field: 'referenced_rule' }],
          },
          candidates: {
            title: '加工费核算',
            decisionTitle: '核算结论',
            decisionFields: [
              { key: 'rule', label: '引用规则', field: 'referenced_rule' },
              { key: 'formula', label: '公式', field: 'rule_formula' },
              { key: 'note', label: '提醒', field: 'review_note' },
            ],
            empty: { title: '规则以 Excel 为准' },
          },
        }}
        runtime={runtime}
      />,
    );

    expect(screen.getByText('核算结论')).toBeInTheDocument();
    expect(screen.getAllByText('引用规则').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('规则A · Excel行 12').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('数量×点数×单价；最低收费已纳入')).toBeInTheDocument();
    expect(screen.queryByText('标准编码')).not.toBeInTheDocument();
  });

  it('omits empty compare/source/export panels when only candidate review is configured', () => {
    const runtime = makeRuntime({
      data: {
        priceEvidence: [
          {
            pid: 'EV-1',
            qo_pe_part_no: 'D210000007900',
            qo_pe_source: 'deepseek_llm',
            qo_pe_unit_price: '8.50',
            qo_pe_currency: 'CNY',
            qo_pe_confidence: '0.35',
            qo_pe_status: 'suggested',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        global: {},
        state: {
          selectedPriceLine: {
            pid: 'QL-1',
            qo_ql_mpn: 'D210000007900',
            qo_ql_risk: 'shortage',
          },
        },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          id: 'price_review_drawer',
          blockType: 'review-drawer',
          context: '${state.selectedPriceLine}',
          titleTemplate: '${record.qo_ql_mpn}',
          candidates: {
            dataSource: 'priceEvidence',
            title: '查价候选(多源对比)',
            item: {
              titleField: 'qo_pe_part_no',
              scoreField: 'qo_pe_confidence',
              detailFields: [
                {
                  key: 'source',
                  label: '来源',
                  field: 'qo_pe_source',
                  valueMap: {
                    deepseek_llm: 'DeepSeek建议',
                  },
                },
                { key: 'price', label: '单价', field: 'qo_pe_unit_price' },
                {
                  key: 'status',
                  label: '状态',
                  field: 'qo_pe_status',
                  valueMap: {
                    suggested: '建议价',
                  },
                },
              ],
            },
            decisionFields: [{ key: 'risk', label: '风险', field: 'qo_ql_risk' }],
          },
        }}
        runtime={runtime}
      />,
    );

    expect(screen.getByTestId('review-drawer-tab-candidates')).toHaveTextContent(
      '查价候选(多源对比)',
    );
    expect(screen.getByTestId('review-drawer-candidate-EV-1')).toHaveTextContent('DeepSeek建议');
    expect(screen.getByTestId('review-drawer-candidate-EV-1')).toHaveTextContent('建议价');
    expect(screen.getByTestId('review-drawer')).not.toHaveTextContent('Raw');
    expect(screen.getByTestId('review-drawer')).not.toHaveTextContent('Canonical');
    expect(screen.queryByTestId('review-drawer-tab-compare')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-drawer-tab-source')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-drawer-tab-export')).not.toBeInTheDocument();
  });

  it('shows original and factored prices consistently for tiered and non-tier candidates', () => {
    const typedLadder = {
      type: 'jsonb',
      value: JSON.stringify([
        { qty: '1', price: '0.0285', current: true },
        { qty: '100', price: '0.0260', current: false },
      ]),
      null: false,
    };
    const runtime = makeRuntime({
      data: {
        priceEvidence: [
          {
            pid: 'EV-TIER',
            qo_pe_part_no: '10K',
            qo_pe_source: 'yunhan',
            qo_pe_unit_price: '0.0285',
            factored_unit_price: '0.0570',
            applied_price_factor: '200.00%',
            price_ladder_rows: typedLadder,
          },
          {
            pid: 'EV-FLAT',
            qo_pe_part_no: '10K',
            qo_pe_source: 'purchase_analysis_recent_price',
            qo_pe_unit_price: '0.0310',
            factored_unit_price: '0.0620',
            applied_price_factor: '200.00%',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        global: {},
        state: { selectedPriceLine: { pid: 'QL-1', qo_ql_mpn: '10K' } },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          id: 'price_review_drawer',
          blockType: 'review-drawer',
          context: '${state.selectedPriceLine}',
          candidates: {
            dataSource: 'priceEvidence',
            item: {
              titleField: 'qo_pe_part_no',
              detailFields: [
                { key: 'source', label: '来源', field: 'qo_pe_source' },
                {
                  key: 'price',
                  label: '价格',
                  field: 'qo_pe_unit_price',
                  format: 'price-comparison',
                  factoredField: 'factored_unit_price',
                  factorField: 'applied_price_factor',
                  span: 2,
                },
                {
                  key: 'ladder',
                  label: '阶梯价',
                  field: 'price_ladder_rows',
                  format: 'ladder',
                  factorField: 'applied_price_factor',
                  span: 2,
                  hideWhenEmpty: true,
                },
              ],
            },
          },
        }}
        runtime={runtime}
      />,
    );

    const tier = screen.getByTestId('review-drawer-candidate-EV-TIER');
    expect(tier.querySelector('[data-testid="review-drawer-price-comparison"]')).toBeNull();
    expect(tier).toHaveTextContent('当前数量区间 1–99');
    expect(tier).toHaveTextContent('原始单价');
    expect(tier).toHaveTextContent('0.0285');
    expect(tier).toHaveTextContent('0.057');
    expect(tier).toHaveTextContent('数量区间');
    expect(tier).toHaveTextContent('系数后 (200%)');
    expect(screen.getByTestId('review-drawer-ladder-current-EV-TIER')).toHaveTextContent('当前');
    expect(screen.getByTestId('review-drawer-ladder-current-EV-TIER')).toHaveTextContent('0.057');
    expect(tier).not.toHaveTextContent('"type":"jsonb"');

    const flat = screen.getByTestId('review-drawer-candidate-EV-FLAT');
    expect(flat).toHaveTextContent('0.031');
    expect(flat).toHaveTextContent('0.062');
    expect(flat).not.toHaveTextContent('阶梯价');
  });

  it('keeps a successful candidate snapshot stable while a polling refresh is pending', () => {
    const runtime = makeReviewDrawerRuntime();
    const manager = runtime.getDataSourceManager();
    let state: any = { loading: true, error: null };
    runtime.getDataSourceManager = () => ({ ...manager, getState: () => state });
    const { rerender } = render(
      <ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />,
    );
    expect(screen.getByTestId('review-drawer-candidates-loading')).toBeVisible();
    expect(screen.queryByTestId('review-drawer-candidates-empty')).toBeNull();
    expect(screen.queryByTestId('review-drawer-candidate-ME-1')).toBeNull();

    state = { loading: true, error: null, data: manager.getData('candidates') };
    rerender(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);
    expect(screen.queryByTestId('review-drawer-candidates-loading')).toBeNull();
    expect(screen.getByTestId('review-drawer-candidates-refreshing')).toBeVisible();
    expect(screen.getByTestId('review-drawer-candidate-ME-1')).toBeVisible();
    expect(screen.getByTestId('review-drawer-candidate-list')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('review-drawer-candidate-list')).toHaveClass(
      '[scrollbar-gutter:stable]',
    );

    state = { loading: false, error: new Error('internal transport detail') };
    rerender(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);
    expect(screen.getByTestId('review-drawer-candidates-error')).toBeVisible();
    expect(screen.queryByTestId('review-drawer-candidates-empty')).toBeNull();
    expect(screen.queryByTestId('review-drawer-candidate-ME-1')).toBeNull();
    expect(screen.queryByText('internal transport detail')).toBeNull();
    state = { loading: false, error: null };
    runtime.getDataSourceManager = () => ({
      ...manager,
      getState: () => state,
      getData: (id: string) => (id === 'candidates' ? [] : manager.getData(id)),
    });
    rerender(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);
    expect(screen.getByTestId('review-drawer-candidates-empty')).toBeVisible();
    runtime.getDataSourceManager = () => ({ ...manager, getState: () => state });
    rerender(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);
    expect(screen.getByTestId('review-drawer-candidate-ME-1')).toBeVisible();
    expect(screen.queryByTestId('review-drawer-candidates-empty')).toBeNull();
  });

  it('keeps long BOM refdes titles constrained so drawer actions remain visible', () => {
    const longRefdes = Array.from({ length: 48 }, (_, index) => `C${1000 + index}`).join(',');
    const runtime = makeReviewDrawerRuntime({
      ...selectedLine,
      bom_std_refdes: longRefdes,
    });

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    const title = screen.getByRole('heading', {
      name: new RegExp(`Row 5 · ${longRefdes}`),
    });
    expect(title).toHaveClass('flex-1', 'min-w-0', 'truncate');
    expect(title).toHaveAttribute('title', `Row 5 · ${longRefdes} · 待确认`);
    expect(screen.getByRole('button', { name: '下一行' })).toBeVisible();
    expect(screen.getByTestId('review-drawer-tab-candidates')).toHaveClass('min-w-0');
  });

  it('keeps the workbench unobstructed until a row is selected', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: {},
      }),
    }) as any;

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    expect(screen.getByTestId('review-drawer-empty')).toHaveTextContent('Select a row');
    expect(screen.queryByTestId('review-drawer')).not.toBeInTheDocument();
  });

  it('selects a candidate and runs candidate/export actions from the drawer', async () => {
    const runtime = makeReviewDrawerRuntime(selectedLine);

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    const candidateCard = screen.getByTestId('review-drawer-candidate-ME-1');
    expect(screen.getByTestId('review-drawer-candidate-list')).toHaveClass('flex-1');
    expect(screen.getByTestId('review-drawer-tab-candidates')).toHaveClass('h-full');
    expect(screen.getByTestId('review-drawer-decision-panel')).toHaveClass(
      'max-h-[48%]',
      'overflow-auto',
    );
    expect(candidateCard).toHaveClass('block', 'p-3');
    expect(candidateCard).toHaveTextContent('D410000006100');
    expect(candidateCard).toHaveTextContent('贴片电阻 240Ω ±1% 0201');
    expect(candidateCard).toHaveTextContent('0201');
    expect(candidateCard).toHaveTextContent('240Ω');
    expect(candidateCard).toHaveTextContent('1%');
    expect(candidateCard).not.toHaveTextContent('品牌');
    expect(candidateCard).not.toHaveTextContent('MPN');
    expect(screen.getByTestId('review-drawer-candidate-action-confirm_candidate')).toBeDisabled();
    expect(screen.getByTestId('review-drawer-candidate-action-undo_decision')).toBeDisabled();

    // The confirm button must not sit inside the decision panel: that panel is capped at 48% height
    // and scrolls, so the button went out of view behind the very evidence it confirms. jsdom has no
    // geometry to prove visibility, but it can prove the button is not in the scrolling container.
    const actionsFooter = screen.getByTestId('review-drawer-actions');
    expect(screen.getByTestId('review-drawer-decision-panel')).not.toContainElement(actionsFooter);
    expect(actionsFooter).toContainElement(
      screen.getByTestId('review-drawer-candidate-action-confirm_candidate'),
    );

    fireEvent.click(screen.getByTestId('review-drawer-candidate-ME-1'));
    expect(screen.getByText('匹配来源')).toBeInTheDocument();
    expect(screen.getByText('mpn_exact')).toBeInTheDocument();
    expect(runtime.__updateState).toHaveBeenCalledWith(
      'scope-1',
      'selectedCandidate',
      expect.objectContaining({ pid: 'ME-1', bom_me_material_code: 'D410000006100' }),
    );
    expect(
      screen.getByTestId('review-drawer-candidate-action-confirm_candidate'),
    ).not.toBeDisabled();
    expect(screen.getByTestId('review-drawer-candidate-action-undo_decision')).toBeDisabled();

    fireEvent.click(screen.getByTestId('review-drawer-candidate-action-confirm_candidate'));
    expect(runtime.__reload).toHaveBeenCalledWith(['taskSummary', 'standardLines']);
    await waitFor(() => {
      expect(
        screen.getByTestId('review-drawer-candidate-action-confirm_candidate'),
      ).not.toBeDisabled();
    });

    expect(screen.getByText('导出状态')).not.toBeVisible();
    fireEvent.click(screen.getByTestId('review-drawer-export-action-download_new_bom'));
    expect(runtime.__reload).toHaveBeenCalledWith(['exports']);
  });

  it('wraps long candidate detail values instead of truncating price and BOM evidence', () => {
    const runtime = makeReviewDrawerRuntime();

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    const specField = screen.getByTestId('review-drawer-candidate-ME-1-field-spec');
    expect(specField).toHaveClass('grid-cols-[72px_minmax(0,1fr)]');
    const specValue = specField.querySelector('dd');
    expect(specValue).not.toBeNull();
    expect(specValue).toHaveClass('break-words', 'whitespace-normal');
    expect(specValue).not.toHaveClass('truncate');
  });

  it('opens a configured candidate action form and merges values into command payload', async () => {
    const fetchResultMock = vi.mocked(fetchResult);
    fetchResultMock.mockResolvedValueOnce({ code: '0', data: {} } as any);
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        global: {},
        state: {
          selectedPriceLine: {
            pid: 'QL-1',
            qo_ql_mpn: 'D210000007900',
          },
        },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          id: 'price_review_drawer',
          blockType: 'review-drawer',
          context: '${state.selectedPriceLine}',
          titleTemplate: '${record.qo_ql_mpn}',
          candidates: {
            dataSource: 'priceEvidence',
            title: '查价候选',
            actions: [
              {
                code: 'record_manual_price',
                label: '录入人工价',
                requiresSelection: false,
                onClick: {
                  action: 'command.execute',
                  args: {
                    command: 'qo_quote_line_common:record_manual_price',
                    targetRecordPid: '${state.selectedPriceLine.pid}',
                    operationType: 'update',
                    payload: {
                      source: 'manual',
                    },
                    reload: ['priceEvidence'],
                    inputFieldsTitle: '录入人工价',
                    inputFieldsSubmitLabel: '录入并采用',
                    inputFields: [
                      {
                        field: 'unitPrice',
                        group: '价格结果',
                        label: '人工单价',
                        type: 'number',
                        required: true,
                      },
                      {
                        field: 'currency',
                        group: '价格结果',
                        label: '币种',
                        type: 'text',
                        defaultValue: 'CNY',
                      },
                      { field: 'reason', group: '采用依据', label: '来源说明', type: 'textarea' },
                    ],
                  },
                },
              },
            ],
          },
        }}
        runtime={runtime}
      />,
    );

    // The drawer routes form-bearing actions through the platform inputFields sugar: clicking the
    // action dispatches a 'dialog:form' event (rendered by the shared FormDialog, mounted at page
    // level) rather than a bespoke drawer form. Capture the request and simulate the user submit.
    let formDetail: any;
    const dialogHandler = (event: Event) => {
      formDetail = (event as CustomEvent).detail;
    };
    window.addEventListener('dialog:form', dialogHandler);
    fireEvent.click(screen.getByTestId('review-drawer-candidate-action-record_manual_price'));
    await waitFor(() => expect(formDetail).toBeTruthy());
    window.removeEventListener('dialog:form', dialogHandler);

    expect(formDetail.title).toBe('录入人工价');
    expect(formDetail.submitLabel).toBe('录入并采用');
    expect(formDetail.fields.map((field: any) => field.field)).toEqual([
      'unitPrice',
      'currency',
      'reason',
    ]);
    expect(formDetail.fields.map((field: any) => field.group)).toEqual([
      '价格结果',
      '价格结果',
      '采用依据',
    ]);
    // simulate the user filling + submitting the standard FormDialog
    formDetail.onSubmit({ unitPrice: '8.88', currency: 'CNY', reason: '业务裁决价' });

    await waitFor(() => {
      expect(fetchResultMock).toHaveBeenCalledWith(
        '/api/meta/commands/execute/qo_quote_line_common:record_manual_price',
        expect.objectContaining({
          method: 'post',
          params: expect.objectContaining({
            targetRecordPid: 'QL-1',
            operationType: 'UPDATE',
            payload: expect.objectContaining({
              source: 'manual',
              unitPrice: '8.88',
              currency: 'CNY',
              reason: '业务裁决价',
            }),
          }),
        }),
      );
    });
    expect(runtime.__reload).toHaveBeenCalledWith(['priceEvidence']);
  });

  it('honors drawer action conditions for confirmed review decisions', () => {
    const runtime = makeReviewDrawerRuntime({
      ...selectedLine,
      bom_std_material_code: 'D790000012300',
      bom_std_reason_code: 'manual_confirm',
    });

    render(<ReviewDrawerBlockRenderer block={reviewDrawerBlock} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('review-drawer-candidate-ME-1'));

    expect(screen.getByTestId('review-drawer-candidate-action-confirm_candidate')).toBeDisabled();
    expect(screen.getByTestId('review-drawer-candidate-action-undo_decision')).not.toBeDisabled();
  });

  it('renders grouped candidate evidence fields so operators can see why a match failed', () => {
    const runtime = makeReviewDrawerRuntime(selectedLine, {
      bom_me_status_color: 'yellow',
      bom_me_evidence_json:
        '{"matchSource":"mpn_brand_exact","groups":{"brand":{"status":"mismatch","comparisons":[{"key":"brand","label":"brand","sourceValue":"Murata","candidateValue":"Yageo","status":"mismatch","reason":"source and candidate brand differ"}]},"mpn":{"status":"matched","comparisons":[{"key":"mpn","label":"mpn","sourceValue":"BL-HG034A-TRB","candidateValue":"BL-HG034A-TRB","status":"matched","reason":"exact"}]}}}',
    });
    const groupedBlock = {
      ...reviewDrawerBlock,
      candidates: {
        ...(reviewDrawerBlock as any).candidates,
        selectedFields: [],
        selectedGroups: [
          {
            key: 'brand',
            label: '品牌',
            fields: [
              {
                key: 'brand_diff',
                label: '品牌差异',
                sourceField: 'bom_me_evidence_json',
                field: 'groups.brand.comparisons',
                emptyText: '无差异',
              },
            ],
          },
          {
            key: 'mpn',
            label: '型号(MPN)',
            fields: [
              {
                key: 'match_source',
                label: '匹配来源',
                sourceField: 'bom_me_evidence_json',
                field: 'matchSource',
              },
            ],
          },
        ],
      },
    } as BlockConfig;
    render(<ReviewDrawerBlockRenderer block={groupedBlock} runtime={runtime} />);

    fireEvent.click(screen.getByTestId('review-drawer-candidate-ME-1'));

    expect(
      screen.getByTestId('review-drawer-candidate-ME-1').querySelector('.bg-status-amber-bg'),
    ).toBeTruthy();
    expect(screen.getByTestId('review-drawer-selected-group-brand')).toHaveTextContent('品牌');
    expect(screen.getByTestId('review-drawer-selected-group-brand')).toHaveTextContent(
      'source and candidate brand differ',
    );
    expect(screen.getByTestId('review-drawer-selected-group-brand')).toHaveTextContent('不一致');
    expect(screen.getByTestId('review-drawer-selected-group-brand')).toHaveTextContent('Murata');
    expect(screen.getByTestId('review-drawer-selected-group-brand')).toHaveTextContent('Yageo');
    expect(screen.getByTestId('review-drawer-selected-group-mpn')).toHaveTextContent('型号(MPN)');
    expect(screen.getByTestId('review-drawer-selected-group-mpn')).toHaveTextContent(
      'mpn_brand_exact',
    );
  });

  it('refreshes the selected row from its backing data source after reloads', () => {
    const runtime = makeRuntime({
      data: {
        standardLines: [
          {
            ...selectedLine,
            bom_std_material_code: 'D790000099999',
            bom_std_reason_code: 'manual_confirm',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: { selectedBomLine: selectedLine },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          ...reviewDrawerBlock,
          contextDataSource: 'standardLines',
          contextKeyField: 'pid',
          titleTemplate: 'Row ${record.bom_std_row_no} · ${record.bom_std_reason_code}',
        }}
        runtime={runtime}
      />,
    );

    expect(screen.getAllByText('D790000099999').length).toBeGreaterThan(0);
    expect(screen.getByTestId('review-drawer')).toHaveTextContent('manual_confirm');
  });

  it('resolves dict valueMap labels in the title template instead of leaking raw enum codes', () => {
    const runtime = makeRuntime({
      data: {
        standardLines: [{ ...selectedLine, bom_std_reason_code: 'manual_confirm' }],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: { selectedBomLine: selectedLine },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          ...reviewDrawerBlock,
          contextDataSource: 'standardLines',
          contextKeyField: 'pid',
          titleTemplate: 'Reason: ${record.bom_std_reason_code}',
          // Title field carries a dict valueMap (like FR-22 handover status/shift): the h2 must show
          // the label, never the raw enum code.
          summaryBadges: [
            {
              key: 'reason',
              label: 'Reason',
              valueField: 'bom_std_reason_code',
              valueMap: { manual_confirm: { 'zh-CN': '人工确认', en: 'Manual Confirm' } },
            },
          ],
        }}
        runtime={runtime}
      />,
    );

    const heading = screen.getByTestId('review-drawer').querySelector('h2');
    expect(heading).toHaveTextContent('Reason: 人工确认');
    // Falsifiable guard: reverting the fillTemplate valueMap resolution turns this red.
    expect(heading).not.toHaveTextContent('manual_confirm');
  });

  it('resolves reference _display in summary items instead of leaking raw pids', () => {
    const runtime = makeRuntime({
      data: {
        standardLines: [
          {
            ...selectedLine,
            // A reference field + its backend-enriched _display sibling (GAP-124), like FR-22
            // shift-handover's carried-forward-from pointing at a prior handover.
            mfg_sho_carried_forward_from_id: '01JZZZULIDRAWPID',
            mfg_sho_carried_forward_from_id_display: 'SHIFT-2026-07-23-DAY',
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: { selectedBomLine: selectedLine },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          ...reviewDrawerBlock,
          contextDataSource: 'standardLines',
          contextKeyField: 'pid',
          source: {
            summary: {
              items: [
                { key: 'carried', label: 'Carried From', field: 'mfg_sho_carried_forward_from_id' },
              ],
            },
          },
        }}
        runtime={runtime}
      />,
    );

    const drawer = screen.getByTestId('review-drawer');
    expect(drawer).toHaveTextContent('SHIFT-2026-07-23-DAY');
    // Falsifiable guard: without _display resolution the summary shows the raw pid.
    expect(drawer).not.toHaveTextContent('01JZZZULIDRAWPID');
  });

  it('renders labeled JSON evidence blocks from source.jsonFields', () => {
    const runtime = makeRuntime({
      data: {
        standardLines: [
          {
            ...selectedLine,
            // Structured JSONB snapshot (like FR-22 handover open-items snapshot).
            mfg_sho_open_items_snapshot: [{ item: 'reflow oven drift', severity: 'high' }],
          },
        ],
      },
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: { pid: 'task-1' },
        global: {},
        state: { selectedBomLine: selectedLine },
      }),
    }) as any;

    render(
      <ReviewDrawerBlockRenderer
        block={{
          ...reviewDrawerBlock,
          contextDataSource: 'standardLines',
          contextKeyField: 'pid',
          source: {
            jsonFields: [
              { key: 'openItems', label: 'Open Items', field: 'mfg_sho_open_items_snapshot' },
            ],
          },
        }}
        runtime={runtime}
      />,
    );

    // JSONB snapshot renders as a labeled, formatted evidence block -- not a raw scalar badge.
    const section = screen.getByTestId('review-drawer-source-json-openItems');
    expect(section).toHaveTextContent('Open Items');
    expect(section).toHaveTextContent('reflow oven drift');
  });
});

describe('RecordInspectorBlockRenderer', () => {
  it('formats nested capture times in the effective zone and keeps missing-value labels explicit', () => {
    const zone = vi.spyOn(timezoneContext, 'useTimezone').mockReturnValue({ timezone: 'America/New_York',
      formats: { date: 'YYYY-MM-DD', datetime: 'YYYY-MM-DD HH:mm:ss', time: 'HH:mm:ss' } });
    try {
      const runtime = makeRuntime({ getContext: () => ({ locale: 'en-US', t: (key: string) => key, state: {}, form: {}, global: {},
        record: { source: { asOf: '2026-07-01T12:00:00Z', deadline: '2026-11-01T07:00:00Z', missing: null } } }) });
      render(<RecordInspectorBlockRenderer runtime={runtime} block={{ id: 'capture-times', blockType: 'record-inspector', context: '${record.source}',
        fields: [{ field: 'asOf', label: 'Captured at', valueType: 'datetime' }, { field: 'deadline', label: 'Deadline', dataType: 'datetime' },
          { field: 'missing', label: 'Historical time', valueMap: { __empty: 'Unknown' } }],
      } as BlockConfig} />);
      expect(screen.getByText('2026-07-01 08:00:00')).toBeInTheDocument();
      expect(screen.getByText('2026-11-01 02:00:00')).toBeInTheDocument();expect(screen.getByText('Unknown')).toBeInTheDocument();
      expect(screen.queryByText('2026-07-01T12:00:00Z')).not.toBeInTheDocument();
    } finally { zone.mockRestore(); }
  });
  it('renders an empty state when the configured context is missing', () => {
    const runtime = makeRuntime();
    const block: BlockConfig = {
      id: 'inspector',
      blockType: 'record-inspector',
      context: '${state.selectedLine}',
      empty: { title: 'Select a row' },
      blocks: [],
    };

    render(<RecordInspectorBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByText('Select a row')).toBeInTheDocument();
  });

  it('renders configured fields from the selected context record', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'en-US',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          selectedLine: {
            materialCode: 'D410000098100',
            spec: '62R 1% 0603',
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'inspector',
      blockType: 'record-inspector',
      context: '${state.selectedLine}',
      fields: [
        { field: 'materialCode', label: 'Material Code' },
        { field: 'spec', label: 'Spec', span: 2 },
      ],
    };

    render(<RecordInspectorBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByText('Material Code')).toBeInTheDocument();
    expect(screen.getByText('D410000098100')).toBeInTheDocument();
    expect(screen.getByText('Spec')).toBeInTheDocument();
    expect(screen.getByText('62R 1% 0603')).toBeInTheDocument();
  });

  it('renders a configured title above the selected record fields', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          selectedUrl: {
            cr_cu_status: 'FETCHED',
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'url_process',
      blockType: 'record-inspector',
      title: { 'zh-CN': '当前 URL / 处理链路', en: 'Current URL / Processing Path' },
      context: '${state.selectedUrl}',
      fields: [{ field: 'cr_cu_status', label: { 'zh-CN': '当前状态', en: 'Status' } }],
    };

    render(<RecordInspectorBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('record-inspector')).toHaveTextContent('当前 URL / 处理链路');
    expect(screen.getByText('当前状态')).toBeInTheDocument();
  });

  it('rerenders when runtime state selects a record after initial empty render', () => {
    const context: Record<string, any> = {
      locale: 'en-US',
      t: (k: string) => k,
      form: {},
      global: {},
      state: {},
    };
    const subscribers = new Set<() => void>();
    const runtime = makeRuntime({
      getContext: () => context,
      getStateManager: () => ({
        getStore: () => ({
          subscribe: (callback: () => void) => {
            subscribers.add(callback);
            return () => subscribers.delete(callback);
          },
        }),
      }),
      getScopeId: () => 'scope-1',
    });
    const block: BlockConfig = {
      id: 'inspector',
      blockType: 'record-inspector',
      context: '${state.selectedLine}',
      empty: { title: 'Select a row' },
      fields: [{ field: 'materialCode', label: 'Material Code' }],
    };

    render(<RecordInspectorBlockRenderer block={block} runtime={runtime} />);
    expect(screen.getByTestId('record-inspector-empty')).toHaveTextContent('Select a row');

    act(() => {
      context.state.selectedLine = { materialCode: 'D410000098100' };
      subscribers.forEach((callback) => callback());
    });

    expect(screen.getByTestId('record-inspector')).toHaveTextContent('D410000098100');
  });

  it('refreshes once after subscribing so sibling mount-time state writes are not missed', async () => {
    const context: Record<string, any> = {
      locale: 'en-US',
      t: (k: string) => k,
      form: {},
      global: {},
      state: {},
    };
    const runtime = makeRuntime({
      getContext: () => context,
      getStateManager: () => ({
        getStore: () => ({
          subscribe: () => () => undefined,
        }),
      }),
      getScopeId: () => 'scope-1',
    });

    const Writer = () => {
      React.useEffect(() => {
        context.state.selectedLine = { materialCode: 'D410000098100' };
      }, []);
      return null;
    };
    const Reader = () => {
      useRuntimeStateSubscription(runtime);
      return <div>{runtime.getContext().state.selectedLine?.materialCode ?? 'empty'}</div>;
    };

    render(
      <>
        <Writer />
        <Reader />
      </>,
    );

    expect(await screen.findByText('D410000098100')).toBeInTheDocument();
  });
});

describe('EvidencePanelBlockRenderer', () => {
  it('formats datetime evidence sections instead of exposing raw transport timestamps', () => {
    const enteredAt = '2026-08-20T05:13:40.519+00:00';
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: {},
        global: {},
        state: { selectedCustomer: { enteredAt } },
      }),
    });
    const block: BlockConfig = {
      id: 'evidence',
      blockType: 'evidence-panel',
      context: '${state.selectedCustomer}',
      sections: [{ key: 'entered', label: 'Entered At', field: 'enteredAt', format: 'datetime' }],
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    const section = screen.getByTestId('evidence-panel-section-entered');
    expect(section).toHaveTextContent(new Date(enteredAt).toLocaleString('zh-CN'));
    expect(section).not.toHaveTextContent(enteredAt);
  });

  it('renders an empty state when the configured context is missing', () => {
    const runtime = makeRuntime();
    const block: BlockConfig = {
      id: 'evidence',
      blockType: 'evidence-panel',
      context: '${state.selectedCandidate}',
      empty: { title: 'Select evidence' },
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('evidence-panel-empty')).toHaveTextContent('Select evidence');
  });

  it('renders configured evidence sections and formats JSON payloads', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'en-US',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          selectedCandidate: {
            materialCode: 'D410000098100',
            evidenceJson: '{"spec":"62R","package":"0603"}',
            conflictJson: { brand: 'alternative' },
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'evidence',
      blockType: 'evidence-panel',
      context: '${state.selectedCandidate}',
      title: 'Evidence',
      sections: [
        { key: 'candidate', label: 'Candidate', field: 'materialCode' },
        { key: 'evidence', label: 'Evidence JSON', field: 'evidenceJson', format: 'json' },
        { key: 'conflict', label: 'Conflict JSON', field: 'conflictJson', format: 'json' },
      ],
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('evidence-panel')).toHaveTextContent('Evidence');
    expect(screen.getByTestId('evidence-panel-section-candidate')).toHaveTextContent(
      'D410000098100',
    );
    expect(screen.getByTestId('evidence-panel-section-evidence')).toHaveTextContent(
      '"spec": "62R"',
    );
    expect(screen.getByTestId('evidence-panel-section-conflict')).toHaveTextContent(
      '"brand": "alternative"',
    );
  });

  it('renders semantic JSON evidence items when sections define item paths', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          rollout: {
            progress:
              '{"total":5,"success":2,"failed":1,"percent":68,"failedDevices":[{"deviceCode":"RF-01-TC-CTRL","reason":"温控自检失败"}],"nextAction":"暂停推送并回滚失败设备"}',
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'evidence',
      blockType: 'evidence-panel',
      context: '${state.rollout}',
      title: 'Evidence',
      sections: [
        {
          key: 'rollout',
          label: '推送进度',
          field: 'progress',
          format: 'json',
          items: [
            { key: 'total', label: '目标设备', path: 'total' },
            { key: 'failed', label: '失败设备', path: 'failed', tone: 'danger' },
            { key: 'percent', label: '完成率', path: 'percent', format: 'percent' },
            { key: 'reason', label: '失败原因', path: 'failedDevices.0.reason' },
            { key: 'next_action', label: '下一步', path: 'nextAction' },
          ],
        },
      ],
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('evidence-panel-item-total')).toHaveTextContent('目标设备');
    expect(screen.getByTestId('evidence-panel-item-total')).toHaveTextContent('5');
    expect(screen.getByTestId('evidence-panel-item-failed')).toHaveTextContent('失败设备');
    expect(screen.getByTestId('evidence-panel-item-reason')).toHaveTextContent('温控自检失败');
    expect(screen.getByTestId('evidence-panel-item-next_action')).toHaveTextContent(
      '暂停推送并回滚失败设备',
    );
    expect(screen.getByTestId('evidence-panel-section-rollout')).not.toHaveTextContent(
      '"failedDevices"',
    );
  });

  it('unwraps dynamic jsonb envelopes before rendering JSON evidence', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'en-US',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          selectedDocument: {
            metadata: {
              type: 'jsonb',
              value: '{"fields":["spec","deliveryWindow"],"qa":"passed"}',
              null: false,
            },
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'evidence',
      blockType: 'evidence-panel',
      context: '${state.selectedDocument}',
      title: 'Evidence',
      sections: [{ key: 'metadata', label: 'Metadata', field: 'metadata', format: 'json' }],
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    const section = screen.getByTestId('evidence-panel-section-metadata');
    expect(section).toHaveTextContent('"fields"');
    expect(section).toHaveTextContent('"spec"');
    expect(section).not.toHaveTextContent('"type": "jsonb"');
  });

  it('renders summary cards and note text for dense readiness panels', () => {
    const runtime = makeRuntime({
      getContext: () => ({
        locale: 'zh-CN',
        t: (k: string) => k,
        form: {},
        global: {},
        state: {
          readiness: {
            note: '缺失值会在 Excel 中留空并写入备注。',
            missingPriceCount: 7,
            missingPriceTone: 'warning',
            documentCount: 2,
            documentTone: 'success',
            detail: 'BOM行 38，缺价格 7',
          },
        },
      }),
    });
    const block: BlockConfig = {
      id: 'readiness',
      blockType: 'evidence-panel',
      context: '${state.readiness}',
      title: { 'zh-CN': 'Excel生成提示' },
      noteField: 'note',
      summaryCards: [
        {
          key: 'missingPrice',
          label: { 'zh-CN': '缺价格' },
          valueField: 'missingPriceCount',
          toneField: 'missingPriceTone',
        },
        {
          key: 'documents',
          label: { 'zh-CN': '已生成' },
          valueField: 'documentCount',
          toneField: 'documentTone',
        },
      ],
      sections: [{ key: 'detail', label: { 'zh-CN': 'BOM价格' }, field: 'detail' }],
    };

    render(<EvidencePanelBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('evidence-panel-note')).toHaveTextContent(
      '缺失值会在 Excel 中留空并写入备注。',
    );
    expect(screen.getByTestId('evidence-panel-summary-missingPrice')).toHaveTextContent('缺价格');
    expect(screen.getByTestId('evidence-panel-summary-missingPrice')).toHaveTextContent('7');
    expect(screen.getByTestId('evidence-panel-summary-documents')).toHaveTextContent('已生成');
    expect(screen.getByTestId('evidence-panel-summary-documents')).toHaveTextContent('2');
    expect(screen.getByTestId('evidence-panel-section-detail')).toHaveTextContent(
      'BOM行 38，缺价格 7',
    );
  });
});

describe('ArtifactTimelineBlockRenderer', () => {
  it('renders a stable empty state when no artifacts exist', () => {
    const runtime = makeRuntime({
      data: {
        exports: [],
      },
    });
    const block: BlockConfig = {
      id: 'exports',
      blockType: 'artifact-timeline',
      dataSource: 'exports',
      empty: { title: 'No artifacts' },
    };

    render(<ArtifactTimelineBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('artifact-timeline-empty')).toHaveTextContent('No artifacts');
  });

  it('uses configured dictionary labels, timezone formatting and localized downloads', () => {
    const zone = vi.spyOn(timezoneContext, 'useTimezone').mockReturnValue({
      timezone: 'Asia/Shanghai', formats: { datetime: 'YYYY/MM/DD HH:mm' },
    } as any);
    vi.mocked(useDictWithExtras).mockReturnValueOnce({
      items: [{ value: 'generated', label: '已生成' }], loading: false,
    });
    const runtime = makeRuntime({ data: { exports: [{ pid: 'localized-export',
      filename: 'standard-bom.xlsx', status: 'generated', generatedAt: '2026-06-06T00:00:00Z', fileId: 'file-1' }] } });
    runtime.getContext().locale = 'zh-CN';
    try {
      render(<ArtifactTimelineBlockRenderer runtime={runtime} block={{ id: 'exports',
        blockType: 'artifact-timeline', dataSource: 'exports', item: {
          titleField: 'filename', subtitleField: 'generatedAt', subtitleType: 'datetime',
          statusField: 'status', statusDictCode: 'bom_export_status', fileIdField: 'fileId',
        } } as any} />);
      const artifact = screen.getByTestId('artifact-timeline-item-localized-export');
      expect(artifact).toHaveTextContent('已生成');
      expect(artifact).toHaveTextContent('2026/06/06 08:00');
      expect(artifact).not.toHaveTextContent('generated');
      expect(screen.getByRole('link', { name: '下载' })).toHaveAttribute('href', '/api/file/download/file-1');
    } finally { zone.mockRestore(); }
  });

  it('renders artifact rows with status, hash and download link', () => {
    const runtime = makeRuntime({
      data: {
        exports: [
          {
            pid: 'export-1',
            revisionNo: 2,
            filename: 'standard-bom.xlsx',
            generatedAt: '2026-06-06T15:32:00+08:00',
            status: 'generated',
            stateHash: 'abcdef1234567890',
            fileId: 'file-1',
          },
        ],
      },
    });
    const block: BlockConfig = {
      id: 'exports',
      blockType: 'artifact-timeline',
      dataSource: 'exports',
      item: {
        titleField: 'filename',
        subtitleField: 'generatedAt',
        revisionField: 'revisionNo',
        statusField: 'status',
        hashField: 'stateHash',
        fileIdField: 'fileId',
      },
    };

    render(<ArtifactTimelineBlockRenderer block={block} runtime={runtime} />);

    expect(screen.getByTestId('artifact-timeline')).toHaveTextContent('standard-bom.xlsx');
    expect(screen.getByTestId('artifact-timeline-item-export-1')).toHaveTextContent('Rev 2');
    expect(screen.getByTestId('artifact-timeline-item-export-1')).toHaveTextContent('generated');
    expect(screen.getByTestId('artifact-timeline-item-export-1')).toHaveTextContent('abcdef12');
    expect(screen.getByTestId('artifact-timeline-download-export-1')).toHaveAttribute(
      'href',
      '/api/file/download/file-1',
    );
  });
});

describe('safeExternalUrl', () => {
  it('accepts http and https and rejects every other scheme', () => {
    expect(
      safeExternalUrl('https://www.ickey.cn/detail/1003001033412565/FRC0603P000%20TS.html'),
    ).toBe('https://www.ickey.cn/detail/1003001033412565/FRC0603P000%20TS.html');
    expect(safeExternalUrl('http://example.com/a')).toBe('http://example.com/a');

    // Evidence snapshots carry supplier links copied verbatim from an upstream API, so an href is
    // never built from an unchecked string.
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeExternalUrl('file:///etc/passwd')).toBeNull();
    expect(safeExternalUrl('not a url')).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(42)).toBeNull();
  });
});

describe('parseLadderRungs', () => {
  it('accepts the projected array in object or string form and rejects anything else', () => {
    const rungs = [
      { qty: '1', price: '0.3705', current: false },
      { qty: '100', price: '0.3200', current: true },
    ];
    expect(parseLadderRungs(rungs)).toEqual(rungs);
    // jsonb reaches the client as an array or as its string form depending on the driver.
    expect(parseLadderRungs(JSON.stringify(rungs))).toEqual(rungs);
    expect(
      parseLadderRungs({
        type: 'jsonb',
        value: JSON.stringify(rungs),
        null: false,
      }),
    ).toEqual(rungs);
    expect(
      parseLadderRungs(
        JSON.stringify({
          type: 'jsonb',
          value: JSON.stringify(rungs),
          null: false,
        }),
      ),
    ).toEqual(rungs);

    expect(parseLadderRungs(null)).toBeNull();
    expect(parseLadderRungs([])).toBeNull();
    expect(parseLadderRungs('not json')).toBeNull();
    // The old projection was a display string; it must not be mistaken for a ladder.
    expect(parseLadderRungs('1+: 0.3705  100+: 0.3200')).toBeNull();
    expect(parseLadderRungs([{ qty: '1' }])).toBeNull();
  });
});
