import { FileText } from 'lucide-react';

/** Match the same displayed record across surfaces without inspecting other fields. */
export function RecordMark({ title, large = false }: { title: string; large?: boolean }) {
  const label = title.trim();
  const tone = ['#2563eb', '#0e8078', '#7450b8', '#b45309', '#1c689c'][
    Array.from(label).reduce((hash, ch) => (hash * 31 + ch.codePointAt(0)!) >>> 0, 0) % 5
  ];
  return (
    <span
      aria-hidden="true"
      className={`record-mark ${large ? 'record-mark-lg' : ''}`}
      style={{ '--record-tone': tone } as React.CSSProperties}
    >
      <FileText size={large ? 22 : 15} />
    </span>
  );
}
