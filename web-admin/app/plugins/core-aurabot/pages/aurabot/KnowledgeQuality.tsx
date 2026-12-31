import { useEffect, useState } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import { get, post } from '~/shared/services/http-client';
import type { components } from '~/generated/internal-api/schema';

type Schema = components['schemas'];
type Version = Schema['VocabularyVersion'];
type Run = Schema['EvaluationRun'];
type Item = Required<Schema['EvaluationCase']>;
type Entry = { term: string; aliases: string };
const vocabulary = '/api/admin/knowledge-terms';
const field =
  'min-w-0 rounded-md border border-gray-300 bg-transparent px-3 py-2 text-sm dark:border-gray-600';
const button =
  'rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50 hover:bg-gray-50 dark:hover:bg-gray-800';
const primary =
  'rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-blue-700';
const panel = 'space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700';
const blank = () => ({ question: '', expected: '', candidate: '' });
function useLabel() {
  const { locale = 'en-US' } = useI18n();
  return (zh: string, en: string) => (locale.startsWith('zh') ? zh : en);
}

export function parseTerms(rows: Entry[]) {
  const entries: Record<string, string[]> = Object.create(null);
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.term.trim();
    const aliases = row.aliases
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!key && !aliases.length) continue;
    for (const term of [key, ...aliases]) {
      if (!/^[\p{L}\p{N} _-]{2,40}$/u.test(term) || seen.has(term.toLowerCase())) return null;
      seen.add(term.toLowerCase());
    }
    if (aliases.length > 16) return null;
    entries[key] = aliases;
  }
  return Object.keys(entries).length > 256 ? null : entries;
}

