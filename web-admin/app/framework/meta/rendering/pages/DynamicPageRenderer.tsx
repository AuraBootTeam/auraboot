import { useDetailPresentation } from './detail/DetailPresentationContext';
/**
 * DynamicPageRenderer — Profile-aware unified entry point for dynamic pages
 *
 * Responsibilities:
 * 1. Load schema via useSchemaLoader
 * 2. Resolve DSL Profile (from schema.profile or props)
 * 3. Show profile-specific skeleton during loading
 * 4. Delegate to profile's page renderer
 *
 * Usage:
 *   <DynamicPageRenderer tableName="device" pageType="list" />
 *   <DynamicPageRenderer tableName="order" pageType="form" />
 *   <DynamicPageRenderer tableName="order" pageType="form" recordPid="123" />  // edit mode
 */

import React, { Suspense, useEffect } from 'react';
import { prepareFormControls } from '../components/ComponentLoader';
import { preloadPage } from '../../profiles/preloadablePage';
import { useUser } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import { ListMetadataProvider } from './list/ListMetadataContext';
import { shouldSkipModelFieldMeta } from './list/listSchemaPolicy';
import { useSchemaPresentation } from '~/shared/layout/PagePresentationContext';
import { useSchemaLoader } from '~/framework/meta/hooks/useSchemaLoader';
import { profileRegistry, ProfileProvider } from '@auraboot/runtime-kernel';
import { ErrorAlert } from '~/ui/ErrorAlert';
import { LoadingSpinner } from '~/ui/LoadingSpinner';
import { isUnconfiguredStubPage } from './isUnconfiguredStubPage';
import { StubPageError } from './StubPageError';
import { ContextualAuthoringSurface } from '~/framework/meta/authoring/ContextualAuthoringSurface';

// Ensure profiles are registered
import '~/framework/meta/profiles/admin';
// report RenderProfile is registered by the core-designer plugin at boot

export interface DynamicPageRendererProps {
  /** Model table name (e.g., "device", "pe-order") */
  tableName: string;
  /** Page kind — must match ab_page_schema.kind values */
  pageType: 'list' | 'form' | 'detail' | 'kanban';
  /** Profile name override (default resolves from schema.profile or "admin") */
  profileName?: string;
  /** Record ID for edit/detail modes */
  recordPid?: string;
  /** Auth token */
  token?: string | null;
  /** Custom page key (bypasses tableName + pageType generation) */
  pageKey?: string;
}

// Use only the renderer's existing download window. Never delay the form
// for a slow field or make optional imports a prerequisite for its data.
async function prepareAdminForm(...args: Parameters<typeof prepareFormControls>) {
  const [schema] = args;
  if (schema.kind !== 'form' || (schema.profile && schema.profile !== 'admin')) return;
  const renderer = profileRegistry.get('admin')?.pageRenderers.get('form');
  const controls = prepareFormControls(...args).catch(() => {}); // Retried on demand.
  await Promise.race([preloadPage(renderer), controls]);
}

