import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('~/framework/meta/contexts/DataSourceContext', () => ({
  DataSourceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('~/framework/meta/rendering/DslFormFillContext', () => ({
  DslFormFillProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
import { renderFormPageView } from '../renderFormPageView';
afterEach(cleanup);
function args(embedded: boolean): Parameters<typeof renderFormPageView>[0] {
  return {
    schema: {
      kind: 'form',
      title: 'Customer',
      modelCode: 'customer',
      extension: { presentation: 'workspace', formGuidance: { title: 'Guidance', steps: [] } },
      blocks: [
        { id: 'main', blockType: 'form-section', title: 'Basics', fields: [] },
        {
          id: 'actions',
          blockType: 'form-buttons',
          buttons: [{ code: 'submit', action: 'save', label: 'Save', primary: true }],
        },
      ],
    },
    tableName: 'customer',
    mainRecordLoaded: true,
    schemaFieldNames: new Set(),
    fieldMetaLoaded: true,
    onSubmitOverride: embedded ? vi.fn() : undefined,
    onCancelOverride: embedded ? vi.fn() : undefined,
    fieldErrors: {},
    fieldPermissions: {},
    subTableBlocks: [],
    enhancedColumns: {},
    subTableColumnsMap: {},
    modelFields: [],
    aiFields: [],
    aiFill: {},
    summaryErrors: [],
    locale: 'en-US',
    t: (key: string) => key,
    pageContext: {},
    hasPermission: () => true,
    isEditMode: false,
    sidebarWidth: 215,
    formData: {},
  } as unknown as Parameters<typeof renderFormPageView>[0];
}
describe('form presentation host boundaries', () => {
  it('keeps authored twelfths alongside legacy half and full widths', () => {
    const input = args(false);
    input.schema.blocks[0].fields = [
      { field: 'start', span: 3 }, { field: 'cost', span: 9 },
      { field: 'legacy', span: 1 }, { field: 'narrow', colSpan: 2 },
    ];
    render(renderFormPageView({ ...input, renderSmartField: () => <input /> }));
    for (const [field, span] of Object.entries({ start: 3, cost: 9, legacy: 6, narrow: 2 })) {
      expect(screen.getByTestId('form-field-' + field).style.getPropertyValue('--field-span'))
        .toBe(String(span));
    }
  });
  it('keeps the legacy full-page heading, guidance and fixed action bar', () => {
    render(renderFormPageView(args(false)));
    expect(screen.getByRole('heading', { name: 'Customer' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Guidance' })).toBeVisible();
    expect(screen.getByTestId('form-action-footer')).toHaveClass('fixed');
  });
  it('loads the receipt on demand without replacing the form footer', async () => {
    const input = args(false);
    const { rerender } = render(renderFormPageView(input));
    const footer = screen.getByTestId('form-action-footer');
    expect(screen.queryByTestId('form-ai-fill-receipt')).toBeNull();
    rerender(renderFormPageView({
      ...input,
      aiFill: {
        ...input.aiFill,
        receipt: { values: {}, applied: {}, conflicts: [], suggestions: {}, rejected: [] },
      },
    }));
    expect(await screen.findByTestId('form-ai-fill-receipt')).toBeVisible();
    expect(screen.getByTestId('form-action-footer')).toBe(footer);
  });
  it('lets an embedded host own its heading and contains its actions', () => {
    render(renderFormPageView(args(true)));
    expect(screen.queryByRole('heading', { name: 'Customer' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Guidance' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeVisible();
    const footer = screen.getByTestId('form-action-footer');
    expect(footer).not.toHaveClass('fixed');
    expect(footer).not.toHaveClass('sticky');
    expect(footer.style.left).toBe('');
  });
});

it('applies authored section spans and leaves unspecified sections full width', () => {
  const input = args(false);
  input.schema.blocks = [
    { id: 'a', blockType: 'form-section', title: 'First', span: 6, fields: [] },
    { id: 'b', blockType: 'form-section', title: 'Second', layout: { span: 6 }, fields: [] },
    { id: 'c', blockType: 'form-section', title: 'Third', fields: [] },
  ];
  const view = render(renderFormPageView(input));
  expect(Array.from(view.container.querySelectorAll('[data-form-span]') as NodeListOf<Element>, el =>
    el.getAttribute('data-form-span'))).toEqual(['6', '6', '12']);
});
