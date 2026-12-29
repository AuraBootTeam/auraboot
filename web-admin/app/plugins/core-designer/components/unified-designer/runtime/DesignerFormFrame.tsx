import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '~/contexts/I18nContext';
import {
  WorkspaceGuidance,
  type FormGuidanceConfig,
} from '~/framework/meta/rendering/pages/form/WorkspaceGuidance';
import type { FormPresentation } from '~/framework/meta/rendering/pages/formPage/formPresentation';

/** Fit published layout settings inside the current designer viewport. */
export function DesignerFormFrame({
  children,
  style,
  presentation,
  extension,
  locale,
}: {
  children: ReactNode;
  style?: CSSProperties;
  presentation: FormPresentation;
  extension?: Record<string, unknown>;
  locale: string;
}) {
  const { t } = useI18n();
  const guidance = extension?.formGuidance as FormGuidanceConfig | undefined;
  const aside = presentation.guidance === 'aside' && guidance && Array.isArray(guidance.steps);
  const width = presentation.width === 'comfortable'
    ? 'max-w-4xl'
    : presentation.width === 'wide' ? 'max-w-6xl' : '';
  return (
    <div style={style} className={`mx-auto w-full min-w-0 ${width}`} data-form-actions={presentation.actions}>
      <div className={aside ? 'grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_246px]' : undefined}>
        <div className="min-w-0">{children}</div>
        {aside && <WorkspaceGuidance config={guidance} locale={locale} t={t} />}
      </div>
    </div>
  );
}
