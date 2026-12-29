/** Presentation hints only. Never inspect row values, infer permissions or invent labels. */
export function fieldPresentation(field: {
  field?: string;
  component?: unknown;
  valueType?: unknown;
  dataType?: unknown;
  renderType?: unknown;
  dictCode?: unknown;
  refTarget?: unknown;
}) {
  if (field.field === 'created_at' || field.field === 'updated_at') return 'audit';
  if (field.refTarget) return 'relation';
  if (field.dictCode) return 'choice';
  const kind = String(field.renderType || field.valueType || field.component || field.dataType || '')
    .toLowerCase().replace(/^smart/, '').replace(/[-_]/g, '');
  if (/^(integer|int|long|float|double|decimal|currency|money|amount|number|percent|inputnumber|numberinput|moneyinput)$/.test(kind)) return 'numeric';
  if (/^(date|datetime|timestamp|datepicker|datetimepicker|time|daterange)$/.test(kind)) return 'date';
  if (/^(text|file|fileattachment|json|jsonb|jsoneditor|richtext|richtexteditor|textarea|markdown|attachment|upload|subtable)$/.test(kind)) return 'wide';
  if (/^(user|member|userpicker|organization|relation|reference)$/.test(kind)) return 'relation';
  if (/^(select|tag|enum|radio|multiselect)$/.test(kind)) return 'choice';
  return 'default';
}

export function defaultColumn<T extends Parameters<typeof fieldPresentation>[0] & { align?: unknown }>(column: T): T {
  return column.align == null && fieldPresentation(column) === 'numeric'
    ? { ...column, align: 'right' }
    : column;
}
