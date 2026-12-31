import { deviation } from './analysisDialog';
import { ranked, type Plan, type Result } from './exploration';
import {
  useLabel,
  buttonClass,
} from '~/plugins/core-designer/components/report-designer/contract/grid/GridSetup';

export function why(question: string) {
  return /^(?:为什么(?:会)?(?:异常|偏高|偏低|这样)|哪(?:个|一)组(?:最)?异常|解释(?:一下)?(?:这个)?异常|异常原因|偏差最大的是哪组|explain (?:this )?(?:difference|outlier))$/i.test(
    question.trim().replace(/[？?。]$/, ''),
  );
}
export function GuidedQuestion({
  p,
  result,
  ask,
  show,
}: {
  p: Plan;
  result: Result;
  ask: (q: string) => void;
  show: boolean;
}) {
  const t = useLabel();
  const m = p.measures.find((m) => m.id === p.rank) ?? p.measures[0];
  const rows = ranked(p, result.groups);
  const far = m && deviation(rows, m.id);
  const axis = p.ds.fields.find((f) => f.id === p.rows[0]);
  const next =
    p.ds.fields.find((f) => f.type === 'date' && !p.rows.includes(f.id)) ??
    p.ds.fields.find((f) => f.type === 'string' && !p.rows.includes(f.id));
  const key = far?.group.key[0];
  const prompts = [
    ...(far && !show ? [t('解释异常', 'Explain outlier')] : []),
    ...(next ? ['换成' + next.label + '分组'] : []),
    ...(axis?.type === 'string' &&
    p.rows.length === 1 &&
    typeof key === 'string' &&
    key !== p.remainder &&
    /^[\p{L}\p{N}_.-]{1,80}$/u.test(key)
      ? ['只看' + axis.label + '=' + key]
      : []),
    ...(m?.kind === 'aggregate' && m.op === 'sum' ? ['改成平均值'] : []),
  ];
  return (
    <section className="space-y-2" data-testid="guided-question">
      {show && (
        <div role="status" className="rounded-lg bg-indigo-50 p-3 text-indigo-950">
          {far ? (
            <>
              <b>
                {far.group.key.map((v) => v ?? '—').join(' / ')} · {m.label} {far.value}
              </b>
              <p>
                {t('同口径可比组', 'Comparable groups')} {far.count} · {t('中位数', 'Median')}{' '}
                {far.center} · {t('差额', 'Difference')} {Number(far.delta.toPrecision(10))} ·{' '}
                {t('中位绝对偏差', 'Median absolute deviation')} {far.mad}
              </p>
              <p>
                {far.flag
                  ? t(
                      '偏差超过三倍中位绝对偏差，建议复核原始记录。',
                      'Beyond three median absolute deviations. Review source records.',
                    )
                  : t(
                      '未达到异常判据，请检查样本量与分布。',
                      'Threshold not met. Check sample size and distribution.',
                    )}
              </p>
              <p>
                {t(
                  '仅比较当前筛选和排名后的分组，不能据此判断业务原因。',
                  'After filtering and ranking. This does not establish cause.',
                )}
              </p>
            </>
          ) : (
            t(
              '可比组不足，请取消排名或放宽筛选。',
              'Too few groups. Remove ranking or broaden filters.',
            )
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span>{t('建议追问', 'Follow-up ideas')}</span>
        {prompts.map((q) => (
          <button key={q} className={buttonClass} type="button" onClick={() => ask(q)}>
            {q}
          </button>
        ))}
      </div>
    </section>
  );
}
