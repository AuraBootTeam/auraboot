import { useEffect, useState, useRef } from 'react';
import { useAuth } from '~/contexts/AuthContext';
import type { CellGridReport, Imprint, Page } from '../report';
import { type Edit } from './commands';
import { address, type Coordinates } from './coordinates';
import { buttonClass as button, inputClass as input, useLabel } from './GridSetup';

export function paperSize(page: Page) {
  const paper = page.paper;
  const [x, y] =
    paper.kind === 'custom'
      ? [paper.widthMm, paper.heightMm]
      : {
          A3: [297, 420],
          A4: [210, 297],
          A5: [148, 210],
          letter: [215.9, 279.4],
          legal: [215.9, 355.6],
        }[paper.size];
  const a = Math.min(x, y),
    b = Math.max(x, y);
  return page.orientation === 'portrait' ? [a, b] : [b, a];
}
export function calibrationStock(page: Page) {
  const paper = page.paper;
  return [
    paper.kind === 'custom' ? 'custom' : paper.size,
    page.orientation,
    ...paperSize(page),
  ].join(':');
}

export function updatePaper(patch: Partial<Page>): Edit {
  return (d) => {
    const before = calibrationStock(d.page);
    Object.assign(d.page, patch);
    const form = d.layout.imprint;
    if (form && before !== calibrationStock(d.page)) {
      form.dx = 0;
      form.dy = 0;
    }
  };
}

