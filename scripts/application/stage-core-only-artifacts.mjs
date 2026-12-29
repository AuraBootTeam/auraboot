#!/usr/bin/env node
import {hydrateCapsuleOverrides} from './web-shell-capsule.mjs';
import { distributionLicenseFiles, copyDistributionLicenses, copyPackageLicense } from './distribution-licenses.mjs';

import { execFileSync } from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import YAML from 'yaml';

import {
  readStructuredFile,
  resolveApplication,
  sha256Path,
  validateManifest,
  verifyArtifacts,
  canonicalJson,
} from './application-contract.mjs';
import { createOciImageLayout, prepareRootfs } from './oci-layout.mjs';
import {consumePlatformArtifacts} from './platform-artifact-package.mjs';
import {captureCoreWebInputs,coreWebEnvironment,createCoreWebComponent,copyCoreWebComponent,
  coreWebShellEntries,isWebShellPublishableSource,readCoreWebSelection} from './core-web-component.mjs';

const SCRIPT_ROOT = dirname(new URL(import.meta.url).pathname);
const DEFAULT_REPO_ROOT = resolve(SCRIPT_ROOT, '../..');

function parseArgs(argv) {
  const options = { repoRoot: DEFAULT_REPO_ROOT, skipOci: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--repo-root') options.repoRoot = resolve(argv[++index]);
    else if (argument === '--output') options.output = resolve(argv[++index]);
    else if (argument === '--skip-oci') options.skipOci = true;
    else if (argument === '--web-only') options.webOnly = true;
    else if (argument === '--web-platform-archive') options.webArchive = resolve(argv[++index]);
    else if (argument === '--web-platform-source') options.webSource = argv[++index];
    else if (argument === '--web-platform-selection') options.webSelection = resolve(argv[++index]);
    else throw new Error(`unknown argument: ${argument}`);
  }
  if (!options.output) throw new Error('--output is required');
  if(options.webArchive||options.webSource||options.webSelection) {
    if(!options.webArchive||Boolean(options.webSource)===Boolean(options.webSelection)||options.webOnly
      ||(options.webSource&&!/^[a-f0-9]{40}$/.test(options.webSource))
      ||!process.env.AURA_CI_DATASET_INPUTS)throw new Error('Explicit Web archive, original source and frozen dataset receipt required');
  }
  return options;
}

function run(command, args, options = {}) {
  try {
    const output = execFileSync(command, args, {
      cwd: options.cwd,
      env: command === 'pnpm' ? coreWebEnvironment() : process.env,
      encoding: 'utf8',
      stdio: options.capture === false ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    return typeof output === 'string' ? output.trim() : '';
  } catch (error) {
    const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
    throw new Error(`${command} ${args.join(' ')} failed${stderr ? `: ${stderr}` : ''}`, { cause: error });
  }
}

function requirePath(path, label) {
  if (!existsSync(path)) throw new Error(`${label} does not exist: ${path}`);
  return path;
}

function copyArtifact(source, target) {
  requirePath(source, 'artifact input');
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true, errorOnExist: true, force: false });
  return target;
}

