import type { Dashboard } from '../types';
import { z } from 'zod';

// Only the disconnected tab's playback controls survive a route reload.
// Restore after the authorized dashboard load, never cache widgets or report data.
const checkpoint = z.object({
  pid: z.string(),
  slide: z.string(),
  paused: z.boolean(),
  expires: z.number(),
  values: z.record(
    z.string(),
    z.union([z.string(), z.array(z.string()), z.object({ start: z.string(), end: z.string() })]),
  ),
});
const slot = (scope: string) => 'dashboard.playback.' + scope;
export function restorePlayback(scope: string, pid: string) {
  try {
    const record = checkpoint.safeParse(JSON.parse(sessionStorage.getItem(slot(scope)) ?? 'null'));
    if (record.success && record.data.pid === pid && record.data.expires > Date.now())
      return record.data;
    sessionStorage.removeItem(slot(scope));
  } catch {
    /* Storage may be disabled. */
  }
}
export function trackPlayback(playback: Playback) {
  const key = slot(playback.scope);
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* Memory-only recovery remains available. */
  }
  const save = () => {
    const { pid, slide, paused, values } = playback;
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ pid, slide, paused, values, expires: Date.now() + 300000 }),
      );
    } catch {
      /* Storage may be disabled. */
    }
  };
  window.addEventListener('offline', save);
  return () => window.removeEventListener('offline', save);
}

export type Playback = {
  scope: string;
  pid?: string;
  slide?: string;
  paused?: boolean;
  values?: import('~/plugins/core-designer/components/report-designer/contract/panel/engine').Values;
  update?: (board: Dashboard) => void;
};
