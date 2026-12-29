import { buildExtendedManifest } from './publish.js';
import { localFailure, localReport } from '../output/local-report.js';
import { mergeResults } from '../validation/types.js';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import chalk from 'chalk';
import { log } from '../utils/logger.js';
import { loadPlugin, countResources } from '../utils/plugin-loader.js';
import { validateStructural } from '../validation/structural.js';
import { loadDependencies } from '../validation/strict.js';
import { validateSemantic } from '../validation/semantic.js';

interface BuildOptions {
  dependency?: string[];
  output: string;
  agentMode?: boolean;
  format?: string;
}

/**
 * Build and package a plugin.
 */
export async function buildCommand(dir: string, options: BuildOptions): Promise<void> {
  const json = options.agentMode || options.format === 'json';
  try {
    const plugin = loadPlugin(dir);
    const resourceCount = countResources(plugin);

    if (!json) log.header(`Building: ${plugin.manifest.pluginId} v${plugin.manifest.version}`);
    if (!json) log.blank();

    // Step 1: Validate
    if (!json) log.info('Running validation...');
    const structural = validateStructural(plugin);
    if (structural.errorCount > 0) {
      if (json) return localReport('plugin.build', {}, structural);
      log.error('Structural validation failed. Run "aura plugin validate" for details.');
      process.exit(1);
    }

    const semantic = validateSemantic(plugin, options.dependency?.length ? loadDependencies(plugin, options.dependency) : undefined);
    mergeResults(structural, semantic);
    if (semantic.errorCount > 0) {
      if (json) return localReport('plugin.build', {}, structural);
      log.error('Semantic validation failed. Run "aura plugin validate" for details.');
      process.exit(1);
    }
    if (!json) log.success('Validation passed');

    // Step 2: Build combined manifest
    if (!json) log.info('Bundling config files...');
    const manifest = buildExtendedManifest(plugin);

    // Step 3: Write output
    const outputDir = resolve(dir, options.output);
    if (!existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true });
    }

    const outputFile = join(outputDir, `${plugin.manifest.namespace}-${plugin.manifest.version}.json`);
    writeFileSync(outputFile, JSON.stringify(manifest, null, 2) + '\n');
    if (json) return localReport('plugin.build', {
      pluginId: manifest.pluginId, version: manifest.version, outputFile, resourceCount,
    }, structural);
    log.success('Config files bundled');

    const sizeKb = Math.round(readFileSync(outputFile).length / 1024);
    log.success(`Package created: ${chalk.cyan(outputFile)} (${sizeKb} KB)`);

    log.blank();
    console.log(chalk.bold('Contents:'));
    log.dim(`plugin.json + ${plugin.resourceFiles.size} resource types (${resourceCount} items)`);

  } catch (e) {
    if (json) return localFailure('plugin.build', 'E-BUILD', e);
    log.error((e as Error).message);
    process.exit(1);
  }
}
