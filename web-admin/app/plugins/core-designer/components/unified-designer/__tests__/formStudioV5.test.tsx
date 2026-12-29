import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FieldConfigEditor } from '../inspector/FieldConfigEditor';
import { amountMapping, lineTotal, RepeaterAmounts } from '~/shared/designer/RepeaterAmounts';
import { amountView } from '../utils/amountColumns';
import { matchesControl } from '../workbench/FormStudio';

const columns = ['name', 'qty', 'price'].map((key) => ({
  key,
  label: key,
  numeric: key !== 'name',
}));
const mapping = { quantity: 'qty', price: 'price' };

describe('Form Studio', () => {
  it('searches by business terms', () => {
    expect(matchesControl('upload', 'Upload', 'zh-CN', '发票')).toBe(true);
    expect(matchesControl('moneyinput', 'Money', 'en', 'currency price')).toBe(true);
  });
  it('keeps complex configuration in the full editor', () => {
    for (const [path, value] of Object.entries({
      'props.options': [{ label: { en: 'One' }, value: 1 }],
      'props.visibleWhen': { field: 'active', operator: 'equals', value: true },
      'props.validationRules': [{ type: 'min', value: 5 }],
    })) {
      const { container } = render(
        <FieldConfigEditor path={path} value={value} fields={[]} onChange={vi.fn()} locale="en" />,
      );
      expect(container).toBeEmptyDOMElement();
    }
  });
  it('reorders entire choices and avoids duplicate generated values', () => {
    const change = vi.fn(),
      items = [
        { label: 'One', value: 'a' },
        { label: 'Two', value: 'option3' },
      ];
    render(
      <FieldConfigEditor
        path="props.options"
        value={items}
        fields={[]}
        onChange={change}
        locale="en"
      />,
    );
    fireEvent.click(screen.getByLabelText('Move up 2'));
    expect(change).toHaveBeenCalledWith([items[1], items[0]]);
    fireEvent.click(screen.getByTestId('config-props.options-add'));
    expect(change.mock.lastCall?.[0][2].value).toBe('option4');
  });
  it('requires separate numeric columns and excludes conditional controls', () => {
    expect(amountMapping({ ...mapping, price: 'qty' }, columns)).toBeNull();
    expect(amountMapping({ ...mapping, price: 'name' }, columns)).toBeNull();
    expect(
      amountView(
        {
          id: 'r',
          blockType: 'repeater',
          props: { lineAmount: mapping },
          blocks: columns.map(({ key }) => ({
            id: key,
            field: key,
            blockType: 'field',
            props: { component: 'number', visibleWhen: { field: 'ok' } },
          })),
        },
        'en',
      ),
    ).toBeNull();
  });
  it('rounds each extended amount and preserves zero and incomplete rows', () => {
    expect(lineTotal({ qty: 3, price: '0.335' }, mapping)?.toFixed(2)).toBe('1.01');
    expect(lineTotal({ qty: 0, price: 2 }, mapping)?.toNumber()).toBe(0);
    expect(lineTotal({ qty: '', price: 2 }, mapping)).toBeNull();
    expect(lineTotal({ qty: '2x', price: 5 }, mapping)).toBeNull();
  });
  it('sums displayed amounts without injecting a derived column into submitted records', () => {
    const change = vi.fn(),
      rows = [
        { qty: 3, price: 0.335 },
        { qty: 1, price: 1.005 },
      ];
    render(
      <RepeaterAmounts
        columns={columns}
        mapping={mapping}
        rows={rows}
        id="items"
        title="Purchase"
        locale="en"
        onChange={change}
      />,
    );
    expect(screen.getByTestId('amount-total-items')).toHaveTextContent('2.02');
    fireEvent.change(screen.getByTestId('amount-cell-items-1-qty'), { target: { value: '4' } });
    expect(change).toHaveBeenCalledWith([rows[0], { qty: 4, price: 1.005 }]);
  });
});
