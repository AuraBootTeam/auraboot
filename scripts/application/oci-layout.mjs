import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const LINUX_JRE_BASE = 'eclipse-temurin:21-jre-alpine@sha256:b6ea71e690a72ba240b3d1b5c477410014862f9ea2cc73ab40e41ff21b03ba1c';

function commandExists(command) {
  return spawnSync('which', [command], { stdio: 'ignore' }).status === 0;
}

function createRunnableLayout({ output, rootfs, labels, entrypoint }) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('release OCI images must be built on the self-hosted Linux CI Docker builder (linux/amd64)');
  }
  if (process.env.AURA_OCI_BUILDER && process.env.AURA_OCI_BUILDER !== 'docker') {
    throw new Error('AURA_OCI_BUILDER must be docker; Apple Container and local fallbacks are prohibited');
  }
  if (!commandExists('docker')) throw new Error('Docker buildx is required on the self-hosted Linux CI builder');

  mkdirSync(dirname(output), { recursive: true });
  const context = mkdtempSync(resolve(dirname(output), '.auraboot-image-'));
  const archive = resolve(context, 'image.tar');
  const contextRootfs = resolve(context, 'rootfs');
  const tag = `auraboot-ci-${process.pid}:build`;
  try {
    cpSync(rootfs, contextRootfs, { recursive: true });
    writeFileSync(resolve(context, 'Dockerfile'), [
      `FROM ${LINUX_JRE_BASE}`,
      // Use the same supported musl JRE family as the public Compose runtime.
      // Repair the zlib, OpenSSL and GnuTLS advisories found by the release scan.
      // Keep signed package verification and fail if the exact repair is absent.
      'RUN apk add --no-cache zlib=1.4-r0 openssl=3.5.10-r0 libssl3=3.5.10-r0 libcrypto3=3.5.10-r0 gnutls=3.8.14-r0 busybox=1.37.0-r34 busybox-binsh=1.37.0-r34 ssl_client=1.37.0-r34 libfontenc=1.1.10-r0 sqlite-libs=3.54.1-r1 libexpat=2.11.0-r0 && apk info -v zlib openssl libssl3 libcrypto3 gnutls busybox busybox-binsh ssl_client libfontenc sqlite-libs libexpat',
      'COPY rootfs/ /',
      `ENTRYPOINT ${JSON.stringify(entrypoint)}`,
      '',
    ].join('\n'));

    const labelArgs = Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]);
    execFileSync('docker', [
      'buildx', 'build', '--progress', 'plain',
      '--platform', 'linux/amd64',
      '--tag', tag,
      '--output', `type=oci,dest=${archive}`,
      ...labelArgs,
      context,
    ], { stdio: 'inherit' });

    rmSync(output, { recursive: true, force: true });
    mkdirSync(output, { recursive: true });
    execFileSync('tar', ['-xf', archive, '-C', output]);
    const index = JSON.parse(readFileSync(resolve(output, 'index.json'), 'utf8'));
    const imageDigest = index.manifests?.[0]?.digest;
    if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest ?? '')) {
      throw new Error('OCI builder did not produce a digest-addressed image manifest');
    }
    return imageDigest;
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

/** Create a standards-compliant single-platform OCI image layout from a prepared rootfs. */
export function createOciImageLayout({ output, rootfs, labels = {}, entrypoint = [] }) {
  return createRunnableLayout({ output, rootfs, labels, entrypoint });
}

/** Prepare a rootfs using explicit source-to-destination mappings. */
export function prepareRootfs(mappings) {
  const rootfs = mkdtempSync(resolve(tmpdir(), 'auraboot-rootfs-'));
  for (const { source, destination } of mappings) {
    const target = resolve(rootfs, destination.replace(/^\/+/, ''));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { recursive: true });
  }
  return rootfs;
}
