export function dictionaryScope(user: { tenantId?: string | number } | null | undefined) {
  if (!user) return 'public';
  return user.tenantId == null ? null : 'tenant-' + user.tenantId;
}

export function dictionaryKey(scope: string, locale: string) {
  return 'i18n_cache_v2:' + encodeURIComponent(scope) + ':' + encodeURIComponent(locale);
}

import { installHomeMessages } from './home-wire';

async function fingerprint(raw: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function advertiseHomeMessages(raw: string) {
  if (location.pathname !== '/home' || !globalThis.crypto?.subtle || raw.length < 4096) return;
  try {
    const hash = await fingerprint(raw);
    document.cookie = `ab_home_dict=${hash}; Path=/home; SameSite=Lax; Max-Age=86400`;
  } catch {
    // Storage and secure-context support are optional.
  }
}

export async function restoreHomeMessages(locale: string, expected: string, scope = 'public') {
  try {
    const raw = localStorage.getItem(dictionaryKey(scope, locale));
    if (raw && (await fingerprint(raw)) === expected) {
      installHomeMessages(expected, JSON.parse(raw));
      return true;
    }
  } catch {
    // Eviction, storage restrictions and corrupt entries all need a full document.
  }
  return false;
}
