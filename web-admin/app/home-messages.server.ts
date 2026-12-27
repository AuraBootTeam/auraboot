import { dictionaryScope } from './home-messages';
import { createHash } from 'node:crypto';
import type { RootLoaderData } from './root-data';
import { packHomeData, referenceHomeData } from './home-wire';

const digests = new WeakMap<object, string>();

// Only compare against the dictionary already selected by the authenticated
// loader. A browser hint must never select a tenant, locale or data source.
export function homeDocument(data: RootLoaderData, request: Request) {
  const candidate = request.headers.get('cookie')?.match(/(?:^|;\s*)ab_home_dict=([a-f0-9]{64})(?:;|$)/)?.[1];
  const messages = data.i18n;
  if (candidate && dictionaryScope(data.user) && Object.isFrozen(messages) && !new URL(request.url).searchParams.has('_fullMessages')) {
    let digest = digests.get(messages);
    if (!digest) {
      digest = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
      digests.set(messages, digest);
    }
    if (candidate === digest) return referenceHomeData(data, digest);
  }
  return packHomeData(data);
}
