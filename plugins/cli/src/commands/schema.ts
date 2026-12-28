import { resolve } from 'node:path';
import type { Command } from 'commander';
import { catalog, exportSchemas } from '../dsl/contracts.js';
import { localFailure, localReport } from '../output/local-report.js';

export function registerSchemas(program: Command) {
  const schema = program.command('schema').description('Inspect bundled DSL contracts offline (JSON)');
  function run(command: string, operation: () => object) {
    try { localReport(command, operation()); }
    catch (error) { localFailure(command, 'E-SCHEMA', error); }
  }
  schema.command('list').action(() => run('schema.list', () => {
    const { names, version } = catalog();
    return { names, version };
  }));
  schema.command('get <name>').option('--examples', 'Return examples only').action((name, opts) =>
    run('schema.get', () => {
      const item = catalog().get(name);
      return opts.examples ? { name: item.name, examples: item.schema?.examples ?? [] } : item;
    }));
  schema.command('export').requiredOption('--dir <path>', 'New or empty destination for resource file schemas')
    .action(opts => run('schema.export', () => {
      const dir = resolve(opts.dir);
      const { version, associations } = exportSchemas(dir);
      return { dir, version, count: associations.length };
    }));
}
