export function ShareBar({
  value,
  total,
}: {
  value?: string | number | null;
  total: string | number | null;
}) {
  const ratio = Number(value) / Number(total);
  if (value == null || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) return <>—</>;
  return (
    <span className="biz-share">
      <i aria-hidden>
        <span style={{ width: ratio * 100 + '%' }} />
      </i>
      {(ratio * 100).toFixed(1)}%
    </span>
  );
}
