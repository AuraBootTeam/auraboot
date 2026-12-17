import { newBlockReport } from '../blockCommands';
import { useState } from 'react';
import { useSmartText } from '~/utils/i18n';
import { useMetaModels, useModelFields } from '~/shared/designer/datasource/useMetaModels';
import type { ReportDocument, CellGridReport, Field } from '../report';
import { blank } from './commands';

export const inputClass =
  'min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm disabled:bg-slate-100';
export const buttonClass =
  'rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-sm hover:border-blue-400 hover:text-blue-700 disabled:opacity-40';
export function useLabel() {
  const t = useSmartText();
  return (zh: string, en: string) => t({ zh, en });
}

function infer(type: string): Field['type'] {
  if (/decimal|numeric|money|double|float|currency|number/i.test(type)) return 'decimal';
  if (/int|long/i.test(type)) return 'integer';
  if (/date/i.test(type)) return 'date';
  if (/bool/i.test(type)) return 'boolean';
  return 'string';
}

export function GridSetup({ create }: { create: (doc: ReportDocument) => void }) {
  const t = useLabel();
  const [open, setOpen] = useState<'grid' | 'block'>();
  return open ? (
    <section className="rounded-xl border bg-white p-5">
      <h2 className="mb-3 font-semibold">
        {open === 'block'
          ? t('区块数据源', 'Block data source')
          : t('新建自由报表', 'New free-form report')}
      </h2>
      <ModelSetup
        create={(d) => create(open === 'block' ? newBlockReport(d) : d)}
        cancel={() => setOpen(undefined)}
      />
    </section>
  ) : (
    <div className="flex gap-2">
      <button type="button" className={buttonClass} onClick={() => setOpen('block')}>
        {t('新建区块报表', 'New block report')}
      </button>
      <button type="button" className={buttonClass} onClick={() => setOpen('grid')}>
        {t('新建空白表格', 'New blank grid')}
      </button>
    </div>
  );
}

export function ModelSetup({
  initialModel,
  datasetIds,
  create,
  cancel,
}: {
  create: (doc: CellGridReport) => void;
  datasetIds?: string[];
  initialModel?: string;
  cancel: () => void;
}) {
  const t = useLabel();
  const { models, isLoading } = useMetaModels();
  const [model, setModel] = useState(initialModel ?? '');
  const [title, setTitle] = useState('');
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-1">
          {datasetIds ? t('数据集编码', 'Dataset code') : t('报表标题', 'Report title')}
          <input
            className={inputClass}
            value={title}
            maxLength={datasetIds ? 64 : 128}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="grid gap-1">
          {t('业务模型', 'Business model')}
          <select
            className={inputClass}
            disabled={isLoading}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">
              {isLoading ? t('加载中…', 'Loading…') : t('选择模型', 'Choose model')}
            </option>
            {models.map((m) => (
              <option value={m.code} key={m.pid}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {datasetIds &&
      title &&
      (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(title) || datasetIds.includes(title)) ? (
        <p role="alert">
          {t(
            '请输入未使用的字母开头编码，可含数字和下划线',
            'Use a unique code starting with a letter',
          )}
        </p>
      ) : (
        model && (
          <Projection
            adding={!!datasetIds}
            model={model}
            key={model}
            title={title.trim()}
            create={create}
          />
        )
      )}
      <button className={buttonClass} onClick={cancel}>
        {t('取消', 'Cancel')}
      </button>
    </div>
  );
}

function Projection({
  adding,
  model,
  title,
  create,
}: {
  adding: boolean;
  model: string;
  title: string;
  create: (d: CellGridReport) => void;
}) {
  const { fields, isLoading, error } = useModelFields(model);
  const t = useLabel();
  const [selected, setSelected] = useState<Record<string, Field>>({});
  const [filter, setFilter] = useState('');
  const [value, setValue] = useState('');
  const [keys, setKeys] = useState<string[]>([]);
  const update = (f: Field, enabled = true) => {
    const next = { ...selected };
    if (enabled) next[f.id] = f;
    else {
      delete next[f.id];
      if (filter === f.id) {
        setFilter('');
        setValue('');
      }
      setKeys(keys.filter((id) => id !== f.id));
    }
    setSelected(next);
  };
  if (isLoading) return <p role="status">{t('读取字段…', 'Loading fields…')}</p>;
  if (error || !fields.length)
    return (
      <p role="alert">
        {t(
          '没有可用字段，请核对模型和读取权限。',
          'No fields available. Check the model and read access.',
        )}
      </p>
    );
  return (
    <div className="space-y-3">
      <p className="text-slate-600">
        {t(
          '选择报表字段，并标出能唯一确定一条记录的非空字段组合。',
          'Select fields and mark the non-null combination that uniquely identifies each record.',
        )}
      </p>
      <div className="max-h-64 divide-y overflow-auto rounded-md border">
        {fields
          .filter((f) => /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(f.code))
          .map((f) => {
            const chosen = Object.hasOwn(selected, f.code);
            const key = keys.includes(f.code);
            const field: Field = chosen
              ? selected[f.code]
              : { id: f.code, label: f.name, type: infer(f.fieldType), nullable: true };
            return (
              <div
                className="grid grid-cols-[1fr_8rem_7rem] items-center gap-3 px-3 py-1.5"
                key={f.code}
              >
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    value={f.code}
                    checked={chosen}
                    onChange={(e) => update(field, e.target.checked)}
                  />
                  {field.label}
                </label>
                <select
                  aria-label={field.label + t('类型', ' type')}
                  className={inputClass}
                  disabled={!chosen}
                  value={field.type}
                  onChange={(e) => update({ ...field, type: e.target.value as Field['type'] })}
                >
                  {Object.entries({
                    string: t('文本', 'Text'),
                    decimal: t('小数', 'Decimal'),
                    integer: t('整数', 'Integer'),
                    date: t('日期', 'Date'),
                    boolean: t('布尔', 'Boolean'),
                  }).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    aria-label={field.label + t('唯一键', ' key')}
                    disabled={!chosen}
                    checked={key}
                    onChange={() =>
                      setKeys(key ? keys.filter((id) => id !== f.code) : [...keys, f.code])
                    }
                  />
                  {t('唯一键', 'Key')}
                </label>
              </div>
            );
          })}
      </div>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2">
          {t('筛选字段', 'Filter field')}
          <select
            className={inputClass}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setValue('');
            }}
          >
            <option value="">{t('不筛选', 'All records')}</option>
            {Object.values(selected)
              .filter((f) => f.type === 'string')
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
        </label>
        {filter && (
          <label className="flex items-center gap-2">
            {t('等于', 'Equals')}
            <input
              className={inputClass}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
      </div>
      <button
        className="rounded-md bg-blue-700 px-4 py-2 text-white disabled:opacity-40"
        disabled={
          (!!filter && !value) ||
          !keys.length ||
          !title ||
          keys.length > 64 ||
          Object.keys(selected).length > 256
        }
        onClick={() =>
          create(
            blank(title, {
              id: 'main',
              source: { kind: 'model', modelCode: model },
              grain: keys,
              fields: Object.values(selected).map((f) => ({
                ...f,
                nullable: !keys.includes(f.id),
              })),
              filters: filter
                ? [
                    {
                      field: filter,
                      operator: 'eq',
                      value: { kind: 'literal', value },
                      missing: 'reject',
                    },
                  ]
                : [],
              orderBy: [],
            }),
          )
        }
      >
        {adding ? t('添加数据集', 'Add dataset') : t('开始设计', 'Start designing')}
      </button>
    </div>
  );
}
