import { useI18n } from '~/contexts/I18nContext';

export function useAuditText() {
  const { t } = useI18n();
  return (key: string, fallback: string) => t(`openPlatform.logs.${key}`, undefined, fallback);
}

export function useOperationsText() {
  const { locale } = useI18n();
  return (zh: string, en: string) => locale.startsWith('zh') ? zh : en;
}

export function operationsHref(installationPid: string, view: 'calls' | 'webhooks', selectors: Record<string, string>) {
  return `/settings/api-docs?${new URLSearchParams({ view, installation: installationPid, ...selectors })}`;
}

export function copyOperationsLink(value: string, onStatus: (status: 'copied' | 'failed') => void) {
  if (!navigator.clipboard) { onStatus('failed'); return; }
  void navigator.clipboard.writeText(value).then(() => onStatus('copied'), () => onStatus('failed'));
}