export function DynamicPageRenderer({
  tableName,
  pageType,
  profileName = 'admin',
  recordPid,
  token,
  pageKey,
}: DynamicPageRendererProps) {
  const presentation = useDetailPresentation();
  // 1. Validate pageType matches DB kind values
  const VALID_KINDS = ['list', 'form', 'detail', 'kanban'] as const;
  const isValidPageType = VALID_KINDS.includes(pageType);
  const schemaRequest = pageKey
    ? { pageKey, token: token || undefined }
    : {
        tableName,
        type: isValidPageType ? pageType : 'list',
        token: token || undefined,
      };

  // Start the route's code and schema together. The returned schema still
  // controls the final profile and renderer selection below.
  useEffect(() => {
    if ((pageType === 'list' || pageType === 'form') && pageKey !== '__disabled__') {
      preloadPage(profileRegistry.get(profileName)?.pageRenderers.get(pageType));
      // Fetch the loader manifest alongside the renderer.
      if (pageType === 'form' && profileName === 'admin') {
        void import('../components/runtime-component-loaders').catch(() => {});
      }
    }
  }, [pageType, profileName, pageKey, tableName]);

  // 2. Load schema
  const { user } = useUser();
  const { locale } = useI18n();
  const { schema, loading, error, initialPage } = useSchemaLoader({
    ...schemaRequest,
    prepareInitial: pageType === 'form' && profileName === 'admin' ? prepareAdminForm : undefined,
    pageScope: (pageType === 'list' || (pageType === 'form' && !presentation)) && user?.pid
      ? JSON.stringify([user.tenantId, user.pid, locale]) : undefined,
  });
  useSchemaPresentation(
    schema,
    schema?.kind === 'form'
      ? recordPid
        ? schema.extension?.editTitle
        : schema.extension?.createTitle
      : undefined,
    !presentation,
  );

  if (!VALID_KINDS.includes(pageType)) {
    return (
      <ErrorAlert
        error={`Invalid pageType "${pageType}" for "${tableName}". Expected one of: ${VALID_KINDS.join(', ')}. If you see "new" or "edit", update the route to pass "form" instead.`}
      />
    );
  }

  // 2. Resolve profile (schema.profile > props.profileName > "admin")
  let profile;
  try {
    profile = profileRegistry.resolve(schema, profileName);
  } catch (error) {
    // Fallback to admin if profile resolution fails
    console.warn(
      '[DynamicPageRenderer] profile resolution failed; falling back to admin profile',
      error,
    );
    profile = profileRegistry.get('admin');
  }

  // 3. Loading state — show profile skeleton
  if (loading) {
    if (profile?.skeletons) {
      const Skeleton = profile.skeletons.get(pageType);
      if (Skeleton) {
        return <Skeleton />;
      }
    }
    return <LoadingSpinner />;
  }

  // 4. Error state
  if (error) {
    return <ErrorAlert error={error.message} />;
  }

  // 5. No schema
  if (!schema) {
    return <ErrorAlert error={`No schema found for ${tableName} (${pageType})`} />;
  }

  // 5.5 Fail fast on an unconfigured auto_created stub page (Item-3). The
  // platform auto-creates a placeholder on model publish that renders a
  // misleading empty shell (raw-code title + zero-column table + "no data")
  // with no error. Surface an explicit, diagnosable state instead — this entry
  // is shared by all kinds, so it covers list/form/detail/workbench and the
  // rename-missed-derived-pageKey case.
  if (isUnconfiguredStubPage(schema)) {
    return <StubPageError pageKey={pageKey} tableName={tableName} kind={pageType} />;
  }

  // 6. Resolve page renderer from profile
  if (profile) {
    const model = schema.modelCode || tableName;
    const fields = initialPage?.settings?.metadata?.fields;
    const formMetadata = schema.kind === 'form' && initialPage?.page?.modelCode === model && Array.isArray(fields)
      ? { model, fields }
      : undefined;
    const PageContent = profile.pageRenderers.get(schema.kind);
    if (PageContent) {
      // Resolve skeleton for loading state during lazy chunk download
      const Skeleton = profile.skeletons?.get(schema.kind);
      const fallback = Skeleton ? <Skeleton /> : <LoadingSpinner />;

      return (
        <ProfileProvider value={profile}>
          <div data-testid={`dynamic-page-${pageType}`}>
            <Suspense fallback={fallback}>
              {presentation ? (
                <PageContent
                  schema={schema}
                  tableName={tableName}
                  recordPid={recordPid}
                  token={token}
                />
              ) : (
                <ListMetadataProvider
                  initial={initialPage}
                  model={
                    (schema.kind === 'list' && !shouldSkipModelFieldMeta(schema)) ||
                    formMetadata
                      ? model
                      : undefined
                  }
                  token={token}
                >
                  <ContextualAuthoringSurface
                    schema={schema}
                    recordPid={recordPid}
                    renderRuntime={(runtimeSchema) => (
                      <PageContent
                        schema={runtimeSchema}
                        formMetadata={formMetadata}
                        tableName={tableName}
                        recordPid={recordPid}
                        token={token}
                      />
                    )}
                  >
                    <PageContent
                      schema={schema}
                      formMetadata={formMetadata}
                      tableName={tableName}
                      recordPid={recordPid}
                      token={token}
                    />
                  </ContextualAuthoringSurface>
                </ListMetadataProvider>
              )}
            </Suspense>
          </div>
        </ProfileProvider>
      );
    }
  }

  // 7. Fallback — no profile page renderer found
  // This happens when page renderers haven't been extracted yet.
  // The existing route components handle their own rendering.
  // This fallback renders a warning for debugging.
  if (process.env.NODE_ENV === 'development') {
    console.warn(
      `[DynamicPageRenderer] No page renderer for kind="${schema.kind}" in profile="${profile?.name}". ` +
        `Using route-level rendering. Consider extracting page content to profile.pageRenderers.`,
    );
  }

  return (
    <ProfileProvider value={profile!}>
      <ErrorAlert
        error={`Page renderer not available for kind "${schema.kind}" in profile "${profile?.name}". This page should be rendered via the route component.`}
      />
    </ProfileProvider>
  );
}

export default DynamicPageRenderer;
