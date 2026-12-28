import React, { useEffect, useState, type ComponentType } from 'react';
import type { PageContentProps } from '@auraboot/runtime-kernel';

type Page = ComponentType<PageContentProps>;
const loaders = new WeakMap<Page, () => Promise<Page>>();
type Result = { Page: Page } | { error: unknown };

// Share code only. Route-specific data and authorization stay in useSchemaLoader.
export function preloadablePage(load: () => Promise<Page>, Skeleton: ComponentType) {
  let ready: Page | undefined;
  let pending: Promise<Page> | undefined;

  function preload() {
    return pending ??= load().then(
      (Page) => (ready = Page),
      (error) => {
        pending = undefined;
        throw error;
      },
    );
  }

  function ClientPage(props: PageContentProps) {
    const [result, setResult] = useState<Result | null>(() => ready ? { Page: ready } : null);
    useEffect(() => {
      if (result) return;
      let active = true;
      preload().then(
        (Page) => { if (active) setResult({ Page }); },
        (error) => { if (active) setResult({ error }); },
      );
      return () => { active = false; };
    }, [result]);

    // Keep the loading UI outside the Suspense retry path even when the
    // schema wins the race against the chunk. Nested boundaries still work.
    if (!result) return <Skeleton />;
    if ('error' in result) throw result.error;
    return <result.Page {...props} />;
  }

  if (typeof window === 'undefined') {
    return React.lazy(() => preload().then((Page) => ({ default: Page })));
  }
  loaders.set(ClientPage, preload);
  return ClientPage;
}

export function preloadPage(renderer: Page | undefined) {
  if (renderer) {
    // A speculative failure must not poison a later navigation. A failed
    // demand load is surfaced to the route error boundary by ClientPage.
    return loaders.get(renderer)?.().catch(() => {});
  }
}
