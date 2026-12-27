import { createElement, lazy } from 'react';
import { definePlugin } from '@auraboot/plugin-sdk'

// Register this plugin's workbench widgets with the shared chart factory
// (the factory no longer imports plugin internals).
import { registerChartComponent } from '~/framework/smart/charts/SharedChartFactory';
import { InboxWidget } from './widgets/workbench/InboxWidget';
import { RecentWidget } from './widgets/workbench/RecentWidget';
import { ShortcutsWidget } from './widgets/workbench/ShortcutsWidget';
import { StatsRowWidget } from './widgets/workbench/StatsRowWidget';
import { StatsCardWidget } from './widgets/workbench/StatsCardWidget';

const CalendarWidget = lazy(() => import('./widgets/workbench/CalendarWidget').then(m => ({ default: m.CalendarWidget })));
const AnnouncementWidget = lazy(() => import('./widgets/workbench/AnnouncementWidget').then(m => ({ default: m.AnnouncementWidget })));
const QuickNoteWidget = lazy(() => import('./widgets/workbench/QuickNoteWidget').then(m => ({ default: m.QuickNoteWidget })));
const ExploreWidget = lazy(() => import('./pages/home/ExploreWidget'));
registerChartComponent('exploration', (props) => createElement(ExploreWidget, props));
registerChartComponent('inbox', InboxWidget, { synchronous: true });
registerChartComponent('recent', RecentWidget, { synchronous: true });
registerChartComponent('shortcuts', ShortcutsWidget, { synchronous: true });
registerChartComponent('stats-row', StatsRowWidget, { synchronous: true });
registerChartComponent('calendar', CalendarWidget);
registerChartComponent('announcement', AnnouncementWidget);
registerChartComponent('quick-note', QuickNoteWidget);
registerChartComponent('stats-card', StatsCardWidget);

import { toNavigationResources } from '../_shared/types.js'
import { manifest } from './manifest.js'
import { RESOURCES } from './resources.js'

/**
 * core-dashboard plugin — dashboard viewer + designer.
 *
 * The legacy module barrel lives in ./module.ts and remains the entry used by
 * route-level lazy imports for both viewer and authoring surfaces.
 */
export default definePlugin({
  manifest,
  setup(ctx) {
    ctx.registerNavigationResources(toNavigationResources(RESOURCES))
  },
})
