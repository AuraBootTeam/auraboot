import type { FieldConfig } from '~/framework/meta/schemas/types';
import { fieldPresentation } from '../fieldPresentation';

/** Only surface a small, unambiguous set of measurements and dates. */
export function defaultHighlights(fields: FieldConfig[]) {
  const business = fields.filter(field => fieldPresentation(field) !== 'audit');
  if (business.length < 6 || fields.some(f =>
    f.visibleWhen || f.span || f.colSpan ||
    (f.layout && ((f.layout.colSpan !== 6 &&
        !(f.layout.colSpan === 12 && fieldPresentation(f) === 'wide')) || (f.layout.rowSpan ?? 1) !== 1 ||
      Object.keys(f.layout).some(key => key !== 'colSpan' && key !== 'rowSpan')))
  )) return [];
  const candidates = business.filter(field => {
    const role = fieldPresentation(field);
    return role === 'date' || role === 'numeric';
  });
  return candidates.length >= 2 && candidates.length <= 4 ? candidates : [];
}
