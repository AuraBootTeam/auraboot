import { definitionName, extendedResources } from '../dsl/contracts.js';
import Ajv from 'ajv';
import { readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import type { PluginFiles } from '../utils/plugin-loader.js';
import { ajvHint } from './ajv-hints.js';
import { type ValidationResult, createResult, addMessage } from './types.js';

const SCHEMA_DIR = [
  // Monorepo source/build layout: plugins/cli/{src,dist}/validation → plugins/schemas.
  resolve(import.meta.dirname, '../../../schemas'),
  // Published package layout: @auraboot/cli/dist/validation → @auraboot/cli/schemas.
  resolve(import.meta.dirname, '../../schemas'),
].find(candidate => existsSync(join(candidate, 'plugin-manifest.schema.json')))
  || resolve(import.meta.dirname, '../../../schemas');

const RESOURCE_SCHEMAS: Record<string, string> = {
  models: 'models.schema.json',
  i18n: 'i18n.schema.json',
  fields: 'fields.schema.json',
  commands: 'commands.schema.json',
  pages: 'pages.schema.json',
  permissions: 'permissions.schema.json',
  roles: 'roles.schema.json',
  menus: 'menus.schema.json',
  dicts: 'dicts.schema.json',
  bindings: 'bindings.schema.json',
};

const manifestDefinitions = new Map([
  ['publicResources', 'publicResourceContract'], ['publicQueries', 'publicQueryContract'],
  ['bindingRules', 'bindingRuleDefinition'], ['processes', 'processDefinition'],
  ['named-queries', 'namedQueryDefinition'],
]);

for (const [name,file,key] of extendedResources) {
  for (const alias of [file,key]) manifestDefinitions.set(alias, definitionName(name));
}
manifestDefinitions.set('notification-templates','notificationTemplateDefinition');
manifestDefinitions.set('page-contributions','pageContributionDefinition');

/**
 * Layer 1: Structural validation.
 * - plugin.json schema validation
 * - All resource files exist and parse
 * - Resource files match their schemas
 */
export function validateStructural(plugin: PluginFiles): ValidationResult {
  const result = createResult();
  const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });

  // Pre-load DSL schema for $ref resolution from plugin-manifest.schema.json
  const dslSchemaPath = join(SCHEMA_DIR, 'dsl-schema.generated.json');
  if (existsSync(dslSchemaPath)) {
    try {
      const dslSchema = JSON.parse(readFileSync(dslSchemaPath, 'utf-8'));
      ajv.addSchema(dslSchema, 'https://auraboot.io/schemas/dsl-schema.generated.json');
    } catch {
      // Graceful degradation: dslSchema validation skipped if schema unavailable
    }
  }

  // 1. Validate plugin.json against schema
  const manifestSchemaPath = join(SCHEMA_DIR, 'plugin-manifest.schema.json');
  if (existsSync(manifestSchemaPath)) {
    try {
      const schema = JSON.parse(readFileSync(manifestSchemaPath, 'utf-8'));
      ajv.addSchema(schema, 'plugin-manifest.schema.json');
      const validate = ajv.getSchema('plugin-manifest.schema.json') || ajv.compile(schema);
      const manifestRaw = JSON.parse(readFileSync(join(plugin.dir, 'plugin.json'), 'utf-8'));
      if (!validate(manifestRaw)) {
        for (const err of validate.errors || []) {
          addMessage(result, {
            code: 'L1-MANIFEST',
            category: 'structural',
            severity: 'error',
            message: `plugin.json${err.instancePath}: ${err.message}`,
            path: `plugin.json${err.instancePath}`,
            ...ajvHint(err),
          });
        }
      }
    } catch (e) {
      addMessage(result, {
        code: 'L1-MANIFEST-PARSE',
        category: 'structural',
        severity: 'error',
        message: `Failed to validate plugin.json: ${(e as Error).message}`,
      });
    }
  }

  // 2. Validate required fields
  if (!plugin.manifest.pluginId) {
    addMessage(result, {
      code: 'L1-REQUIRED',
      category: 'structural',
      severity: 'error',
      message: 'plugin.json missing required field: pluginId',
    });
  }
  if (!plugin.manifest.namespace) {
    addMessage(result, {
      code: 'L1-REQUIRED',
      category: 'structural',
      severity: 'error',
      message: 'plugin.json missing required field: namespace',
    });
  }
  if (!plugin.manifest.version) {
    addMessage(result, {
      code: 'L1-REQUIRED',
      category: 'structural',
      severity: 'error',
      message: 'plugin.json missing required field: version',
    });
  }

  // 3. Validate resource files against their schemas
  for (const [resourceType, resources] of plugin.resourceFiles) {
    // The resource index is keyed by field code, before model bindings are resolved.
    if (resourceType === 'fields' && Array.isArray(resources)) {
      const first = new Map<string, number>();
      resources.forEach((field, index) => {
        const code = field?.code;
        if (typeof code !== 'string' || !code) return;
        const previous = first.get(code);
        if (previous === undefined) first.set(code, index);
        else addMessage(result, {
          code: 'L1-DUPLICATE-FIELD', category: 'structural', severity: 'error',
          path: `config/fields.json/${index}/code`,
          message: `Duplicate field ${code}; first declared at config/fields.json/${previous}/code`,
          agentInstruction: 'Keep one field definition and reference it from model bindings.',
        });
      });
    }
    const publicDefinition = manifestDefinitions.get(resourceType);
    const schemaFile = publicDefinition ? 'plugin-manifest.schema.json' : RESOURCE_SCHEMAS[resourceType];
    if (!schemaFile) continue;

    const schemaPath = join(SCHEMA_DIR, schemaFile);
    if (!existsSync(schemaPath)) {
      addMessage(result, { code: 'L1-RESOURCE-SCHEMA', category: 'structural', severity: 'error',
        message: 'Missing schema ' + schemaFile, agentInstruction: 'Rebuild or reinstall the CLI with the schema bundle.' });
      continue;
    }

    try {
      const schema = publicDefinition
        ? { type: 'array', items: { $ref: `plugin-manifest.schema.json#/$defs/${publicDefinition}` } }
        : JSON.parse(readFileSync(schemaPath, 'utf-8'));
      const validate = ajv.compile(schema);

      // Resource files are arrays wrapped
      if (!validate(resources)) {
        for (const err of validate.errors || []) {
          addMessage(result, {
            code: 'L1-RESOURCE',
            category: 'structural',
            severity: 'error',
            message: `${resourceType}.json${err.instancePath}: ${err.message}`,
            path: `config/${resourceType}.json${err.instancePath}`,
            ...ajvHint(err),
          });
        }
      }
    } catch (e) {
      addMessage(result, {
        code: 'L1-RESOURCE-SCHEMA',
        category: 'structural',
        severity: 'error',
        message: `Could not validate ${resourceType}: ${(e as Error).message}`,
      });
    }
  }

  // 4. Check JSON syntax of all files (already done by plugin-loader, but count files)
  let fileCount = 1; // plugin.json
  for (const [, resources] of plugin.resourceFiles) {
    fileCount += resources.length > 0 ? 1 : 0;
  }

  if (result.errorCount === 0) {
    addMessage(result, {
      code: 'L1-OK',
      category: 'structural',
      severity: 'info',
      message: `JSON syntax valid (${fileCount} files)`,
    });
  }

  return result;
}
