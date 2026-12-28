import { restoreHomeMessages } from './home-messages';
import { startTransition, StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { HydratedRouter } from 'react-router/dom';
import { installRouteRequestDiagnostics } from './shared/observability/routeRequestDiagnostics';
import { installBrowserTracing } from './shared/observability/browserTracing';

installBrowserTracing(
  import.meta.env.VITE_OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
  Number(import.meta.env.VITE_OTEL_TRACES_SAMPLE_RATE || '1'),
);

installRouteRequestDiagnostics();

// Preserve shared static/offline shell registration. Inventory replay is owned
// by the authenticated PDA route lifecycle, not every application page.
import('./shared/pda/offlineReplay')
  .then((m) => m.registerServiceWorker())
  .catch((err) => console.warn('[pda-offline] shell start failed', err));

async function start() {
  const hint = document.querySelector<HTMLMetaElement>('meta[name="ab-home-dictionary"]');
  if (hint && !(await restoreHomeMessages(hint.dataset.locale ?? '', hint.content, hint.dataset.scope))) {
    const url = new URL(location.href);
    url.searchParams.set('_fullMessages', '1');
    location.replace(url);
    return;
  }
  startTransition(() => {
    hydrateRoot(
      document,
      <StrictMode>
        <HydratedRouter />
      </StrictMode>,
    );
  });
}

void start();
