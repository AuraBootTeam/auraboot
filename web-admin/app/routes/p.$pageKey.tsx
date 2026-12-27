/**
 * Dynamic List Page — /p/{model_code}
 *
 * URL segment is the model_code. PageKey derived as {model_code}_list.
 */

import { useLoaderData } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';
import { initialPathDecision } from '~/shared/services/pageInitialization';
import { getTokenFromRequest } from '~/shared/services/session';
import { DynamicPageRenderer } from '~/framework/meta/rendering/pages/DynamicPageRenderer';
import { DynamicPageUnavailable } from '~/framework/meta/rendering/pages/DynamicPageUnavailable';
import { resolveDynamicPageAccessError } from '~/shared/services/dynamic-page-access.server';

type LoaderData = {
  tableName: string;
  accessError: string | null;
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
    return { tableName: pageKey, accessError } satisfies LoaderData;
  } catch (error) {
    console.error('Failed to load dynamic page:', error);
    if (error instanceof Response) {
      throw error;
    }
    throw new Response('Failed to load page schema', { status: 500 });
  }
};

export default function DynamicTableList() {
  const { tableName, accessError } = useLoaderData<typeof loader>();
  if (accessError) {
    return <DynamicPageUnavailable message={accessError} />;
  }
  return <DynamicPageRenderer tableName={tableName} pageType="list" />;
}
