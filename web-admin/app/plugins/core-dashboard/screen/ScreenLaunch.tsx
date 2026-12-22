import { lazy, Suspense, useState } from 'react';
import { usePermissions } from '~/contexts/AuthContext';
import { useI18n } from '~/contexts/I18nContext';
import type { Dashboard } from '../types';
import type { DashboardViewerProps } from '../components/DashboardViewer';
import { dashboardService } from '../services/dashboardService';
import type { Deck } from './deck';

import type { Playback } from './playback';
export const ScreenStudio = lazy(() => import('./ScreenStudio'));
export function ScreenLaunch({
  board,
  link,
  saved,
  playback,
}: {
  board: Dashboard;
  link?: DashboardViewerProps['reportLink'];
  playback?: Playback;
  saved?: (dashboard: Dashboard) => void;
}) {
  const { locale } = useI18n(),
    zh = locale.startsWith('zh');
  const [open, show] = useState(!!board.pid && playback?.pid === board.pid);
  const manage = usePermissions().hasPermission('dashboard.update');
  if (!board.pid) return null;
  async function save(deck: Deck) {
    const latest = await dashboardService.findByPid(board.pid!);
    if (latest.layoutConfig.screen?.revision !== deck.revision) throw Error('CHANGED');
    const stored = await dashboardService.update(board.pid!, {
      layoutConfig: { ...latest.layoutConfig, screen: deck },
    });
    saved?.({ ...board, layoutConfig: stored.layoutConfig });
    return stored.layoutConfig.screen;
  }
  return (
    <>
      <button
        type="button"
        data-testid="screen-open"
        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium whitespace-nowrap text-slate-800 hover:bg-blue-50"
        onClick={() => show(true)}
      >
        {zh ? '大屏放映' : 'Present'}
      </button>
      {open && (
        <Suspense fallback={<span role="status">…</span>}>
          <ScreenStudio
            board={board}
            link={link}
            playback={playback}
            exit={() => {
              if (playback) {
                playback.pid = undefined;
                playback.slide = undefined;
                playback.values = undefined;
                playback.paused = false;
              }
              show(false);
            }}
            save={manage && saved ? save : undefined}
          />
        </Suspense>
      )}
    </>
  );
}
