import { preload } from 'react-dom';
import './formControlManifest.client';

export function preloadFormRoute(tableName: string) {
  // The form GET has no firstPage or record parameters, including on mobile.
  // Keep the normal scoped schema loader as the only consumer of the response.
  if (typeof window === 'undefined' && /^\w{1,250}$/.test(tableName)) {
    preload(`/api/dynamic/${tableName}_form/page-initial`, {
      as: 'fetch', crossOrigin: 'use-credentials', fetchPriority: 'high',
    });
  }
}
