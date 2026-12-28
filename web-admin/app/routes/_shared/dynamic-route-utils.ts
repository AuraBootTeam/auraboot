/**
 * Shared utilities for dynamic routes
 * Eliminates code duplication across list/new/edit/view pages
 */

// 导入并重新导出统一的 i18n 实现
import {
  getLocalizedText,
  type LocalizedText,
  type TranslatableText,
  type TranslateFunction,
} from '~/framework/meta/runtime/expression/i18n-renderer';

// 重新导出供外部使用
export { getLocalizedText, type LocalizedText, type TranslatableText, type TranslateFunction };

/**
 * Build API endpoint with table name
 */
export function buildApiEndpoint(tableName: string, recordPid?: string): string {
  const base = `/api/dynamic/${tableName}`;
  return recordPid ? `${base}/${recordPid}` : base;
}

export interface RouteLocationLike {
  pathname: string;
  search?: string;
  hash?: string;
}

export type LocalMenuRedirectResolution =
  | { shouldRedirect: true; target: string; error?: undefined }
  | { shouldRedirect: false; target?: undefined; error?: string };

/**
 * Resolve menu.redirect into a same-origin app route.
 * Menu redirects are stored in tenant-scoped DB config, so keep them local-only
 * and reject self-redirects before the catch-all route calls navigate().
 */
export function resolveLocalMenuRedirect(
  redirect: unknown,
  location: RouteLocationLike,
): LocalMenuRedirectResolution {
  const raw = typeof redirect === 'string' ? redirect.trim() : '';
  if (!raw) return { shouldRedirect: false };

  if (!raw.startsWith('/') || raw.startsWith('//')) {
    return { shouldRedirect: false, error: 'Menu redirect must be an app-local path' };
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(raw, 'http://auraboot.local');
  } catch {
    return { shouldRedirect: false, error: 'Menu redirect is not a valid route' };
  }

  if (targetUrl.origin !== 'http://auraboot.local') {
    return { shouldRedirect: false, error: 'Menu redirect must stay within the current app' };
  }

  const targetSearch = targetUrl.search || location.search || '';
  const targetHash = targetUrl.hash || location.hash || '';
  const target = `${targetUrl.pathname}${targetSearch}${targetHash}`;
  const current = `${location.pathname}${location.search || ''}${location.hash || ''}`;
  if (target === current) {
    return { shouldRedirect: false, error: 'Menu redirect points to the current route' };
  }

  return { shouldRedirect: true, target };
}

export interface FieldConfig {
  field: string;
  label?: string | LocalizedText;
  component?: string;
  dataType?: string;
  dictCode?: string;
  refTarget?: Record<string, any>;
  referenceModelCode?: string;
  props?: Record<string, any>;
  validation?: ValidationRule[];
  span?: number;
  layout?: { colSpan?: number };
}

interface ValidationRule {
  type: string;
  message: string | LocalizedText;
  pattern?: string;
  min?: number;
  max?: number;
}

// ============================================
// Form validation utilities
// ============================================

interface ValidationResult {
  isValid: boolean;
  errors: Record<string, string>;
}

/**
 * Validate form data against field definitions
 */
export function validateForm(
  formData: Record<string, any>,
  fields: FieldConfig[],
  locale: string = 'zh-CN',
): ValidationResult {
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const value = formData[field.field];
    const rules = field.validation || [];

    for (const rule of rules) {
      const message =
        typeof rule.message === 'string'
          ? rule.message
          : getLocalizedText(rule.message, locale) || `${field.field} validation failed`;

      switch (rule.type) {
        case 'required':
          if (value === undefined || value === null || value === '') {
            errors[field.field] = message;
          }
          break;

        case 'min':
          if (typeof value === 'number' && rule.min !== undefined && value < rule.min) {
            errors[field.field] = message;
          }
          if (typeof value === 'string' && rule.min !== undefined && value.length < rule.min) {
            errors[field.field] = message;
          }
          break;

        case 'max':
          if (typeof value === 'number' && rule.max !== undefined && value > rule.max) {
            errors[field.field] = message;
          }
          if (typeof value === 'string' && rule.max !== undefined && value.length > rule.max) {
            errors[field.field] = message;
          }
          break;

        case 'pattern':
          if (rule.pattern && typeof value === 'string') {
            const regex = new RegExp(rule.pattern);
            if (!regex.test(value)) {
              errors[field.field] = message;
            }
          }
          break;

        case 'email':
          if (value && typeof value === 'string') {
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(value)) {
              errors[field.field] = message;
            }
          }
          break;
      }

      // Stop at first error for this field
      if (errors[field.field]) break;
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

/**
 * Extract form fields from a UnifiedSchema
 */
export function getFormFields(schema: any): FieldConfig[] {
  const fields: FieldConfig[] = [];

  if (!schema?.blocks) return fields;

  // Iterate through all blocks to find fields
  for (const block of schema.blocks) {
    // Check various block types that contain fields
    if (block.fields && Array.isArray(block.fields)) {
      fields.push(...block.fields);
    }
  }

  return fields;
}
