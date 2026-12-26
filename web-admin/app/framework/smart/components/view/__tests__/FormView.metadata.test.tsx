import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('~/shared/services/http-client', () => ({ fetchResult: mocks.fetch }));
vi.mock('~/framework/meta/rendering/ControlledFieldRenderer', () => ({
  ControlledFieldRenderer: ({ field }: any) => <input aria-label={field.label} data-target={field.props?.refTarget?.targetModel} data-display={field.props?.refTarget?.targetField} data-component={field.component} />,
}));
import { FormView } from '../FormView';
describe('FormView live metadata contract', () => {
  beforeEach(() => mocks.fetch.mockReset());
  it('renders configured model fields from the dynamic field-meta array endpoint', async () => {
    mocks.fetch.mockResolvedValue({
      code: '0',
      data: [
        { code: 'subject', displayName: 'Delivery item', dataType: 'string', required: true },
        { code: 'created_at', displayName: 'Created', dataType: 'datetime' },
      ],
    });
    render(<FormView modelCode="delivery_line" viewConfig={{ formFields: ['subject'] }} />);
    expect(await screen.findByRole('textbox', { name: 'Delivery item' })).toBeVisible();
    expect(mocks.fetch).toHaveBeenCalledWith('/api/dynamic/delivery_line/field-meta');
    expect(screen.queryByRole('textbox', { name: 'Created' })).not.toBeInTheDocument();
  });
  it('uses entity references and date controls from published field metadata', async () => {
    mocks.fetch.mockResolvedValue({ code: '0', data: [
      { code: 'parent', displayName: 'Parent', dataType: 'reference',
        refTarget: { targetEntity: 'account', displayField: 'title' } },
      { code: 'due', displayName: 'Due', dataType: 'date' },
      { code: 'date', displayName: 'Custom', dataType: 'date', extension: { renderComponent: 'Custom' } },
    ] });
    render(<FormView modelCode="delivery_line" />);
    const parent = await screen.findByLabelText('Parent');
    expect(parent).toHaveAttribute('data-target', 'account');
    expect(parent).toHaveAttribute('data-display', 'title');
    expect(screen.getByLabelText('Due')).toHaveAttribute('data-component', 'SmartDatePicker');
    expect(screen.getByLabelText('Custom')).toHaveAttribute('data-component', 'Custom');
  });
  it('adapts long forms to the available panel and keeps notes full width', async () => {
    const data = ['a', 'b', 'c', 'd', 'notes'].map(code => ({
      code, displayName: code, dataType: code === 'notes' ? 'text' : 'string',
    }));
    mocks.fetch.mockResolvedValue({ code: '0', data });
    render(<FormView modelCode="example" />);
    const notes = await screen.findByLabelText('notes');
    expect(notes.parentElement).toHaveClass('col-span-full');
    expect(notes.parentElement?.parentElement).toHaveClass('grid-cols-1', '@2xl:grid-cols-2');
    expect(screen.getByLabelText('a').parentElement).not.toHaveClass('col-span-full');
  });
  it('surfaces a rejected metadata response instead of pretending the model has no fields', async () => {
    mocks.fetch.mockResolvedValue({ code: '403', message: 'Access denied', data: null });
    render(<FormView modelCode="delivery_line" />);
    expect(await screen.findByText('Access denied')).toBeVisible();
  });
});