export function VocabularyTab() {
  const l = useLabel();
  const [versions, setVersions] = useState<Version[]>();
  const [rows, setRows] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState(false);
  function load(v?: Version) {
    const list = Object.entries(v?.entries ?? {}).map(([term, words]) => ({
      term,
      aliases: words.join(', '),
    }));
    setRows(list.length ? list : [{ term: '', aliases: '' }]);
    setSaved(false);
    setConfirm(false);
  }
  useEffect(() => {
    let active = true;
    get<Version[]>(vocabulary)
      .then((res) => {
        if (active) {
          setVersions(res.data ?? []);
          load(res.data?.[0]);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const revision = versions?.[0]?.revision ?? 0;
  const entries = parseTerms(rows);
  function change(next: Entry[]) {
    setRows(next);
    setSaved(false);
    setConfirm(false);
  }
  async function publish() {
    if (!entries || !versions) return;
    setBusy(true);
    setError(false);
    try {
      const payload: Schema['VocabularyPublication'] = { expectedRevision: revision, entries };
      const res = await post<Version>(vocabulary, payload);
      if (!res.data?.revision) throw new Error();
      setVersions([res.data, ...versions].slice(0, 20));
      load(res.data);
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  if (!versions)
    return (
      <p role="status">
        {error
          ? l(
              '无法读取词库，请检查租户管理员及知识库管理权限。',
              'Check tenant admin and knowledge management access.',
            )
          : l('读取中…', 'Loading…')}
      </p>
    );
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h2 className="text-lg font-semibold">
        {l('租户行业词库', 'Tenant vocabulary')} · v{revision}
      </h2>
      <p className="text-sm text-gray-500">
        {l(
          '发布后影响本租户全部知识库，无需重建索引。别名用逗号分隔。留空别名会禁用同名默认概念，删除整行可恢复默认。',
          'Publishing affects all knowledge bases in this tenant. Separate aliases with commas. An empty alias list disables a default concept. Remove the row to restore defaults.',
        )}
      </p>
      <div className="grid gap-5 lg:grid-cols-[1fr_15rem]">
        <fieldset disabled={busy} className={panel + ' min-w-0'}>
          {rows.map((row, i) => (
            <div key={i} className="grid items-end gap-3 sm:grid-cols-[1fr_2fr_auto]">
              <label className="text-sm">
                {l('标准词', 'Concept')} {i + 1}
                <input
                  className={field + ' mt-1 w-full'}
                  value={row.term}
                  onChange={(e) =>
                    change(rows.map((v, j) => (j === i ? { ...v, term: e.target.value } : v)))
                  }
                />
              </label>
              <label className="text-sm">
                {l('别名', 'Aliases')} {i + 1}
                <input
                  className={field + ' mt-1 w-full'}
                  value={row.aliases}
                  onChange={(e) =>
                    change(rows.map((v, j) => (j === i ? { ...v, aliases: e.target.value } : v)))
                  }
                />
              </label>
              <button className={button} onClick={() => change(rows.filter((_, j) => j !== i))}>
                {l('删除', 'Remove')}
              </button>
            </div>
          ))}
          {!entries && (
            <p role="alert">
              {l(
                '请检查重复词、空标准词及长度。每词 2–40 字符，每组最多 16 个别名。',
                'Check duplicates and length. Use 2–40 characters and up to 16 aliases per group.',
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <button className={button} onClick={() => change([...rows, { term: '', aliases: '' }])}>
              {l('添加概念', 'Add concept')}
            </button>
            <button
              className={primary}
              disabled={!entries || confirm}
              onClick={() => setConfirm(true)}
            >
              {l('发布新版本', 'Publish revision')}
            </button>
          </div>
          {confirm && (
            <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
              <p>
                {l(
                  '将替换整个租户的配置，保留历史版本。概念组数量',
                  'Replace tenant configuration and retain previous revisions. Concept count',
                )}{' '}
                · {Object.keys(entries ?? {}).length}
              </p>
              <button className={primary} onClick={publish}>
                {l('确认发布', 'Confirm publication')}
              </button>
              <button className="ml-4" onClick={() => setConfirm(false)}>
                {l('取消', 'Cancel')}
              </button>
            </div>
          )}
          {error && (
            <p role="alert">
              {l(
                '发布失败，请检查权限或刷新页面核对最新版本。',
                'Publish failed. Check access or refresh to see the latest revision.',
              )}
            </p>
          )}
          {saved && (
            <p role="status" className="text-emerald-700">
              {l('已发布', 'Published')} v{revision}
            </p>
          )}
        </fieldset>
        <aside className={panel}>
          <h3 className="font-medium">{l('最近 20 个版本', 'Last 20 revisions')}</h3>
          {versions.map((v) => (
            <div className="border-t pt-3 text-sm" key={v.revision}>
              v{v.revision} · {new Date(v.publishedAt!).toLocaleString()}
              <div className="mt-2">
                <button className="text-blue-600" disabled={busy} onClick={() => load(v)}>
                  {l('载入为草稿', 'Load as draft')}
                </button>
              </div>
            </div>
          ))}
          <button className="text-sm text-blue-600" disabled={busy} onClick={() => load()}>
            {l('载入默认配置', 'Load defaults')}
          </button>
        </aside>
      </div>
    </div>
  );
}

export function EvaluationTab({ kbPid }: { kbPid: string }) {
  const l = useLabel();
  const url = '/api/ai/knowledge/' + kbPid + '/evaluations';
  const [generate, setGenerate] = useState(false);
  const [judge, setJudge] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [current, setCurrent] = useState(0);
  const [name, setName] = useState('');
  const [items, setItems] = useState<Item[]>([blank()]);
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    get<Run[]>(url)
      .then((res) => {
        if (active) {
          setRuns(res.data ?? []);
          setReady(true);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [url]);
  const run = runs[current];
  const previous =
    run &&
    runs
      .slice(current + 1)
      .find(
        (v) => v.name === run.name && !!v.rows?.[0]?.generation === !!run.rows?.[0]?.generation,
      );
  const valid =
    (!generate || items.length <= 5) &&
    name.trim() &&
    items.every((i) => i.question.trim() && i.expected.trim()) &&
    new Set(items.map((i) => i.question.trim())).size === items.length;
  async function execute() {
    if (!valid || busy) return;
    setBusy(true);
    setError(false);
    try {
      const payload: Schema['EvaluationSuite'] = { name, cases: items };
      if (generate) {
        payload.generate = true;
        if (judge) payload.judge = true;
        payload.cases = items.map((item) => ({ ...item, candidate: '' }));
      }
      const res = generate
        ? await post<Run>(url, payload, { timeout: 180000 })
        : await post<Run>(url, payload);
      if (!res.data?.id) throw new Error();
      setRuns([res.data, ...runs].slice(0, 20));
      setCurrent(0);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <h2 className="text-lg font-semibold">{l('评测中心', 'Evaluation center')}</h2>
      <p className="text-sm text-gray-500">
        {l(
          '前五条证据中须包含预期原文，填 - 表示预期无命中。普通模式最多 20 题，可校验已有回答。结果对本库管理员可见。',
          'Up to 20 questions. Match a literal phrase in the first five hits or use - for no hits. Manual checks accept existing answers. Results are visible to KB managers.',
        )}
      </p>
      {error && (
        <p role="alert">
          {l(
            '操作失败，请检查权限、索引、输入和租户模型配置。',
            'Check management access, active index, provider and inputs.',
          )}
        </p>
      )}
      <fieldset className={panel} disabled={!ready || busy}>
        <label className="block text-sm">
          {l('题集名称', 'Suite name')}
          <input
            className={field + ' mt-1 w-full'}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            checked={generate}
            onChange={(e) => {
              setGenerate(e.target.checked);
              setJudge(false);
            }}
          />
          {l('自动调用大模型评测', 'Generate and score model answers')}
        </label>
        {generate && (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={judge} onChange={(e) => setJudge(e.target.checked)} />
              {l(
                '语义裁判 · 每题额外调用一次默认模型，意见不计入自动分',
                'Semantic judge · One extra default model call per question. Advisory only.',
              )}
            </label>
            <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">
              {l(
                '每次最多 5 题。运行时将问题和检索原文发送给租户默认模型，可能产生费用。仅评测无工具的原始知识库问答。按预期原文和证据一致性计分，未触发直引的题目不计入直引分母。',
                'Up to 5 questions. Sends questions and evidence to the tenant default model. Charges may apply. Tool-free raw KB only. Scores use expected phrases and evidence. Only actual quotes count toward excerpt scores.',
              )}
            </p>
          </>
        )}
        {items.map((it, i) => (
          <div key={i} className="grid items-end gap-2 md:grid-cols-[2fr_1fr_2fr_auto]">
            {(['question', 'expected', 'candidate'] as const)
              .filter((key) => !generate || key !== 'candidate')
              .map((key, j) => (
                <label key={key} className="text-sm">
                  {
                    [
                      l('问题', 'Question'),
                      l('预期原文', 'Expected phrase'),
                      l('候选回答（可选）', 'Candidate (optional)'),
                    ][j]
                  }{' '}
                  {i + 1}
                  <input
                    className={field + ' mt-1 w-full'}
                    maxLength={[512, 256, 1000][j]}
                    value={it[key]}
                    onChange={(e) =>
                      setItems(
                        items.map((row, k) => (k === i ? { ...row, [key]: e.target.value } : row)),
                      )
                    }
                  />
                </label>
              ))}
            <button
              className={button}
              disabled={items.length === 1}
              onClick={() => setItems(items.filter((_, k) => k !== i))}
            >
              {l('删除', 'Remove')}
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-3">
          <button
            className={button}
            disabled={items.length >= (generate ? 5 : 20)}
            onClick={() => setItems([...items, blank()])}
          >
            {l('添加问题', 'Add question')}
          </button>
          <button className={primary} disabled={!valid} onClick={execute}>
            {busy
              ? l('评测中…', 'Running…')
              : generate
                ? l('调用模型并评测', 'Run with model')
                : l('运行评测', 'Run evaluation')}
          </button>
        </div>
      </fieldset>
      {run && (
        <section className={panel}>
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label={l('评测历史', 'Run history')}
              className={field + ' max-w-full'}
              value={current}
              onChange={(e) => setCurrent(Number(e.target.value))}
            >
              {runs.map((v, i) => (
                <option key={v.id} value={i}>
                  {v.name} · {new Date(v.time!).toLocaleString()}
                </option>
              ))}
            </select>
            <button
              className={button}
              disabled={busy}
              onClick={() => {
                setName(run.name!);
                setGenerate(!!run.rows?.[0]?.generation);
                setJudge(!!run.rows?.[0]?.generation?.judgment);
                setItems(run.rows!.map((r) => ({ ...blank(), ...r.input })));
              }}
            >
              {l('载入题集', 'Load suite')}
            </button>
          </div>
          <p className="text-sm break-all">
            <strong className="text-xl">
              {run.passed}/{run.rows?.length}
            </strong>{' '}
            {l('通过', 'passed')} · {l('词库', 'Vocabulary')} v{run.revision} · {l('索引', 'Index')}{' '}
            {run.release || '—'}
          </p>
          {run.rows?.[0]?.generation && (
            <div className="grid gap-2 sm:grid-cols-3">
              {[
                [l('模型独立回答', 'Model alone'), run.rows.map((r) => r.generation?.modelPassed)],
                [
                  l('原文直引', 'Quoted evidence'),
                  run.rows.map((r) => r.generation?.excerptPassed).filter((v) => v != null),
                ],
                [l('最终交付', 'Delivered'), run.rows.map((r) => r.generation?.deliveredPassed)],
              ].map(([title, values]) => (
                <div key={String(title)} className="rounded-lg border p-3 text-sm">
                  {String(title)}
                  <strong className="mt-1 block text-lg">
                    {Array.isArray(values) && values.length
                      ? values.filter(Boolean).length + '/' + values.length
                      : '—'}
                  </strong>
                </div>
              ))}
            </div>
          )}
          {!!run.reviews?.length && (
            <p className="text-sm">
              {l('人工复核覆盖', 'Reviewed')} · {new Set(run.reviews.map((r) => r.row)).size}/
              {run.rows?.length}
            </p>
          )}
          {run.rows?.map((row, i) => {
            const judgment = row.generation?.judgment;
            const reasons: Record<string, string> = {
              retrieval_miss: l('检索结果不符合预期', 'Retrieval mismatch'),
              supported: l('符合预期且通过校验', 'Expected and verified'),
              expected_abstention: l('预期拒答，模型未明确拒答', 'Expected a clear abstention'),
              missing_reference: l('回答缺少预期内容', 'Expected phrase missing'),
              unverified_claims: l('证据不足以验证完整回答', 'Answer not fully supported'),
            };
            const verdicts: Record<string, string> = {
              supported: l('有依据', 'Supported'),
              contradiction: l('存在矛盾', 'Contradiction'),
              incomplete: l('条件或信息不完整', 'Incomplete'),
              insufficient: l('依据不足', 'Insufficient evidence'),
              unavailable: l('无法判定', 'Unavailable'),
            };
            const old = previous?.rows?.find(
              (r) =>
                r.input?.question === row.input?.question &&
                r.input?.expected === row.input?.expected &&
                r.input?.candidate === row.input?.candidate,
            );
            return (
              <article className="space-y-1 border-t pt-3 text-sm break-words" key={i}>
                <span
                  className={
                    row.passed ? 'font-medium text-emerald-700' : 'font-medium text-rose-700'
                  }
                >
                  {row.passed ? l('通过', 'Pass') : l('失败', 'Fail')}
                </span>
                {' · '}
                {row.input?.question}
                {old && old.passed !== row.passed && (
                  <strong>
                    {row.passed
                      ? l(' · 较上次改善', ' · Improved')
                      : l(' · 较上次回退', ' · Regressed')}
                  </strong>
                )}
                <p>
                  {row.path === 'keyword'
                    ? l('关键词降级', 'Keyword fallback')
                    : l('混合检索', 'Hybrid')}{' '}
                  · {row.rank ? '#' + row.rank : l('无匹配', 'No match')} ·{' '}
                  {row.verification === 'not_requested'
                    ? l('未校验回答', 'No answer checked')
                    : row.verification === 'accepted'
                      ? l('回答通过', 'Answer accepted')
                      : l('回答未通过', 'Answer rejected')}
                </p>
                <p>
                  {l('预期原文', 'Expected phrase')} · {row.input?.expected}
                </p>
                {row.generation && (
                  <div className="space-y-2 whitespace-pre-wrap">
                    <p>
                      {l('模型', 'Model')} · {row.generation.model} ·{' '}
                      {row.generation.modelPassed ? l('通过', 'Pass') : l('失败', 'Fail')}
                    </p>
                    <p>{row.generation.raw}</p>
                    {row.generation.explanation && (
                      <p>
                        {l('模型评分依据', 'Scoring reason')} ·{' '}
                        {reasons[row.generation.explanation]}
                      </p>
                    )}
                    {judgment && (
                      <aside className="space-y-1 rounded-lg border p-3">
                        <strong>
                          {l('语义裁判', 'Semantic judge')} ·{' '}
                          {verdicts[judgment.verdict ?? 'unavailable']}
                        </strong>
                        {judgment.model && <span className="ml-2">{judgment.model}</span>}
                        {judgment.reason && <p>{judgment.reason}</p>}
                        {judgment.citation && (
                          <blockquote className="border-l-2 pl-3">{judgment.citation}</blockquote>
                        )}
                      </aside>
                    )}
                    <p className="font-medium">
                      {l('最终交付', 'Delivered')} ·{' '}
                      {row.generation.route === 'recovered'
                        ? l('校验后回退到原文', 'Recovered excerpt')
                        : row.generation.route === 'excerpt'
                          ? l('原文直引', 'Excerpt')
                          : row.generation.route === 'model'
                            ? l('模型回答', 'Model')
                            : row.generation.route === 'blocked'
                              ? l('校验拦截', 'Blocked')
                              : l('直接拒答', 'Declined')}
                    </p>
                    <p>{row.generation.delivered}</p>
                  </div>
                )}
                <p className="text-gray-500">{row.documents?.join(' · ')}</p>
                {row.warnings?.map((w) => (
                  <p key={w} className="text-amber-700">
                    {w.startsWith('Semantic search is unavailable')
                      ? l('当前仅使用关键词检索，语义检索不可用。', w)
                      : w}
                  </p>
                ))}
                <ReviewForm
                  key={run.id + '-' + i}
                  run={run}
                  index={i}
                  url={url}
                  disabled={busy}
                  onSaved={(updated) =>
                    setRuns((list) => list.map((r) => (r.id === updated.id ? updated : r)))
                  }
                />
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}

function ReviewForm({
  run,
  index,
  url,
  disabled,
  onSaved,
}: {
  run: Run;
  index: number;
  url: string;
  disabled: boolean;
  onSaved: (run: Run) => void;
}) {
  const l = useLabel();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const reviews = (run.reviews ?? []).filter((r) => r.row === index);
  async function save(passed: boolean) {
    if (!note.trim() || saving || !run.id) return;
    setSaving(true);
    setError(false);
    try {
      const data: Schema['EvaluationReviewRequest'] = {
        row: index,
        expectedCount: run.reviews?.length ?? 0,
        passed,
        note: note.trim(),
      };
      const res = await post<Run>(url + '/' + run.id + '/reviews', data);
      if (res.data?.id !== run.id) throw new Error();
      onSaved(res.data);
      setNote('');
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <details className="pt-2">
      <summary className="cursor-pointer font-medium">
        {l('人工复核', 'Human review')} · {reviews.length}
      </summary>
      <p className="my-2">
        {l(
          '评价本题最终交付，保留原始自动分。复核记录对本库管理员可见。',
          'Review delivery without changing the original scores. KB managers can see all reviews.',
        )}
      </p>
      {reviews.map((r, i) => (
        <p className="mb-2 border-l-2 pl-3" key={i}>
          {r.passed ? l('复核通过', 'Approved') : l('复核未通过', 'Rejected')} · {r.reviewer} ·{' '}
          {new Date(r.time!).toLocaleString()} · {r.note}
        </p>
      ))}
      <textarea
        className={field + ' w-full'}
        aria-label={l('复核理由', 'Review reason')}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        disabled={saving || disabled}
        maxLength={500}
      />
      <div className="mt-2 flex gap-2">
        <button
          disabled={!note.trim() || saving || disabled}
          className={button}
          onClick={() => save(true)}
        >
          {l('记录通过', 'Record pass')}
        </button>
        <button
          disabled={!note.trim() || saving || disabled}
          className={button}
          onClick={() => save(false)}
        >
          {l('记录未通过', 'Record fail')}
        </button>
      </div>
      {error && (
        <p role="alert">
          {l(
            '保存失败，请刷新以检查其他复核记录和权限。',
            'Save failed. Refresh to check concurrent reviews and access.',
          )}
        </p>
      )}
    </details>
  );
}
