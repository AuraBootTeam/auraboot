import { userPreferenceService as prefs } from '~/shared/services/userPreferenceService';
import { plan } from './exploration';
export type { Plan } from './exploration';
export const planKey = 'report_explorations';
export async function savedPlans() {
  const data = await prefs.get<unknown[]>(planKey, { strict: true });
  return (data ?? []).map(plan);
}
