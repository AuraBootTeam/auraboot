/**
 * Dynamic Create Page — /p/{model_code}/new
 *
 * URL segment is the model_code. PageKey derived as {model_code}_form.
 */

import { redirectDocument, useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { initialPathDecision } from '~/shared/services/pageInitialization';
import { IMPERSONATION_KEY, JWT_TOKEN_KEY } from '~/constants/AuthConstant';
import { getSessionFromRequest, requireAuth } from '~/shared/services/session';
import { preloadFormRoute } from '~/framework/meta/rendering/pages/preloadFormRoute';
import { DynamicPageRenderer } from '~/framework/meta/rendering/pages/DynamicPageRenderer';
import { DynamicPageUnavailable } from '~/framework/meta/rendering/pages/DynamicPageUnavailable';
import { resolveDynamicPageAccessError } from '~/shared/services/dynamic-page-access.server';

export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
  const { pageKey } = params;
  if (!pageKey) {
    throw new Response('Page key is required', { status: 400 });
  }

  try {
    const initial = context?.get(initialPathDecision);
    // Child-only requests still require a signed session. Delegate missing
    // sessions and impersonation to the full document's login/expiry guards.
    const childOnly = !initial;
    const session = childOnly ? await getSessionFromRequest(request) : null;
    const token = session ? session.get(JWT_TOKEN_KEY) : await requireAuth(request);
    if (!token || session?.has(IMPERSONATION_KEY)) {
      const url = new URL(request.url);
      throw redirectDocument(url.pathname + url.search);
    }
    const decision = await initial;
    const accessError = decision?.pagePath === `/p/${pageKey}`
      ? (decision.allowed ? null : 'Access denied')
      : await resolveDynamicPageAccessError(request, token, pageKey, `/p/${pageKey}`, childOnly);
    return { tableName: pageKey, accessError };
  } catch (error) {
    if (error instanceof Response) throw error;
    console.error('Failed to load form schema:', error);
    throw new Response('Failed to load form schema', { status: 500 });
  }
};

export default function DynamicFormNew() {
  const { tableName, accessError } = useLoaderData<typeof loader>();
  if (accessError) {
    return <DynamicPageUnavailable message={accessError} />;
  }
  preloadFormRoute(tableName);
  return <DynamicPageRenderer tableName={tableName} pageType="form" />;
}
