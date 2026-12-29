import type { DslBlockV3 } from '../types';
import { getBlockLabel } from './blockLabel';
import { amountMapping } from '~/shared/designer/RepeaterAmounts';

export function amountColumns(block: DslBlockV3, locale: string) {
  const fields = block.blocks?.filter((f) => f.blockType === 'field') ?? [];
  if (
    fields.length !== block.blocks?.length ||
    new Set(fields.map((f) => f.field || f.id)).size !== fields.length
  )
    return [];
  if (
    fields.some(
      (f) =>
        f.props?.permissionCode ||
        f.props?.visibleWhen ||
        !['input', 'number', 'moneyinput'].includes(String(f.props?.component ?? 'input')),
    )
  )
    return [];
  return fields.map((f) => ({
    key: f.field || f.id,
    label: getBlockLabel(f, locale),
    numeric: ['number', 'moneyinput'].includes(String(f.props?.component)),
    readOnly: Boolean(f.props?.readOnly),
  }));
}
export function amountView(block: DslBlockV3, locale: string) {
  const columns = amountColumns(block, locale);
  const mapping = amountMapping(block.props?.lineAmount, columns);
  return mapping ? { columns, mapping } : null;
}
