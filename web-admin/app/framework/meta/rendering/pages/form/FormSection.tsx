import React, { useState } from 'react';

export interface FormSectionProps {
  title: string;
  surface?: 'card' | 'plain';
  density?: 'comfortable' | 'compact';
  index?: string;
  description?: string;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** Only for sections whose values and validation live in the parent. */
  deferInitialMount?: boolean;
  hasError?: boolean;
  testId?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

/** Shared DSL section presentation. Collapsed fields stay mounted and retain their values. */
export function FormSection({
  title,
  surface = 'card',
  density = 'comfortable',
  index,
  description,
  collapsible = false,
  defaultCollapsed = false,
  deferInitialMount = false,
  hasError = false,
  testId,
  style,
  children,
}: FormSectionProps) {
  const [expanded, setExpanded] = useState(!defaultCollapsed);
  const [visited, setVisited] = useState(!defaultCollapsed || !deferInitialMount);
  const surfaceClass =
    surface === 'plain' ? '' : 'record-surface border-border bg-panel border';
  const padding = density === 'compact' ? 'p-4' : 'p-4 sm:p-6';
  const heading = (
    <>
      <span className="text-text text-base font-semibold">{title}</span>
      {description && <span className="text-text-2 mt-1 block text-xs">{description}</span>}
    </>
  );
  if (collapsible && title) {
    return (
      <details
        data-testid={testId}
        style={style}
        open={hasError || expanded}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          if (open) setVisited(true);
          setExpanded(open);
        }}
        className={`form-section scroll-mt-20 @container/form ${surfaceClass}`}
      >
        <summary className="text-text marker:text-accent hover:bg-hover cursor-pointer rounded-card px-5 py-4 focus-visible:shadow-focus">
          {heading}
        </summary>
        {(!deferInitialMount || visited || expanded || hasError) && (
          <div className="px-5 pt-1 pb-5">{children}</div>
        )}
      </details>
    );
  }
  return (
    <section
      data-testid={testId}
      style={style}
      className={`form-section scroll-mt-20 @container/form ${surfaceClass} ${padding}`}
    >
      {title && (
        <div className="record-heading">
          <div>{heading}</div>
          {index && <span className="text-text-2 ms-auto text-xs">{index}</span>}
        </div>
      )}
      {children}
    </section>
  );
}
