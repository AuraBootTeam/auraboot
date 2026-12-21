import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, readdirSync, statfsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
// Kept dependency-free for products built with pre-1.1 Web Shell packages.
export function sha256(value) {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function sha256RegularFile(path) {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error(`unsupported staged artifact type: ${path}`);
    return sha256(readFileSync(descriptor));
  } finally {
    closeSync(descriptor);
  }
}

export function sha256Path(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error(`symbolic links are not valid staged artifacts: ${path}`);
  if (stat.isFile()) return sha256RegularFile(path);
  if (!stat.isDirectory()) throw new Error(`unsupported staged artifact type: ${path}`);
  const entries = [];
  const walk = (directory, prefix = '') => {
    for (const name of readdirSync(directory).sort()) {
      const child = resolve(directory, name);
      const childRelative = prefix ? `${prefix}/${name}` : name;
      const childStat = lstatSync(child);
      if (childStat.isSymbolicLink()) throw new Error(`symbolic links are not valid staged artifacts: ${child}`);
      if (childStat.isDirectory()) walk(child, childRelative);
      else if (childStat.isFile()) entries.push(`${childRelative}\0${sha256RegularFile(child)}`);
      else throw new Error(`unsupported staged artifact type: ${child}`);
    }
  };
  walk(path);
  return sha256(`${entries.join('\n')}\n`);
}

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const npm = artifacts => artifacts.filter(a => a.type === 'npm')
  .map(a => [a.id, a.version, a.digest]).sort(([a], [b]) => a.localeCompare(b));

// The Java runtime and migration artifacts do not participate in a Web installation.
export function webInputs(root, verify) {
  const lock = read(join(root, 'application.lock'));
  const receipt = read(join(root, 'release-receipt.json'));
  if (!/^sha256:[a-f0-9]{64}$/.test(lock.identity) || lock.identity !== receipt.lockIdentity)
    throw Error('Core release identity mismatch');
  const packages = npm(lock.artifacts);
  if (!packages.some(([id]) => id === '@auraboot/web-shell') ||
      digest(packages) !== digest(npm(read(join(root, 'artifact-catalog.json')).artifacts)))
    throw Error('Core npm catalog differs from the application lock');
  const web = receipt.web?.digest;
  if (!web || (verify && web !== sha256Path(join(root, 'web')))) throw Error('Core Web digest mismatch');
  return { lock: lock.identity.slice(7), web, key: digest([packages, web, process.platform, process.arch, process.versions.modules]) };
}

// Called under the native runtime owner lock. Neither lookup nor reservation deletes a previous install.
export function webDirectory(state, inputs, start, free = () => {
  const fs = statfsSync(state);
  return fs.bavail * fs.bsize;
}) {
  const installed = readdirSync(state).filter(name => /^web-(?:[ab]|[a-f0-9]{64})$/.test(name));
  const legacy = 'web-' + inputs.lock;
  for (const name of installed) {
    const root = join(state, name);
    if (!lstatSync(root).isDirectory()) throw Error('Invalid Core Web directory: ' + root);
    const ready = join(root, '.ready');
    let fd, marker;
    try {
      fd = openSync(ready, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 128) throw Error('Invalid Core Web marker: ' + ready);
      marker = readFileSync(fd, 'utf8').trim();
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    if (name === legacy || marker === inputs.key) {
      if (start && sha256Path(join(root, 'web-admin/build')) !== inputs.web)
        throw Error('Installed Core Web bytes changed: ' + root);
      return root;
    }
  }
  if (!start) return join(state, legacy);
  const available = ['web-a','web-b'].find(name => !installed.includes(name));
  if (installed.length >= 2 || !available) throw Error('Two Core Web installs retained. Review before retiring an unused directory: ' + state);
  if (free() < 3 * 1024 ** 3) throw Error('Less than 3 GiB free for a new Core Web installation');
  return join(state, available);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [state, root, mode] = process.argv.slice(2);
  const inputs = webInputs(root, mode === 'start');
  process.stdout.write(inputs.key + '\t' + webDirectory(state, inputs, mode === 'start'));
}
