import { resolveFormPresentation } from '~/framework/meta/rendering/pages/formPage/formPresentation';
import type { DslBlockV3 } from '../types';

/** Resolve inherited grid width without writing defaults into the authored schema. */
export function withSectionSpan(
  child: DslBlockV3,
  section: DslBlockV3,
  defaultColumns: number,
): DslBlockV3 {
  if (
    section.blockType !== 'form-section' ||
    child.blockType !== 'field' ||
    child.layout?.span !== undefined
  ) {
    return child;
  }
  const configured = section.props?.columns ?? section.layout?.columns;
  const columns =
    configured === 1 || configured === 2 || configured === 3 ? configured : defaultColumns;
  const span = typeof child.layout?.colSpan === 'number' ? child.layout.colSpan : 12 / columns;
  return { ...child, layout: { ...child.layout, span } };
}

/** Keep the compact single-column default in sync with the published form. */
export function designerFormPresentation(
  root: DslBlockV3 | undefined,
  extension?: Record<string, unknown>,
) {
  const blocks = root?.blocks ?? [];
  return resolveFormPresentation(extension, false, {
    fieldCount: blocks.reduce(
      (count, block) =>
        count +
        (block.blockType === 'form-section'
          ? (block.blocks?.filter((child) => child.blockType === 'field').length ?? 0)
          : 0),
      0,
    ),
    hasWideContent: blocks.some(
      (block) =>
        !['form-section', 'form-buttons', 'action-bar', 'report-embed'].includes(block.blockType),
    ),
  });
}