type Field = Imprint['fields'][number];
export function placementError(form: Imprint, page: Page) {
  const [w, h] = paperSize(page);
  for (const [i, f] of form.fields.entries()) {
    if (
      f.x + form.dx < 0 ||
      f.y + form.dy < 0 ||
      f.x + form.dx + f.width > w * 10 ||
      f.y + form.dy + f.height > h * 10
    )
      return 'bounds';
    if (
      form.fields
        .slice(0, i)
        .some(
          (p) =>
            p.x < f.x + f.width &&
            p.x + p.width > f.x &&
            p.y < f.y + f.height &&
            p.y + p.height > f.y,
        )
    )
      return 'overlap';
  }
}
type Profile = { name: string; dx: number; dy: number };
export function parseProfiles(raw: string | null): Profile[] {
  const list = JSON.parse(raw ?? '[]');
  if (!Array.isArray(list)) throw Error('PROFILE');
  return list
    .filter(
      (p) =>
        p &&
        typeof p.name === 'string' &&
        p.name.length <= 40 &&
        [p.dx, p.dy].every((n) => Number.isInteger(n) && Math.abs(n) <= 200),
    )
    .slice(0, 20);
}
function Calibration({
  form,
  page,
  update,
}: {
  form: Imprint;
  page: Page;
  update: (f: (v: Imprint) => void) => void;
}) {
  const t = useLabel(),
    { user, impersonation } = useAuth(),
    owner = user?.pid ?? user?.id;
  const key =
    user?.tenantId && owner && !impersonation
      ? 'report.print.' + JSON.stringify([user.tenantId, owner, calibrationStock(page)])
      : '';
  const [profiles, set] = useState<Profile[]>([]),
    [name, rename] = useState(''),
    [failed, fail] = useState(false);
  useEffect(() => {
    rename('');
    set([]);
    fail(false);
    if (key)
      try {
        set(parseProfiles(localStorage.getItem(key)));
      } catch {
        fail(true);
      }
  }, [key]);
  if (!key) return null;
  const save = (list: Profile[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(list));
      set(list);
      fail(false);
    } catch {
      fail(true);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label>
        {t('本机校准方案', 'Local calibration')} · {paperSize(page).join(' × ')} mm
        <input
          className={input + ' w-28'}
          maxLength={40}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      <button
        className={button}
        disabled={
          !name.trim() || profiles.length >= 20 || profiles.some((p) => p.name === name.trim())
        }
        onClick={() => {
          save([...profiles, { name: name.trim(), dx: form.dx, dy: form.dy }]);
          rename('');
        }}
      >
        {t('保存校准', 'Save calibration')}
      </button>
      {profiles.map((p) => (
        <div key={p.name} className="flex">
          <button
            className={button}
            disabled={!!placementError({ ...form, dx: p.dx, dy: p.dy }, page)}
            onClick={() =>
              update((f) => {
                f.dx = p.dx;
                f.dy = p.dy;
              })
            }
          >
            {p.name} · {p.dx / 10}, {p.dy / 10} mm
          </button>
          <button
            className={button}
            aria-label={t('删除方案 ', 'Delete profile ') + p.name}
            onClick={() => save(profiles.filter((v) => v !== p))}
          >
            ×
          </button>
        </div>
      ))}
      {failed && <span role="alert">{t('本机方案存储不可用', 'Local storage unavailable')}</span>}
    </div>
  );
}
export function ImprintEditor({
  doc,
  idx,
  run,
}: {
  doc: CellGridReport;
  idx: Coordinates;
  run: (edit: Edit) => void;
}) {
  const t = useLabel(),
    form = doc.layout.imprint,
    [w, h] = paperSize(doc.page);
  const [expanded, toggle] = useState(false);
  const [active, choose] = useState(''),
    [target, select] = useState(''),
    [invalid, warn] = useState(false);
  const [preview, show] = useState<Field>();
  const drag = useRef<{ x: number; y: number; initial: Field; ratio: number } | null>(null);
  const upload = useRef(0);
  useEffect(
    () => () => {
      upload.current++;
    },
    [doc],
  );
  const sheet = useRef<HTMLDivElement>(null);
  const update = (edit: (f: Imprint) => void) => run((d) => edit(d.layout.imprint!));
  const field = form?.fields.find((f) => f.cell === active) ?? form?.fields[0];
  const eligible = doc.layout.cells.filter(
    (c) => !form?.fields.some((f) => f.cell === c.id) && c.content.kind !== 'subreport',
  );
  const source = eligible.find((c) => c.id === target) ?? eligible[0];
  const problem = form && placementError(form, doc.page);
  function number(
    label: string,
    value: number,
    lo: number,
    hi: number,
    change: (n: number) => void,
  ) {
    return (
      <label className="grid gap-1 text-xs">
        {label}
        <input
          className={input + ' w-24'}
          type="number"
          defaultValue={value / 10}
          key={label + value}
          min={lo / 10}
          max={hi / 10}
          step=".1"
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            const n = Math.round(e.target.valueAsNumber * 10);
            if (!Number.isFinite(n) || n < lo || n > hi) {
              e.target.value = String(value / 10);
              return;
            }
            if (n !== value) change(n);
          }}
        />
      </label>
    );
  }
  return (
    <div className="rounded-md border bg-slate-50 p-3 text-sm" data-testid="imprint">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
        className="cursor-pointer font-semibold"
      >
        {t('套打与校准', 'Form printing and calibration')}
        {form ? ' · ' + form.fields.length : ''}
      </button>
      {expanded && (
        <>
          <p className="my-2 text-xs text-slate-600">
            {t(
              '单页表单。选择唯一值格，在纸面拖动定位。坐标以纸张左上角为原点，单位毫米。PDF 按原始大小打印，Excel 保留原表格。切换纸型或方向会归零偏移，请重新应用对应校准方案。',
              'Single page. Drag unique values into position in millimetres from top left. Print PDF at actual size. Excel keeps the grid. Reapply calibration after changing paper or orientation.',
            )}
          </p>
          {!form ? (
            <button
              className={button}
              onClick={() =>
                run((d) => {
                  d.layout.imprint = { fields: [], dx: 0, dy: 0, printImage: false };
                })
              }
            >
              {t('启用套打', 'Enable form printing')}
            </button>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <label className="grid gap-1 text-xs">
                  {t('导入底图 PNG', 'Load PNG background')}
                  <input
                    type="file"
                    accept="image/png"
                    className="max-w-56"
                    onChange={async (e) => {
                      const generation = ++upload.current;
                      const file = e.target.files?.[0];
                      if (!file) return;
                      e.target.value = '';
                      if (file.size > 393216 || file.type !== 'image/png') {
                        warn(true);
                        return;
                      }
                      const reader = new FileReader();
                      reader.onerror = () => warn(true);
                      reader.onload = () => {
                        const src = String(reader.result);
                        const png = src.split(',')[1];
                        if (!png?.startsWith('iVBORw0KGgo')) {
                          warn(true);
                          return;
                        }
                        const image = new Image();
                        image.onerror = () => warn(true);
                        image.onload = () => {
                          if (generation !== upload.current) return;
                          if (image.width * image.height > 8000000) {
                            warn(true);
                            return;
                          }
                          warn(false);
                          update((f) => {
                            f.png = png;
                          });
                        };
                        image.src = src;
                      };
                      reader.readAsDataURL(file);
                    }}
                  />
                </label>
                {form.png && (
                  <>
                    <button
                      className={button}
                      onClick={() =>
                        update((f) => {
                          delete f.png;
                          f.printImage = false;
                        })
                      }
                    >
                      {t('移除底图', 'Remove background')}
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={form.printImage}
                        onChange={(e) =>
                          update((f) => {
                            f.printImage = e.target.checked;
                          })
                        }
                      />{' '}
                      {t('PDF 印底图', 'Include background in PDF')}
                    </label>
                  </>
                )}
                <Calibration
                  key={calibrationStock(doc.page)}
                  form={form}
                  page={doc.page}
                  update={update}
                />
                {number(t('水平校准', 'Horizontal offset'), form.dx, -200, 200, (n) =>
                  update((f) => {
                    f.dx = n;
                  }),
                )}
                {number(t('垂直校准', 'Vertical offset'), form.dy, -200, 200, (n) =>
                  update((f) => {
                    f.dy = n;
                  }),
                )}
                <button
                  className={button}
                  onClick={() =>
                    update((f) => {
                      f.dx = f.dy = 0;
                    })
                  }
                >
                  {t('校准归零', 'Reset offsets')}
                </button>
                <button
                  className={button}
                  onClick={() =>
                    run((d) => {
                      delete d.layout.imprint;
                    })
                  }
                >
                  {t('关闭并清除套打', 'Clear form settings')}
                </button>
              </div>
              {invalid && (
                <p role="alert">
                  {t(
                    '请选择不超过 384 KiB、800 万像素的 PNG。',
                    'Use a PNG up to 384 KiB and 8 megapixels.',
                  )}
                </p>
              )}
              <div className="my-3 flex flex-wrap items-end gap-2">
                <select
                  aria-label={t('套打来源格', 'Form cell')}
                  value={source?.id ?? ''}
                  className={input}
                  onChange={(e) => select(e.target.value)}
                >
                  {eligible.map((c) => (
                    <option key={c.id} value={c.id}>
                      {address(idx.point(c.id))}{' '}
                      {c.content.kind === 'text' ? c.content.text.slice(0, 18) : ''}
                    </option>
                  ))}
                </select>
                <button
                  className={button}
                  disabled={!source || form.fields.length >= 128}
                  onClick={() => {
                    choose(source.id);
                    update((f) => {
                      f.fields.push({
                        cell: source.id,
                        x: 100,
                        y: 100 + f.fields.length * 140,
                        width: Math.min(500, Math.round(w * 10) - 100),
                        height: 120,
                      });
                    });
                  }}
                >
                  {t('放置字段', 'Place field')}
                </button>
                {field && (
                  <>
                    <strong>{address(idx.point(field.cell))}</strong>
                    {(['x', 'y', 'width', 'height'] as const).map((k, i) => (
                      <span key={field.cell + k}>
                        {number(
                          [
                            t('左距', 'Left'),
                            t('顶距', 'Top'),
                            t('框宽', 'Box width'),
                            t('框高', 'Box height'),
                          ][i],
                          field[k],
                          i < 2 ? 0 : 40,
                          20000,
                          (n) =>
                            update((f) => {
                              f.fields.find((x) => x.cell === field.cell)![k] = n;
                            }),
                        )}
                      </span>
                    ))}
                    <button
                      className={button}
                      onClick={() =>
                        update((f) => {
                          f.fields = f.fields.filter((x) => x.cell !== field.cell);
                        })
                      }
                    >
                      {t('移除字段', 'Remove field')}
                    </button>
                  </>
                )}
              </div>
              {problem && (
                <p role="alert" className="text-red-700">
                  {problem === 'bounds'
                    ? t('字段超出纸面，请调整位置或偏移。', 'Field outside paper.')
                    : t('字段重叠，请调整位置。', 'Fields overlap.')}
                </p>
              )}
              <div className="max-h-96 overflow-auto border bg-slate-200 p-2">
                <div
                  ref={sheet}
                  className="relative mx-auto max-w-full bg-white shadow"
                  style={{
                    width: w * 3,
                    aspectRatio: w + '/' + h,
                    backgroundSize: '100% 100%',
                    backgroundImage: form.png
                      ? 'url(data:image/png;base64,' + form.png + ')'
                      : 'none',
                  }}
                >
                  {form.fields.map((orig) => {
                    const f = preview?.cell === orig.cell ? preview : orig;
                    const cell = idx.get(idx.point(f.cell))!;
                    return (
                      <button
                        type="button"
                        key={f.cell}
                        data-imprint={address(idx.point(f.cell))}
                        className="absolute cursor-move touch-none overflow-hidden border border-blue-600 bg-blue-100/70 text-xs aria-pressed:ring-2"
                        aria-pressed={field?.cell === f.cell}
                        style={{
                          left: ((f.x + form.dx) / w) * 10 + '%',
                          top: ((f.y + form.dy) / h) * 10 + '%',
                          width: (f.width / w) * 10 + '%',
                          height: (f.height / h) * 10 + '%',
                        }}
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          choose(f.cell);
                          drag.current = {
                            initial: orig,
                            x: e.clientX,
                            y: e.clientY,
                            ratio: (w * 10) / sheet.current!.getBoundingClientRect().width,
                          };
                        }}
                        onPointerMove={(e) => {
                          const d = drag.current;
                          if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                          show({
                            ...orig,
                            x: Math.max(
                              0,
                              Math.min(
                                Math.round(w * 10) - orig.width - form.dx,
                                Math.round(d.initial.x + (e.clientX - d.x) * d.ratio),
                              ),
                            ),
                            y: Math.max(
                              0,
                              Math.min(
                                Math.round(h * 10) - orig.height - form.dy,
                                Math.round(d.initial.y + (e.clientY - d.y) * d.ratio),
                              ),
                            ),
                          });
                        }}
                        onPointerCancel={() => {
                          drag.current = null;
                          show(undefined);
                        }}
                        onPointerUp={() => {
                          if (preview)
                            update((d) => {
                              Object.assign(
                                d.fields.find((x) => x.cell === preview.cell)!,
                                preview,
                              );
                            });
                          drag.current = null;
                          show(undefined);
                        }}
                      >
                        {address(idx.point(f.cell))}{' '}
                        {cell.content.kind === 'text' ? cell.content.text : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
