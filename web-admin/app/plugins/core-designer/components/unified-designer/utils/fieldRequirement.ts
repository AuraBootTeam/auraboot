import type { DslBlockV3 } from '../types';

/** A separate validation rule still enforces required input when the basic flag is off. */
export function hasRequiredRule(block: DslBlockV3): boolean {
  const rules = block.props?.validation ?? block.props?.validationRules;
  return Array.isArray(rules) && rules.some((rule) => rule?.type === 'required');
}
