import { useEffect, useRef, useState } from 'react';
import { reportDesignerService } from '../services/reportDesignerService';
import { uid } from './grid/commands';
import { buttonClass as btn, inputClass as input, useLabel } from './grid/GridSetup';
import type { ReportDocument } from './report';

type Source = Awaited<ReturnType<typeof reportDesignerService.loadByPid>>;

export function reuse(
  target: ReportDocument,
  source: ReportDocument,
  from: number,
  to: number,
  styleId: string,
  destination: string,
) {
  const next = structuredClone(target);
  if (styleId) {
    const value = source.styles.find((s) => s.id === styleId);
    const at = next.styles.findIndex((s) => s.id === destination);
    if (!value || at < 0) throw Error('STYLE');
    next.styles[at] = { ...value, id: destination };
    return next;
  }
  if (
    next.layout.kind !== 'block' ||
    source.layout.kind !== 'block' ||
    from < 1 ||
    to < from ||
    to > source.layout.blocks.length ||
    ![from, to].every(Number.isInteger)
  )
    throw Error('SECTION');
  const blocks = structuredClone(source.layout.blocks.slice(from - 1, to));
  const styles = new Map<string, string>();
  function remap(item: { style?: string }) {
    if (!item.style) return;
    const prior = item.style;
    if (!styles.has(prior)) {
      const sourceStyle = source.styles.find((s) => s.id === prior);
      if (!sourceStyle) throw Error('STYLE');
      const id = uid();
      styles.set(prior, id);
      next.styles.push({ ...sourceStyle, id });
    }
    item.style = styles.get(prior)!;
  }
  for (const b of blocks) {
    b.id = uid();
    if ('drill' in b) delete b.drill;
    if ('dataset' in b) {
      const ds = next.datasets.find((x) => x.id === b.dataset);
      const original = source.datasets.find((x) => x.id === b.dataset);
      if (
        !ds ||
        !original ||
        original.fields.some((f) => !ds.fields.some((x) => x.id === f.id && x.type === f.type)) ||
        source.measures
          .filter((m) => m.dataset === b.dataset)
          .some((m) => !next.measures.some((x) => JSON.stringify(x) === JSON.stringify(m)))
      )
        throw Error('BINDING');
    }
    if (b.kind === 'barcode' && b.value.kind !== 'literal') throw Error('PARAMETER');
    if ('style' in b) remap(b);
    if (b.kind === 'richText') b.runs.forEach(remap);
    if (b.kind === 'table') b.columns.forEach(remap);
  }
  next.layout.blocks.push(...blocks);
  return next;
}

export function TeamSections({
  doc,
  disabled,
  apply,
}: {
  doc: ReportDocument;
  disabled: boolean;
  apply: (d: ReportDocument) => void;
}) {
  const t = useLabel();
  const [url, inputUrl] = useState(''),
    [source, select] = useState<Source>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  const [first, start] = useState(1),
    [last, end] = useState(1),
    [style, choose] = useState(''),
    [destination, replace] = useState('');
  const section =
    source?.dsl.layout.kind === 'block' && doc.layout.kind === 'block'
      ? source.dsl.layout.blocks
      : undefined;
  const generation = useRef(0);
  useEffect(() => {
    generation.current = generation.current + 1;
    const next = generation.current + 1;
    return () => {
      generation.current = next;
    };
  }, [doc, disabled]);
  async function load(confirm: boolean) {
    const version = generation.current;
    wait(true);
    fail(false);
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.origin !== window.location.origin) throw Error();
      const match = /^\/report-designer\/([^/]+)\/?$/.exec(parsed.pathname);
      if (!match) throw Error();
      const fresh = await reportDesignerService.loadByPid(decodeURIComponent(match[1]));
      if (version !== generation.current || !fresh.version) throw Error();
      if (!confirm) {
        select(fresh);
        choose(
          doc.layout.kind === 'block' && fresh.dsl.layout.kind === 'block'
            ? ''
            : (fresh.dsl.styles[0]?.id ?? ''),
        );
        replace(doc.styles[0]?.id ?? '');
        start(1);
        end(1);
        return;
      }
      if (source?.pid !== fresh.pid || source.version !== fresh.version) throw Error();
      apply(reuse(doc, fresh.dsl, first, last, style, destination));
    } catch {
      fail(true);
      select(undefined);
    } finally {
      wait(false);
    }
  }
  return (
    <details data-testid="team-sections" className="rounded border bg-white p-2">
      <summary className="cursor-pointer font-medium">
        {t('复用团队样式与章节', 'Reuse styles and sections')}
      </summary>
      <fieldset disabled={busy || disabled} className="mt-2 flex flex-wrap items-center gap-2">
        <input
          className={input + ' grow'}
          value={url}
          aria-label={t('源报表设计链接', 'Source designer link')}
          placeholder={t('粘贴有权查看的设计链接', 'Paste an accessible report designer link')}
          onChange={(e) => {
            inputUrl(e.target.value);
            select(undefined);
            fail(false);
          }}
        />
        <button
          type="button"
          className={btn}
          disabled={!url.trim()}
          onClick={() => void load(false)}
        >
          {t('检查来源', 'Check source')}
        </button>
        {source && (
          <>
            <p className="basis-full">
              {source.dsl.title} · v{source.version}
            </p>
            <label>
              {t('复用内容', 'Reuse')}{' '}
              <select className={input} value={style} onChange={(e) => choose(e.target.value)}>
                {section && <option value="">{t('追加区块章节', 'Append section')}</option>}
                {source.dsl.styles.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id}
                  </option>
                ))}
              </select>
            </label>
            {style ? (
              <label>
                {t('替换目标样式', 'Replace style')}{' '}
                <select
                  className={input}
                  value={destination}
                  onChange={(e) => replace(e.target.value)}
                >
                  {doc.styles.map((s) => (
                    <option key={s.id}>{s.id}</option>
                  ))}
                </select>
              </label>
            ) : (
              section && (
                <>
                  {[true, false].map((isStart) => (
                    <label key={String(isStart)}>
                      {isStart ? t('起始区块', 'First block') : t('结束区块', 'Last block')}{' '}
                      <select
                        className={input}
                        value={isStart ? first : last}
                        onChange={(e) => (isStart ? start : end)(Number(e.target.value))}
                      >
                        {section.map((s, i) => (
                          <option key={s.id} value={i + 1}>
                            {i + 1} · {('title' in s && s.title) || s.kind}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <small>
                    {t(
                      '使用本报表数据，不复制原下钻动作。',
                      'Uses local data and omits source drill actions.',
                    )}
                  </small>
                </>
              )
            )}
            <button
              type="button"
              className={btn}
              disabled={style ? !destination : !section || last < first}
              onClick={() => void load(true)}
            >
              {t('重新核验并应用', 'Recheck and apply')}
            </button>
          </>
        )}
        {error && (
          <p role="alert">
            {t(
              '请检查源报表链接、版本、权限和字段是否匹配。',
              'Check source link, revision, permissions and field bindings.',
            )}
          </p>
        )}
      </fieldset>
    </details>
  );
}
