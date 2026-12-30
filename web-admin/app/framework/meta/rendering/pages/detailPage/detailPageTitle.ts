import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';

// Imported pages may store the original language as a plain string.
export function detailPageTitle(
  schema: { pageKey?: string; title?: Parameters<typeof getLocalizedText>[0] },
  locale: string,
  t: NonNullable<Parameters<typeof getLocalizedText>[2]>,
) {
  if (schema.pageKey && typeof schema.title === 'string' && !schema.title.startsWith('$i18n:')) {
    const key = `page.${schema.pageKey}.title`;
    const translated = t(key);
    if (translated && translated !== key) return translated;
  }
  return getLocalizedText(schema.title, locale, t);
}
