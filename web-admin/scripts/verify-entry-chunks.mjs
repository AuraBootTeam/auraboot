import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// Follow static imports and re-exports only. Dynamic imports remain available on demand.
function verifyStaticGraph(directory, entries, forbidden, message, marker) {
  const visited = new Set();
  function visit(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const code = fs.readFileSync(file, 'utf8');
    if (marker?.test(code)) throw new Error(`${message} in ${path.basename(file)}`);
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier?.text;
      if (!specifier?.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), specifier);
      if (forbidden.test(path.basename(target))) {
        throw new Error(`${message} from ${path.basename(file)}: ${specifier}`);
      }
      visit(target);
    }
  }
  for (const entry of entries) visit(path.resolve(directory, entry));
  return visited.size;
}

export function verifyEntryChunks(directory) {
  const files = fs.readdirSync(directory);
  const entries = files.filter((name) => /^entry\.client-.*\.js$/.test(name));
  if (!entries.length) throw new Error('Missing browser entry');

  const count = verifyStaticGraph(
    directory,
    entries,
    /^(vendor-jspdf-|jspdf\.es\.min-)/,
    'Eager PDF dependency',
  );

  // The bundler may inline the chat body into the panel, so check its input as well.
  const layouts = files.filter((name) => /^(?:root|DefaultLayout|AdminLayout)-[^.]+\.js$/.test(name));
  verifyStaticGraph(
    directory,
    [...entries, ...layouts],
    /^AuraBotChat-/,
    'Eager chat body',
    /["']data-testid["']\s*:\s*["']aurabot-input["']/,
  );

  // Include the plugin bootstrap even though the root activates it asynchronously.
  const boot = files.filter((name) => /^(?:boot-plugins|core-dashboard)-.*\.js$/.test(name));
  verifyStaticGraph(
    directory,
    [...entries, ...layouts, ...boot],
    /^(?:LucideGroup\d+|CommandPaletteDialog|CalendarWidget|AnnouncementWidget|QuickNoteWidget)-/,
    'Eager optional shell dependency',
    /["']data-testid["']\s*:\s*["']command-palette-input["']/,
  );
  // Catch a namespace import even if the bundler inlines all SVG definitions.
  for (const file of files.filter((name) => /^icon-resolver-.*\.js$/.test(name))) {
    if (fs.statSync(path.join(directory, file)).size > 100_000) {
      throw new Error(`Icon resolver exceeds 100 kB uncompressed: ${file}`);
    }
  }

  // Some runtime profiles do not ship the dashboard viewer.
  const viewers = files.filter((name) => /^DashboardViewer-.*\.js$/.test(name));
  verifyStaticGraph(directory, viewers, /^PropertyFieldRenderer-/, 'Eager designer property editor');
  return count;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.AURA_REACT_ROUTER_BUILD_DIR || 'build';
  const count = verifyEntryChunks(process.argv[2] || path.join(root, 'client', 'assets'));
  console.log(`Verified ${count} static browser entry modules`);
}
