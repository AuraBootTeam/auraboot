import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { listBundledSkills, resolveBundleDir } from '../skills/install.js';
import { localFailure, localReport } from '../output/local-report.js';

export function registerSkillIndex(skills: Command) {
  function entries() {
    return listBundledSkills(resolveBundleDir()).map(({ name, skillFile }) => {
      const text = readFileSync(skillFile, 'utf8');
      const description = text.match(/^description: (.+)$/m)?.[1];
      const sections = [...text.matchAll(/^## (.+)$/gm)].map(match => match[1]);
      const sha256 = createHash('sha256').update(text).digest('hex');
      return { name, description, sections, sha256, text };
    });
  }
  skills.command('find [term]').description('Search skill descriptions and section names without printing instructions')
    .action(term => {
      const needle = (term ?? '').toLowerCase();
      const matches = entries().map(({ text, ...entry }) => entry)
        .filter(entry => [entry.name, entry.description, ...entry.sections].join(' ').toLowerCase().includes(needle));
      localReport('skills.find', { matches });
    });
  skills.command('show <name>').option('--section <title>', 'Read only the matching section')
    .action((name, options) => {
      const entry = entries().find(item => item.name === name || item.name === 'auraboot-' + name);
      if (!entry) return localFailure('skills.show', 'E-SKILL', 'Unknown skill. Run aura skills find.');
      const content = options.section === undefined ? entry.text :
        entry.text.split(/(?=^## )/m).find(part => part.startsWith('## ' + options.section + '\n'));
      if (!content) return localFailure('skills.show', 'E-SECTION', 'Unknown section. Run aura skills find.');
      localReport('skills.show', { ...entry, text: content });
    });
}
