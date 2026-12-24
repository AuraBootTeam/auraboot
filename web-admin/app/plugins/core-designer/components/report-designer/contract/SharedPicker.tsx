import { TemplateMarket } from './TemplateMarket';
import type { Dataset, ReportDocument } from './report';
import { useState } from 'react';
import { api, shared, compatible, type Inspection, type Revision } from './catalog';
import { request } from '../services/reportDesignerService';
import { inputClass, buttonClass, useLabel } from './grid/GridSetup';
export function SharedPicker({
  choose,
  exploreOnly = false,
  append = false,
  actionLabel,
  create,
}: {
  exploreOnly?: boolean;
  append?: boolean;
  actionLabel?: string;
  create?: (doc: ReportDocument) => void;
  choose: (v: Revision, r: Inspection, grid: boolean) => void;
}) {
  const base = exploreOnly ? api + '/explore' : api;
  const t = useLabel();
  const [list, set] = useState<Revision[]>();
  const [entry, select] = useState<Revision>();
  const [busy, lock] = useState(false);
  const [message, error] = useState('');
  async function run(fn: () => Promise<void>) {
    lock(true);
    error('');
    try {
      await fn();
    } catch {
      error(
        t(
          '数据集不可用，请检查版本、源定义和读取权限。',
          'Check version, sources and read access.',
        ),
      );
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset className="flex flex-wrap items-center gap-2" disabled={busy}>
      <button
        className={buttonClass}
        onClick={() =>
          run(async () => {
            select(undefined);
            set(await request<Revision[]>(base + '/published'));
          })
        }
      >
        {t('引用共享数据集', 'Use shared dataset')}
      </button>
      {list && (
        <select
          className={inputClass}
          aria-label={t('共享数据集', 'Shared dataset')}
          value={entry?.code ?? ''}
          onChange={(e) => {
            const code = e.target.value;
            select(list.find((item) => item.code === code));
          }}
        >
          <option value="">{t('选择已发布数据集', 'Choose publication')}</option>
          {list
            .filter((x) => x.action !== 'WITHDRAW')
            .map((x) => (
              <option key={x.code} value={x.code}>
                {x.title} · {x.code}
              </option>
            ))}
        </select>
      )}
      {entry && (
        <>
          <span>v{entry.revision}</span>
          {create && (
            <TemplateMarket key={entry.code + ':' + entry.revision} entry={entry} create={create} />
          )}
          {(append ? [false] : [false, true]).map((grid) => (
            <button
              key={String(grid)}
              className={buttonClass}
              onClick={() =>
                run(async () => {
                  const result = await request<Inspection>(
                    base + '/' + entry.code + '/' + entry.revision + '/check',
                  );
                  if (result.issues.length) throw Error();
                  choose(entry, result, grid);
                })
              }
            >
              {append
                ? (actionLabel ?? t('追加到当前报表', 'Append to report'))
                : grid
                  ? t('生成自由表格', 'Create CellGrid')
                  : t('生成区块报表', 'Create Block')}
            </button>
          ))}
        </>
      )}
      {busy && <span role="status">{t('校验中…', 'Validating…')}</span>}
      {message && <span role="alert">{message}</span>}
    </fieldset>
  );
}

export function UpgradeBinding({
  dataset,
  apply,
}: {
  dataset: Dataset;
  apply: (d: Dataset) => void;
}) {
  const t = useLabel();
  const [candidate, select] = useState<Dataset>();
  const [note, message] = useState('');
  const [busy, lock] = useState(false);
  const source = dataset.source;
  if (source.kind !== 'shared') return null;
  async function checkVersion(code: string, revision: number) {
    lock(true);
    message('');
    select(undefined);
    try {
      const release = (await request<Revision[]>(api + '/published')).find((x) => x.code === code);
      if (!release) throw Error();
      if (release.revision === revision) return message(t('已是当前发布版本', 'Already current'));
      const next = await request<Inspection>(api + '/' + code + '/' + release.revision + '/check');
      if (!compatible(dataset, next)) {
        const affected = dataset.fields.filter(
          (field) =>
            !next.fields.some(
              (n) => n.id === field.id && n.type === field.type && n.nullable === field.nullable,
            ),
        );
        if (affected.length)
          return message(
            t('字段已变更，请重新绑定', 'Rebind changed fields') +
              ' · ' +
              affected.map((f) => f.label).join(', '),
          );
        return message(
          t(
            '字段、粒度或质量检查不兼容，请重新绑定。',
            'Check columns, grain and quality before rebinding.',
          ),
        );
      }
      select(shared(release, next, dataset.id));
    } catch {
      message(t('版本不可用或无读取权限', 'Version unavailable or access denied'));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span>
        {t('固定共享版本', 'Pinned dataset')} · {source.code} v{source.version}
      </span>
      <button
        className={buttonClass}
        disabled={busy}
        onClick={() => checkVersion(source.code, source.version)}
      >
        {t('检查新版本', 'Check version')}
      </button>
      {candidate?.source.kind === 'shared' && (
        <button
          className={buttonClass}
          onClick={() => apply({ ...dataset, fields: candidate.fields, source: candidate.source })}
        >
          {t('升级到', 'Upgrade to')} v{candidate.source.version}
        </button>
      )}
      {note && <span role="status">{note}</span>}
    </div>
  );
}
