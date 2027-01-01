import { Link, useLocation } from 'react-router';
import { useAuth } from '~/contexts/AuthContext';
import { LibraryBig, Star, Clock3, ChartColumn, FilePenLine, Inbox, BookOpen } from 'lucide-react';
import { useLabel } from './grid/GridSetup';
import './businessReader.css';
import './readingOverview.css';
import './paperReading.css';

export function ReaderRail() {
  const t = useLabel();
  const { state } = useLocation();
  const { hasPermission } = useAuth();
  const manage = hasPermission('report.definition.manage');
  const explore = manage || hasPermission('report.analysis.explore');
  const quick = manage || (explore && hasPermission('report.analysis.draft'));
  const items = [
    ['all', LibraryBig, t('全部资产', 'Assets'), true],
    ['favorite', Star, t('我的收藏', 'Favorites'), true],
    ['recent', Clock3, t('最近报表', 'Recent reports'), true],
    ['views', BookOpen, t('只读分析', 'Read-only analysis'), true],
    ['explore', ChartColumn, t('自助分析', 'Explore'), explore],
    ['quick', FilePenLine, t('快速制表', 'Quick report'), quick],
    ['tasks', Inbox, t('任务与订阅', 'Tasks'), true],
  ] as const;
  return (
    <nav className="reader-rail" aria-label={t('分析中心导航', 'Analysis navigation')}>
      <strong>{t('业务分析', 'Analytics')}</strong>
      {items.map(
        ([id, Icon, label, show]) =>
          show && (
            <Link
              key={id}
              to={'/home?workspace=analysis#' + id}
              state={id === state?.fromCenter ? { centerKey: state.centerKey } : undefined}
              aria-current={(state?.fromCenter ?? 'all') === id ? 'location' : undefined}
            >
              <Icon size={17} />
              {label}
            </Link>
          ),
      )}
    </nav>
  );
}
