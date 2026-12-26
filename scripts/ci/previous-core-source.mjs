// The public RC14 tag carries publishing controls; the actual archive names its producer.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function previousCoreSource(version, archive, inputs) {
  const selected = inputs.files.filter(row => row.file === archive);
  if (selected.length !== 1 || !/^[a-f0-9]{64}$/.test(selected[0].sha256)) {
    throw new Error('Expected one frozen previous archive');
  }
  if (version === '1.1.0' || version === '1.0.0') {
    if (selected[0].sha256 !== '1cfe26926bb72114fc9f3939a5bb7faa074f19850fd3ae17b7718a4cf7662d66') {
      throw new Error('Core upgrade requires the verified RC14 archive');
    }
    return '4ae67dc136e4e7092b0b95c90e0d99c9cad5c24a';
  }
  throw new Error('No reviewed upgrade baseline for this version');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [archive, inputs] = process.argv.slice(2);
  process.stdout.write(previousCoreSource(readFileSync('VERSION', 'utf8').trim(), archive,
    JSON.parse(readFileSync(inputs, 'utf8'))));
}