function extractTarball(tarball, target) {
  mkdirSync(target, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', target, '--strip-components=1']);
}


function materializeAndBuildCoreWeb({ repoRoot, output, webShell, npmArtifacts }) {
  const workRoot = mkdtempSync(resolve(tmpdir(), 'auraboot-core-web-build-'));
  try {
    extractTarball(webShell, workRoot);
    hydrateCapsuleOverrides(workRoot);
    run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], {
      cwd: workRoot,
      capture: false,
    });
    for (const artifact of npmArtifacts.filter(({ id }) => id !== '@auraboot/web-shell')) {
      const packageRoot = resolve(workRoot, 'web-admin/node_modules', artifact.id);
      rmSync(packageRoot, { recursive: true, force: true });
      extractTarball(artifact.path, packageRoot);
    }
    run('pnpm', ['--dir', 'web-admin', 'build'], { cwd: workRoot, capture: false });
    cpSync(resolve(workRoot, 'web-admin/build'), resolve(output, 'web'), { recursive: true });

    cpSync(resolve(repoRoot, 'scripts/application'), resolve(output, 'bin/application'), {
      recursive: true,
      filter: (candidate) => !/\.(?:test|spec)\.(?:mjs|py)$/.test(candidate),
    });
    cpSync(resolve(repoRoot, 'distribution/application'), resolve(output, 'distribution/application'), {
      recursive: true,
    });
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function sourceRecord(repository, commit) {
  return { repository, commit };
}

function uuidUrnFromSha256(digest) {
  const hex = digest.replace(/^sha256:/, '').slice(0, 32);
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function catalogArtifact({ type, id, version, path, output, repository, commit }) {
  return {
    type,
    id,
    version,
    uri: `${type === 'oci' ? 'oci' : 'artifact'}:${basename(path)}`,
    digest: sha256Path(path),
    localPath: path.slice(output.length + 1),
    source: sourceRecord(repository, commit),
  };
}

function packPluginSdk(repoRoot, destination) {
  mkdirSync(destination, { recursive: true });
  const packageRoot = mkdtempSync(resolve(tmpdir(), 'auraboot-plugin-sdk-pack-'));
  try {
    run(
      'pnpm',
      [
        'exec',
        'tsc',
        '-p',
        'packages/plugin-sdk/tsconfig.json',
        '--tsBuildInfoFile',
        resolve(packageRoot, 'tsconfig.tsbuildinfo'),
      ],
      { cwd: repoRoot, capture: false },
    );
    const sourceRoot = resolve(repoRoot, 'packages/plugin-sdk');
    cpSync(resolve(sourceRoot, 'dist'), resolve(packageRoot, 'dist'), { recursive: true });
    cpSync(resolve(sourceRoot, 'src'), resolve(packageRoot, 'src'), { recursive: true });
    copyFileSync(resolve(sourceRoot, 'README.md'), resolve(packageRoot, 'README.md'));
    copyPackageLicense(sourceRoot, packageRoot);
    const packageManifest = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));
    // The workspace compilation above already emitted dist. This temporary package has no tsconfig.
    delete packageManifest.scripts?.prepack;
    packageManifest.main = './dist/index.js';
    packageManifest.module = './dist/index.js';
    packageManifest.types = './dist/index.d.ts';
    packageManifest.exports = {
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
    };
    packageManifest.dependencies = Object.fromEntries(
      Object.entries(packageManifest.dependencies ?? {}).map(([name, range]) => {
        if (!range.startsWith('workspace:')) return [name, range];
        const directory = name === '@auraboot/dsl-types' ? 'dsl-types' : name === '@auraboot/nav-model' ? 'nav-model' : null;
        if (!directory) throw new Error(`unknown plugin SDK workspace dependency: ${name}`);
        const dependencyManifest = JSON.parse(
          readFileSync(resolve(repoRoot, `packages/${directory}/package.json`), 'utf8'),
        );
        return [name, dependencyManifest.version];
      }),
    );
    writeFileSync(resolve(packageRoot, 'package.json'), `${JSON.stringify(packageManifest, null, 2)}\n`);
    const output = run('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot });
    const tarball = output.split('\n').at(-1);
    return requirePath(resolve(tarball), 'plugin SDK tarball');
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

function packWebShell(repoRoot, destination, version) {
  const sourceRoot = requirePath(resolve(repoRoot, 'web-admin'), 'Web Shell source');
  const packageRoot = mkdtempSync(resolve(tmpdir(), 'auraboot-web-shell-pack-'));
  try {
    for (const entry of coreWebShellEntries) {
      cpSync(resolve(sourceRoot, entry), resolve(packageRoot, 'web-admin', entry), {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: isWebShellPublishableSource,
      });
    }
    const webManifest = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));
    webManifest.scripts = {
      build: 'pnpm typecheck && react-router build && pnpm verify:production-react-runtime',
      typecheck: webManifest.scripts.typecheck,
      'verify:production-react-runtime': webManifest.scripts['verify:production-react-runtime'],
    };
    writeFileSync(resolve(packageRoot, 'web-admin/package.json'), `${JSON.stringify(webManifest, null, 2)}\n`);

    cpSync(resolve(repoRoot, 'packages'), resolve(packageRoot, 'packages'), {
      recursive: true,
      filter: (candidate) => isWebShellPublishableSource(candidate)
        && !/(?:^|\/)dist(?:\/|$)/.test(candidate),
    });
    for (const file of [
      'application-cli.mjs',
      'distribution-licenses.mjs',
      'application-artifact-verifier.mjs',
      'module-history.mjs',
      'module-migrate.mjs',
      'application-contract.mjs',
      'application-graph-adapters.mjs',
      'application-release-control.mjs',
    ]) {
      copyArtifact(
        resolve(repoRoot, 'scripts/application', file),
        resolve(packageRoot, 'scripts/application', file),
      );
    }
    for (const file of [
      'application-lock.schema.json',
      'application-manifest.schema.json',
      'web-contribution.schema.json',
    ]) {
      copyArtifact(
        resolve(repoRoot, 'distribution/application', file),
        resolve(packageRoot, 'distribution/application', file),
      );
    }
    copyFileSync(resolve(repoRoot, 'pnpm-lock.yaml'), resolve(packageRoot, 'pnpm-lock.yaml'));
    copyDistributionLicenses(repoRoot, packageRoot);
    const rootManifest = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
    const workspaceManifest = YAML.parse(readFileSync(resolve(repoRoot, 'pnpm-workspace.yaml'), 'utf8'));
    workspaceManifest.overrides = rootManifest.pnpm?.overrides ?? {};
    writeFileSync(resolve(packageRoot, 'pnpm-workspace.yaml'), YAML.stringify(workspaceManifest));
    writeFileSync(
      resolve(packageRoot, 'pnpm-overrides.json'),
      `${JSON.stringify(rootManifest.pnpm?.overrides ?? {}, null, 2)}\n`,
    );
    writeFileSync(resolve(packageRoot, 'package.json'), `${JSON.stringify({
      name: '@auraboot/web-shell',
      version,
      private: false,
      license: 'SEE LICENSE IN LICENSE.txt',
      type: 'module',
      packageManager: rootManifest.packageManager,
      engines: { node: '>=20' },
      devDependencies: rootManifest.devDependencies,
      pnpm: rootManifest.pnpm,
      scripts: { build: 'pnpm --dir web-admin build' },
      files: [
        'LICENSE.txt', 'NOTICE', 'LICENSE-SCOPE.md', 'LICENSE-LEGACY-2.0.txt',
        'platform/platform-mybatis-compat',
        'pnpm-lock.yaml',
        'pnpm-overrides.json',
        'pnpm-workspace.yaml',
        'distribution',
        'packages',
        'scripts',
        'web-admin',
      ],
    }, null, 2)}\n`);
    const output = run('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot });
    const tarball = output.split('\n').at(-1);
    return requirePath(resolve(tarball), 'Web Shell tarball');
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

function packCompiledPackage(repoRoot, destination, directory, label) {
  mkdirSync(destination, { recursive: true });
  const sourceRoot = resolve(repoRoot, 'packages', directory);
  const packageRoot = mkdtempSync(resolve(tmpdir(), `auraboot-${directory}-pack-`));
  try {
    run(
      'pnpm',
      [
        'exec',
        'tsc',
        '-p',
        `packages/${directory}/tsconfig.json`,
        '--tsBuildInfoFile',
        resolve(packageRoot, 'tsconfig.tsbuildinfo'),
      ],
      { cwd: repoRoot, capture: false },
    );
    cpSync(resolve(sourceRoot, 'dist'), resolve(packageRoot, 'dist'), { recursive: true });
    cpSync(resolve(sourceRoot, 'src'), resolve(packageRoot, 'src'), { recursive: true });
    if (existsSync(resolve(sourceRoot, 'README.md'))) {
      copyFileSync(resolve(sourceRoot, 'README.md'), resolve(packageRoot, 'README.md'));
    }
    copyPackageLicense(sourceRoot, packageRoot);
    const packageManifest = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));
    // The workspace compilation above already emitted dist. This temporary package has no tsconfig.
    delete packageManifest.scripts?.prepack;
    packageManifest.main = './dist/index.js';
    packageManifest.module = './dist/index.js';
    packageManifest.types = './dist/index.d.ts';
    packageManifest.exports = {
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        default: './dist/index.js',
      },
    };
    packageManifest.dependencies = Object.fromEntries(
      Object.entries(packageManifest.dependencies ?? {}).map(([name, range]) => {
        if (!range.startsWith('workspace:')) return [name, range];
        const dependencyDirectory = name === '@auraboot/dsl-types' ? 'dsl-types' : null;
        if (!dependencyDirectory) throw new Error(`unknown ${label} workspace dependency: ${name}`);
        const dependencyManifest = JSON.parse(
          readFileSync(resolve(repoRoot, `packages/${dependencyDirectory}/package.json`), 'utf8'),
        );
        return [name, dependencyManifest.version];
      }),
    );
    writeFileSync(resolve(packageRoot, 'package.json'), `${JSON.stringify(packageManifest, null, 2)}\n`);
    const packed = run('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot });
    return requirePath(resolve(packed.split('\n').at(-1)), `${label} tarball`);
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

function packUi(repoRoot, destination) {
  mkdirSync(destination, { recursive: true });
  const packageRoot = mkdtempSync(resolve(tmpdir(), 'auraboot-ui-pack-'));
  const sourceRoot = resolve(repoRoot, 'packages/ui');
  try {
    run('pnpm', ['exec', 'tsc', '-p', 'packages/ui/tsconfig.json', '--tsBuildInfoFile', resolve(packageRoot, 'tsconfig.tsbuildinfo')], {
      cwd: repoRoot,
      capture: false,
    });
    cpSync(resolve(sourceRoot, 'dist'), resolve(packageRoot, 'dist'), { recursive: true });
    cpSync(resolve(sourceRoot, 'src'), resolve(packageRoot, 'src'), { recursive: true });
    copyFileSync(resolve(sourceRoot, 'README.md'), resolve(packageRoot, 'README.md'));
    copyPackageLicense(sourceRoot, packageRoot);
    const packageManifest = JSON.parse(readFileSync(resolve(sourceRoot, 'package.json'), 'utf8'));
    packageManifest.main = './dist/index.js';
    packageManifest.module = './dist/index.js';
    packageManifest.types = './dist/index.d.ts';
    packageManifest.exports = {
      '.': { types: './dist/index.d.ts', import: './dist/index.js', default: './dist/index.js' },
      './toast': { types: './dist/toast.d.ts', import: './dist/toast.js', default: './dist/toast.js' },
    };
    writeFileSync(resolve(packageRoot, 'package.json'), `${JSON.stringify(packageManifest, null, 2)}\n`);
    const packed = run('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot });
    return requirePath(resolve(packed.split('\n').at(-1)), 'UI tarball');
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

function packSourceFacade(repoRoot, destination, directory, label) {
  mkdirSync(destination, { recursive: true });
  const sourceRoot = resolve(repoRoot, 'packages', directory);
  const packageRoot = mkdtempSync(resolve(tmpdir(), `auraboot-${directory}-pack-`));
  try {
    cpSync(resolve(sourceRoot, 'src'), resolve(packageRoot, 'src'), { recursive: true });
    copyFileSync(resolve(sourceRoot, 'package.json'), resolve(packageRoot, 'package.json'));
    copyPackageLicense(sourceRoot, packageRoot);
    const packed = run('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot });
    return requirePath(resolve(packed.split('\n').at(-1)), `${label} tarball`);
  } finally {
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

/** Stage independently versioned Web packages without relabeling an existing backend. */
function stageWebPackages({ repoRoot, output, version, repository, commit, manifest }) {
  mkdirSync(output, { recursive: false });
  const npmRoot = resolve(output, 'npm');
  const inputs = [
    { id: '@auraboot/dsl-types', version: manifest.platform.webPackages.find(item => item.package === '@auraboot/dsl-types').version, path: packCompiledPackage(repoRoot, npmRoot, 'dsl-types', 'DSL types') },
    { id: '@auraboot/nav-model', version: '0.0.1', path: packCompiledPackage(repoRoot, npmRoot, 'nav-model', 'navigation model') },
    { id: '@auraboot/plugin-sdk', version: manifest.platform.pluginSdk, path: packPluginSdk(repoRoot, npmRoot) },
    { id: '@auraboot/ui', version: '1.0.0', path: packUi(repoRoot, npmRoot) },
    { id: '@auraboot/dsl-runtime', version, path: packSourceFacade(repoRoot, npmRoot, 'dsl-runtime', 'DSL runtime') },
    { id: '@auraboot/designer-sdk', version, path: packSourceFacade(repoRoot, npmRoot, 'designer-sdk', 'designer SDK') },
    { id: '@auraboot/web-testkit', version, path: packSourceFacade(repoRoot, npmRoot, 'web-testkit', 'Web testkit') },
    { id: '@auraboot/web-shell', version, path: packWebShell(repoRoot, npmRoot, version) },
  ];
  const catalog = { schemaVersion: 1, artifacts: inputs.map(input => catalogArtifact({ ...input, type: 'npm', output, repository, commit })) };
  writeFileSync(resolve(output, 'artifact-catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(resolve(output, 'release-receipt.json'), `${JSON.stringify({
    schemaVersion: 1, source: sourceRecord(repository, commit), scope: 'web-packages-only',
    artifacts: catalog.artifacts,
    verification: { archiveChecksums: 'sha256-recorded', applicationBuild: 'not-run', backend: 'not-staged', image: 'not-staged' },
  }, null, 2)}\n`);
  console.log(`Staged ${inputs.length} Web package artifacts from ${commit}; no runtime, application build or image staged.`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { repoRoot, output } = options;
  if (existsSync(output)) throw new Error(`output already exists: ${output}`);

  const dirty = run('git', ['status', '--porcelain'], { cwd: repoRoot });
  if (dirty) throw new Error('refusing to stage artifacts from a dirty Git worktree');

  const commit = run('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
  const repository = run('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot });
  const version = readFileSync(resolve(repoRoot, 'VERSION'), 'utf8').trim();
  const manifestPath = resolve(repoRoot, 'distribution/application/examples/core-only/app.yaml');
  const manifest = validateManifest(readStructuredFile(manifestPath));
  const dslVersion = JSON.parse(readFileSync(resolve(repoRoot, 'packages/dsl-types/package.json'), 'utf8')).version;
  if (manifest.platform.webPackages.find(item => item.package === '@auraboot/dsl-types')?.version !== dslVersion)
    throw new Error('DSL types package must match the platform manifest');
  const candidatePath = resolve(repoRoot, 'distribution/application/examples/core-only/release-candidate.json');
  const candidate = existsSync(candidatePath) ? JSON.parse(readFileSync(candidatePath, 'utf8')) : undefined;
  if (!candidate || candidate.schemaVersion !== 1 || candidate.version !== version
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
    || candidate.id !== `v${version}` || candidate.phase !== 'stable'
    || manifest.app.version !== version
    || candidate.status !== 'unpublished' || candidate.targetPlatform !== 'linux-amd64'
    || candidate.licenseFile !== 'LICENSE.txt' || candidate.noticeFile !== 'NOTICE') {
    throw new Error('Stable release must match VERSION and remain explicitly unpublished');
  }
  for (const [name, actual] of Object.entries({
    runtime: manifest.platform.runtime,
    pluginApi: manifest.platform.pluginApi,
    webShell: manifest.platform.webShell,
  })) {
    if (actual !== version) throw new Error(`${name} version ${actual} does not match VERSION ${version}`);
  }

  if (options.webOnly) {
    stageWebPackages({ repoRoot, output, version, repository, commit, manifest });
    return;
  }

  const webBefore=captureCoreWebInputs(repoRoot);
  let selectedWeb=null,selectedRoot=null;
  if(options.webArchive) {
    selectedRoot=mkdtempSync(resolve(tmpdir(),'auraboot-selected-web-'));
    try {
      const original=resolve(selectedRoot,'platform');
      const datasetReceiptSha256=sha256Path(process.env.AURA_CI_DATASET_INPUTS).slice(7);
      const selected=options.webSelection?readCoreWebSelection({archive:options.webArchive,
        selection:options.webSelection,inputs:process.env.AURA_CI_DATASET_INPUTS}):null;
      if(selected)options.webSource=selected.document.source.commit;
      const consumption=await consumePlatformArtifacts({archive:options.webArchive,inputs:process.env.AURA_CI_DATASET_INPUTS,
        destination:original,coreCommit:options.webSource});
      selectedWeb={root:original,consumption,
        receipt:JSON.parse(readFileSync(resolve(original,'release-receipt.json'),'utf8')),
        catalog:JSON.parse(readFileSync(resolve(original,'artifact-catalog.json'),'utf8')),
        datasetReceiptSha256,...(selected?{selectionSha256:selected.selectionSha256,selection:selected.document}:{})};
      if(selected&&(selected.document.lockIdentity!==consumption.lockIdentity
        ||canonicalJson(selected.document.source)!==canonicalJson(consumption.source)
        ||canonicalJson(selected.document.source)!==canonicalJson(selectedWeb.receipt.webComponent?.source)
        ||selected.document.inputDigest!==selectedWeb.receipt.webComponent?.inputDigest
        ||selected.document.componentDigest!=='sha256:'+createHash('sha256')
          .update(canonicalJson(selectedWeb.receipt.webComponent)).digest('hex')))
        throw new Error('Frozen Web selection differs from the original platform component');
      if(datasetReceiptSha256!==sha256Path(process.env.AURA_CI_DATASET_INPUTS).slice(7))
        throw new Error('Frozen Web dataset receipt changed during consumption');
      // Reject an unusable selection before compiling any backend.
      if(selectedWeb.receipt.webComponent?.inputDigest!==webBefore.inputDigest)
        throw new Error('Selected Web effective inputs differ or are missing; no build fallback');
    } catch(error) {
      // CATCH: non-transactional extraction cleanup; retain the original failure.
      rmSync(selectedRoot,{recursive:true,force:true});throw error;
    }
  }

  try {
  // Never attach the current Git identity to whatever happens to be left in
  // platform/build/libs. Release staging must create the runtime bytes from the
  // clean worktree it just identified, so a previous checkout cannot leak into
  // an otherwise valid lock and receipt.
  run(resolve(repoRoot, 'platform/gradlew'), [
    '-p', resolve(repoRoot, 'platform'),
    'clean', 'bootJar', '--no-daemon', '-x', 'test',
  ], { cwd: repoRoot, capture: false });

  mkdirSync(output, { recursive: false });
  copyFileSync(manifestPath, resolve(output, 'app.yaml'));
  copyDistributionLicenses(repoRoot, output);
  copyFileSync(resolve(repoRoot, 'distribution/application/native-install.md'), resolve(output, 'INSTALL.md'));
  mkdirSync(resolve(output, 'bin/lib'), { recursive: true });
  copyFileSync(resolve(repoRoot, 'scripts/lib/runtime-process-owner.sh'), resolve(output, 'bin/lib/runtime-process-owner.sh'));

  const runtime = copyArtifact(
    resolve(repoRoot, `platform/build/libs/AuraBoot-${version}-boot.jar`),
    resolve(output, `runtime/AuraBoot-${version}-boot.jar`),
  );
  const pluginApi = copyArtifact(
    resolve(repoRoot, `platform/platform-plugin-api/build/libs/platform-plugin-api-${version}.jar`),
    resolve(output, `maven/platform-plugin-api-${version}.jar`),
  );
  let webSelection=null,webArtifacts=[];
  if(selectedWeb) {
    webSelection=copyCoreWebComponent({...selectedWeb,destination:output,current:webBefore});
    webArtifacts=webSelection.webComponent.artifacts;
    cpSync(resolve(repoRoot,'scripts/application'),resolve(output,'bin/application'),{
      recursive:true,filter:candidate=>!/\.(?:test|spec)\.(?:mjs|py)$/.test(candidate)});
    cpSync(resolve(repoRoot,'distribution/application'),resolve(output,'distribution/application'),{recursive:true});
  }
  const npmRoot = resolve(output, 'npm');
  const selectedNpm=id=>webArtifacts.find(artifact=>artifact.id===id)?.localPath;
  const existingNpm=id=>selectedWeb?requirePath(resolve(output,selectedNpm(id)),id):null;
  const dslTypes = existingNpm('@auraboot/dsl-types') || packCompiledPackage(repoRoot, npmRoot, 'dsl-types', 'DSL types');
  const navModel = existingNpm('@auraboot/nav-model') || packCompiledPackage(repoRoot, npmRoot, 'nav-model', 'navigation model');
  const pluginSdk = existingNpm('@auraboot/plugin-sdk') || packPluginSdk(repoRoot, npmRoot);
  const ui = existingNpm('@auraboot/ui') || packUi(repoRoot, npmRoot);
  const dslRuntime = existingNpm('@auraboot/dsl-runtime') || packSourceFacade(repoRoot, npmRoot, 'dsl-runtime', 'DSL runtime');
  const designerSdk = existingNpm('@auraboot/designer-sdk') || packSourceFacade(repoRoot, npmRoot, 'designer-sdk', 'designer SDK');
  const webTestkit = existingNpm('@auraboot/web-testkit') || packSourceFacade(repoRoot, npmRoot, 'web-testkit', 'Web testkit');
  const webShell = existingNpm('@auraboot/web-shell') || packWebShell(repoRoot, npmRoot, version);
  const coreMigrations = copyArtifact(
    resolve(repoRoot, 'platform/src/main/resources/db/migration/core'),
    resolve(output, 'migrations/core'),
  );
  const coreMeta = copyArtifact(resolve(repoRoot, 'plugins/core-meta'), resolve(output, 'config/core-meta'));
  const pageManager = copyArtifact(resolve(repoRoot, 'plugins/page-manager'), resolve(output, 'config/page-manager'));
  const orgManagement = copyArtifact(
    resolve(repoRoot, 'plugins/org-management'),
    resolve(output, 'config/org-management'),
  );
  const coreOwnership = copyArtifact(
    resolve(repoRoot, 'plugins/core-ownership'),
    resolve(output, 'config/core-ownership'),
  );
  const coreAurabot = copyArtifact(
    resolve(repoRoot, 'plugins/core-aurabot'),
    resolve(output, 'config/core-aurabot'),
  );
  const agentControlPlane = copyArtifact(
    resolve(repoRoot, 'plugins/agent-control-plane'),
    resolve(output, 'config/agent-control-plane'),
  );
  const coreAnnouncement = copyArtifact(
    resolve(repoRoot, 'plugins/core-announcement'),
    resolve(output, 'config/core-announcement'),
  );
  const platformAdmin = copyArtifact(
    resolve(repoRoot, 'plugins/platform-admin'),
    resolve(output, 'config/platform-admin'),
  );
  const coreDecisionops = copyArtifact(
    resolve(repoRoot, 'plugins/core-decisionops'),
    resolve(output, 'config/core-decisionops'),
  );
  const showcase = copyArtifact(
    resolve(repoRoot, 'plugins/showcase'),
    resolve(output, 'config/showcase'),
  );
  if(!selectedWeb)materializeAndBuildCoreWeb({
    repoRoot,
    output,
    webShell,
    npmArtifacts: [
      { id: '@auraboot/web-shell', path: webShell },
      { id: '@auraboot/dsl-types', path: dslTypes },
      { id: '@auraboot/nav-model', path: navModel },
      { id: '@auraboot/plugin-sdk', path: pluginSdk },
      { id: '@auraboot/ui', path: ui },
      { id: '@auraboot/dsl-runtime', path: dslRuntime },
      { id: '@auraboot/designer-sdk', path: designerSdk },
      { id: '@auraboot/web-testkit', path: webTestkit },
    ],
  });
  const deploymentScript = copyArtifact(
    resolve(repoRoot, 'scripts/application/auraboot-core-env.sh'),
    resolve(output, 'bin/auraboot-core-env.sh'),
  );
  // The OCI layout needs the linux/amd64 Docker builder (see oci-layout.mjs).
  // `--skip-oci` stages the runnable artifact set (jar, migrations, config, web,
  // npm, env script) without the image so non-Linux cold starts can build and
  // run host-first; image-based flows (the release gate) must NOT pass it.
  let runtimeImage = null;
  let runtimeImageDigest = null;
  if (!options.skipOci) {
    runtimeImage = resolve(output, 'oci/auraboot-runtime');
    const runtimeRootfs = prepareRootfs([
      { source: runtime, destination: '/opt/auraboot/runtime/application.jar' },
      { source: resolve(output, 'LICENSE.txt'), destination: '/opt/auraboot/LICENSE.txt' },
      { source: resolve(output, 'NOTICE'), destination: '/opt/auraboot/NOTICE' },
      ...distributionLicenseFiles.filter((name) => !['LICENSE.txt', 'NOTICE'].includes(name))
        .map((name) => ({ source: resolve(output, name), destination: `/opt/auraboot/${name}` })),
      { source: coreMigrations, destination: '/opt/auraboot/migrations/core' },
      { source: coreMeta, destination: '/opt/auraboot/config/core-meta' },
      { source: pageManager, destination: '/opt/auraboot/config/page-manager' },
      { source: platformAdmin, destination: '/opt/auraboot/config/platform-admin' },
      { source: orgManagement, destination: '/opt/auraboot/config/org-management' },
      { source: coreOwnership, destination: '/opt/auraboot/config/core-ownership' },
      { source: coreAnnouncement, destination: '/opt/auraboot/config/core-announcement' },
      { source: coreDecisionops, destination: '/opt/auraboot/config/core-decisionops' },
      { source: showcase, destination: '/opt/auraboot/config/showcase' },
      { source: resolve(output, 'web'), destination: '/opt/auraboot/web' },
      { source: deploymentScript, destination: '/opt/auraboot/bin/auraboot-core-env.sh' },
      { source: resolve(output, 'app.yaml'), destination: '/opt/auraboot/app.yaml' },
    ]);
    runtimeImageDigest = createOciImageLayout({
      output: runtimeImage,
      rootfs: runtimeRootfs,
      entrypoint: ['java', '-jar', '/opt/auraboot/runtime/application.jar'],
      labels: {
        'org.opencontainers.image.title': 'auraboot-runtime',
        'org.opencontainers.image.version': version,
        'org.opencontainers.image.revision': commit,
      },
    });
    rmSync(runtimeRootfs, { recursive: true, force: true });
  }

  const artifactInputs = [
    { type: 'runtime', id: 'com.auraboot:runtime', version, path: runtime },
    { type: 'maven', id: 'com.auraboot:platform-plugin-api', version, path: pluginApi },
    { type: 'npm', id: '@auraboot/web-shell', version, path: webShell },
    { type: 'npm', id: '@auraboot/dsl-types', version: manifest.platform.webPackages.find(item => item.package === '@auraboot/dsl-types').version, path: dslTypes },
    { type: 'npm', id: '@auraboot/nav-model', version: '0.0.1', path: navModel },
    { type: 'npm', id: '@auraboot/plugin-sdk', version: manifest.platform.pluginSdk, path: pluginSdk },
    { type: 'npm', id: '@auraboot/ui', version: '1.0.0', path: ui },
    { type: 'npm', id: '@auraboot/dsl-runtime', version, path: dslRuntime },
    { type: 'npm', id: '@auraboot/designer-sdk', version, path: designerSdk },
    { type: 'npm', id: '@auraboot/web-testkit', version, path: webTestkit },
    { type: 'migration', id: 'core', version, path: coreMigrations },
    { type: 'config', id: 'core-meta', version, path: coreMeta },
    { type: 'config', id: 'page-manager', version, path: pageManager },
    { type: 'config', id: 'platform-admin', version: JSON.parse(readFileSync(resolve(platformAdmin, 'plugin.json'), 'utf8')).version, path: platformAdmin },
    { type: 'config', id: 'org-management', version, path: orgManagement },
    { type: 'config', id: 'core-ownership', version, path: coreOwnership },
    { type: 'config', id: 'core-aurabot', version: JSON.parse(readFileSync(resolve(repoRoot, 'plugins/core-aurabot/plugin.json'), 'utf8')).version, path: coreAurabot },
    { type: 'config', id: 'agent-control-plane', version: JSON.parse(readFileSync(resolve(repoRoot, 'plugins/agent-control-plane/plugin.json'), 'utf8')).version, path: agentControlPlane },
    { type: 'config', id: 'core-announcement', version: JSON.parse(readFileSync(resolve(coreAnnouncement, 'plugin.json'), 'utf8')).version, path: coreAnnouncement },
    { type: 'config', id: 'core-decisionops', version: '1.0.0', path: coreDecisionops },
    { type: 'config', id: 'showcase', version: '1.0.0', path: showcase },
    ...(runtimeImage ? [{ type: 'oci', id: 'auraboot-runtime', version, path: runtimeImage }] : []),
  ];
  const catalog = {
    schemaVersion: 1,
    artifacts: artifactInputs.map((artifact) => artifact.type==='npm'&&selectedWeb
      ? webArtifacts.find(item=>item.id===artifact.id) : catalogArtifact({
      ...artifact,
      output,
      repository,
      commit,
    })),
  };
  const lock = resolveApplication(manifest, catalog, { skipImage: options.skipOci });
  verifyArtifacts(lock, { artifactRoot: output });
  const webAfter=captureCoreWebInputs(repoRoot);
  if(JSON.stringify(webBefore)!==JSON.stringify(webAfter))throw new Error('Core Web inputs changed during staging');
  if(selectedWeb&&(selectedWeb.datasetReceiptSha256!==sha256Path(process.env.AURA_CI_DATASET_INPUTS).slice(7)
    ||selectedWeb.consumption.archive.sha256!==sha256Path(options.webArchive).slice(7)
    ||(options.webSelection&&selectedWeb.selectionSha256!==sha256Path(options.webSelection).slice(7))))
    throw new Error('Frozen Web selection changed during staging');
  const webProof=webSelection||{webComponent:createCoreWebComponent({root:output,catalog,before:webBefore,after:webAfter})};
  writeFileSync(resolve(output, 'artifact-catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(resolve(output, 'application.lock'), `${JSON.stringify(lock, null, 2)}\n`);
  writeFileSync(resolve(output, 'app.resolved.yaml'), YAML.stringify(manifest));
  const sbom = resolve(output, 'sbom.cdx.json');
  writeFileSync(sbom, `${JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: uuidUrnFromSha256(lock.identity),
    version: 1,
    metadata: { component: { type: 'application', name: 'auraboot-runtime', version } },
    components: catalog.artifacts.map((artifact) => ({
      type: artifact.type === 'npm' ? 'library' : 'file',
      name: artifact.id,
      version: artifact.version,
      hashes: [{ alg: 'SHA-256', content: artifact.digest.slice('sha256:'.length) }],
    })),
  }, null, 2)}\n`);
  writeFileSync(
    resolve(output, 'release-receipt.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      source: sourceRecord(repository, commit),
      ...(candidate ? { candidate } : {}),
      ...webProof,
      application: lock.application,
      manifestDigest: lock.manifestDigest,
      lockIdentity: lock.identity,
      graphDigest: lock.composition.graphDigest,
      verification: { resolver: 'application-contract-v1', checksum: 'sha256', result: 'PASS' },
      image: { id: 'auraboot-runtime', digest: runtimeImageDigest, layout: 'oci/auraboot-runtime' },
      sbom: { format: 'CycloneDX-1.5', path: 'sbom.cdx.json', digest: sha256Path(sbom) },
      web: { path: 'web', digest: sha256Path(resolve(output, 'web')) },
      deploymentScript: {
        path: 'bin/auraboot-core-env.sh',
        digest: sha256Path(deploymentScript),
      },
      artifacts: lock.artifacts.map(({ type, id, version: artifactVersion, digest, localPath }) => ({
        type,
        id,
        version: artifactVersion,
        digest,
        localPath,
      })),
    }, null, 2)}\n`,
  );
  writeFileSync(
    resolve(output, 'staging-summary.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      source: sourceRecord(repository, commit),
      application: lock.application,
      lockIdentity: lock.identity,
      graphDigest: lock.composition.graphDigest,
      artifactCount: lock.artifacts.length,
      catalogArtifactCount: catalog.artifacts.length,
    }, null, 2)}\n`,
  );
  process.stdout.write(`${JSON.stringify({
    status: 'PASS',
    output,
    commit,
    lockIdentity: lock.identity,
    graphDigest: lock.composition.graphDigest,
    artifactCount: lock.artifacts.length,
    catalogArtifactCount: catalog.artifacts.length,
  }, null, 2)}\n`);
  } finally {
    if(selectedRoot)rmSync(selectedRoot,{recursive:true,force:true});
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`core-only artifact staging failed: ${error.message}\n`);
  process.exitCode = 1;
}
