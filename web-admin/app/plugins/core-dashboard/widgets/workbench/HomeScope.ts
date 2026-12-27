import { createContext } from 'react';
import type { InitialWorkbench } from '~/shared/services/engagementService';

// Owned by one route loader result. Never reuse a seed across navigations.
export const HomeScope = createContext<{ homeWidgets: InitialWorkbench } | undefined>(undefined);
