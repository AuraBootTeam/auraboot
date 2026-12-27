/**
 * Dynamic List Page — /p/{model_code}
 *
 * URL segment is the model_code. PageKey derived as {model_code}_list.
 */

// Put the default list module in this route's modulepreload graph, alongside
// the data hint. DynamicPageRenderer still selects the schema's actual profile.
import '~/framework/meta/rendering/pages/ListPageContent';
import { preload } from 'react-dom';
import { useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { initialPathDecision } from '~/shared/services/pageInitialization';
import { getTokenFromRequest } from '~/shared/services/session';
import { DynamicPageRenderer } from '~/framework/meta/rendering/pages/DynamicPageRenderer';
import { DynamicPageUnavailable } from '~/framework/meta/rendering/pages/DynamicPageUnavailable';
import { resolveDynamicPageAccessError } from '~/shared/services/dynamic-page-access.server';

export { revalidateListShell as shouldRevalidate } from '~/shared/services/listRevalidation';

type LoaderData = {
  tableName: string;
  accessError: string | null;
  preloadFirstPage: boolean;
};

export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
  const { pageKey } = params;
  if (!pageKey) {
    throw new Response('Page key is required', { status: 400 });
  }

  try {
    const token = await getTokenFromRequest(request);
    const decision = await context?.get(initialPathDecision);
    const accessError = token && decision?.pagePath === `/p/${pageKey}`
      ? (decision.allowed ? null : 'Access denied')
      : await resolveDynamicPageAccessError(request, token, pageKey);
    const preloadFirstPage = Boolean(token && !accessError && !new URL(request.url).search
      && /^[a-zA-Z0-9_]{1,250}$/.test(pageKey));
    return { tableName: pageKey, accessError, preloadFirstPage } satisfies LoaderData;
  } catch (error) {
    console.error('Failed to load dynamic page:', error);
    if (error instanceof Response) {
      throw error;
    }
    throw new Response('Failed to load page schema', { status: 500 });
  }
};

export default function DynamicTableList() {
  const { tableName, accessError, preloadFirstPage } = useLoaderData<typeof loader>();
  if (accessError) {
    return <DynamicPageUnavailable message={accessError} />;
  }
  // The browser can start the same credentialed GET before hydration. Leave
  // client navigations, filtered URLs and narrow viewports to useSchemaLoader.
  if (typeof window === 'undefined' && preloadFirstPage) {
    preload(`/api/dynamic/${tableName}_list/page-initial?firstPage=true`, {
      as: 'fetch',
      crossOrigin: 'use-credentials',
      media: '(min-width: 1024px)',
      fetchPriority: 'high',
    });
  }
  return <DynamicPageRenderer tableName={tableName} pageType="list" />;
}
