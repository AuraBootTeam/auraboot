import React, { useEffect, useRef, useState } from 'react';
import type { DslBlockV3, ModelFieldDefinition } from '../types';
import { createModelFieldBlock } from '../registry/createBlockTemplate';
import type { PageTemplate } from './pageTemplateRegistry';

type Slot = [string, string, string, string];
interface Scenario {
  id: string;
  name: string;
  english: string;
  slots: Slot[];
}
export const businessForms: Scenario[] = [
  {
    id: 'customer',
    name: '客户资料',
    english: 'Customer profile',
    slots: [
      ['code', '客户编码', 'Customer code', 'input'],
      ['name', '客户名称', 'Customer name', 'input'],
      ['contact', '联系人', 'Contact', 'input'],
      ['email', '电子邮箱', 'Email', 'input'],
    ],
  },
  {
    id: 'purchase',
    name: '采购申请',
    english: 'Purchase request',
    slots: [
      ['reference', '申请编号', 'Reference', 'input'],
      ['subject', '采购事由', 'Purpose', 'input'],
    ],
  },
  {
    id: 'expense',
    name: '费用报销',
    english: 'Expense claim',
    slots: [
      ['subject', '报销事由', 'Purpose', 'input'],
      ['amount', '报销金额', 'Amount', 'moneyinput'],
      ['receipt', '发票附件', 'Receipt', 'upload'],
    ],
  },
];
const text = (zh: string, en: string) => ({ 'zh-CN': zh, en });
const field = ([id, zh, en, component]: Slot, code: string, required: boolean): DslBlockV3 => ({
  id,
  field: code,
  blockType: 'field',
  layout: { span: component === 'upload' ? 12 : 6 },
  props: {
    label: text(zh, en),
    component,
    required,
    ...(component === 'upload' ? { accept: '.pdf,.png,.jpg,.jpeg', maxFiles: 1 } : {}),
  },
});
export function businessTemplate(
  scenario: Scenario,
  mapping: Record<string, string>,
  writable: ModelFieldDefinition[],
  locale: string,
): PageTemplate {
  const { id, name, english, slots } = scenario;
  return {
    id: 'studio_' + id,
    version: '1',
    kinds: ['form'],
    label: name,
    title: text(name, english),
    build: () => {
      const blocks: DslBlockV3[] = [];
      if (id === 'customer')
        blocks.push({
          id: 'extract',
          blockType: 'ai-fill-banner',
          title: text('智能填写', 'Smart fill'),
          layout: { span: 12 },
        });
      blocks.push({
        id: 'details',
        blockType: 'form-section',
        title: text(name, english),
        props: { columns: 2 },
        layout: { span: 12 },
        blocks: [
          ...slots.map((slot, index) => {
            const code = mapping[slot[0]];
            const required = writable.some((f) => f.code === code && f.required);
            return field(slot, code, required || id !== 'customer' || index < 2);
          }),
          ...writable
            .filter((f) => f.required && !Object.values(mapping).includes(f.code))
            .map((f) => createModelFieldBlock(f, 'field', new Set<string>(), locale)),
        ],
      });
      if (id === 'purchase')
        blocks.push({
          id: 'lines',
          blockType: 'repeater',
          title: text('采购明细', 'Items'),
          layout: { span: 12 },
          props: { lineAmount: { quantity: 'quantity', price: 'price' }, rows: [{}] },
          blocks: [
            field(['item', '物品名称', 'Item', 'input'], 'item', true),
            field(['quantity', '数量', 'Quantity', 'number'], 'quantity', true),
            field(['price', '单价', 'Unit price', 'number'], 'price', true),
          ],
        });
      blocks.push({
        id: 'actions',
        blockType: 'action-bar',
        region: 'footer',
        layout: { span: 12 },
        blocks: [
          {
            id: 'save',
            blockType: 'action',
            actionType: 'submit',
            props: { code: 'save', label: text('保存', 'Save'), primary: true, validateForm: true },
          },
        ],
      });
      return [{ id: 'form', blockType: 'form', blocks }];
    },
  };
}
export function TemplateBinding({
  scenario,
  fields,
  locale,
  onCancel,
  onApply,
}: {
  scenario: Scenario;
  fields: ModelFieldDefinition[];
  locale: string;
  onCancel: () => void;
  onApply: (template: PageTemplate) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const zh = locale.startsWith('zh');
  const writable = fields.filter((f) => !f.virtual && !f.extensionProps?.readOnly);
  const complete = scenario.slots.every(([key]) => writable.some((f) => f.code === mapping[key]));
  return (
    <dialog
      ref={ref}
      onCancel={onCancel}
      aria-labelledby="studio-template-heading"
      className="m-auto w-[440px] max-w-[94vw] rounded-xl p-6 text-slate-800 shadow-xl backdrop:bg-slate-950/30"
    >
      <h2 className="text-lg font-semibold" id="studio-template-heading">
        {zh ? scenario.name : scenario.english}
      </h2>
      <p className="my-3 text-sm text-slate-600">
        {zh
          ? '绑定当前模型的字段。应用后会替换现有布局，可撤销。'
          : 'Map the model fields. Applying replaces the layout and can be undone.'}
      </p>
      {scenario.slots.map(([key, cn, en, component]) => (
        <label key={key} className="mb-3 grid grid-cols-[100px_1fr] items-center gap-2 text-sm">
          {zh ? cn : en}
          <select
            className="min-w-0 rounded-md border border-slate-200 p-2"
            value={mapping[key] ?? ''}
            data-testid={'template-map-' + key}
            onChange={(e) => setMapping({ ...mapping, [key]: e.target.value })}
          >
            <option value="">{zh ? '选择字段' : 'Select a field'}</option>
            {writable
              .filter((f) => {
                const type = String(f.type ?? '').toLowerCase();
                if (component === 'upload')
                  return (
                    ['file', 'attachment', 'image'].includes(type) ||
                    ['fileattachment', 'upload'].includes(f.component ?? '')
                  );
                if (component === 'moneyinput')
                  return [
                    'integer',
                    'number',
                    'decimal',
                    'money',
                    'float',
                    'double',
                    'long',
                    'int',
                  ].includes(type);
                return !type || ['text', 'string', 'varchar', 'email', 'phone'].includes(type);
              })
              .map((f) => (
                <option
                  key={f.code}
                  value={f.code}
                  disabled={mapping[key] !== f.code && Object.values(mapping).includes(f.code)}
                >
                  {typeof f.label === 'string' ? f.label : (f.label?.[locale] ?? f.code)} ({f.code})
                </option>
              ))}
          </select>
        </label>
      ))}
      <p className="text-xs text-slate-500">
        {zh
          ? '仅列出类型匹配的可编辑字段。缺少字段时请先完善模型。'
          : 'Only compatible editable fields appear. Add missing fields to your model first.'}
      </p>
      {complete && writable.some((f) => f.required && !Object.values(mapping).includes(f.code)) && (
        <p className="mt-2 text-xs text-blue-700" data-testid="template-extra-required">
          {zh
            ? '将同时添加模型中未绑定的必填字段。'
            : 'Other required model fields will also be added.'}
        </p>
      )}
      <footer className="mt-5 flex justify-end gap-3">
        <button type="button" className="rounded-md border px-4 py-2" onClick={onCancel}>
          {zh ? '取消' : 'Cancel'}
        </button>
        <button
          type="button"
          className="rounded-md bg-blue-600 px-4 py-2 text-white disabled:opacity-40"
          data-testid="apply-business-form"
          disabled={!complete}
          onClick={() => onApply(businessTemplate(scenario, mapping, writable, locale))}
        >
          {zh ? '应用模板' : 'Apply'}
        </button>
      </footer>
    </dialog>
  );
}
