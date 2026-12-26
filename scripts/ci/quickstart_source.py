"""Package a pinned Git tree with checksums for the public Docker inputs."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def package(repo, destination, prefix):
    if not prefix or Path(prefix).name != prefix or prefix in ('.', '..'):
        raise ValueError('Expected one archive directory')
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repo, text=True).strip()
    required = {'platform/src/main/resources/db/snapshots/schema-current.sql',
                'scripts/docker/postgres-init.sh', 'scripts/docker/postgres-health.sh'}
    files = {}
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / 'source.tar'
        subprocess.run(['git', '-c', 'tar.umask=0022', 'archive', '--format=tar',
                        '--prefix=' + prefix + '/', '--output=' + str(raw), commit], cwd=repo, check=True)
        with tarfile.open(raw, 'r') as archive:
            for member in archive.getmembers():
                name = member.name[len(prefix)+1:]
                if name == '.auraboot-source.json' or not (member.isdir() or member.isfile()):
                    raise ValueError('Invalid source entry: ' + name)
                if member.isfile() and (name.startswith('plugins/') or name in required):
                    files[name] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
            if not required.issubset(files) or not any(n.startswith('plugins/') for n in files):
                raise ValueError('Incomplete public inputs')
            data = json.dumps(dict(commit=commit, files=files), sort_keys=True).encode()
            info = tarfile.TarInfo(prefix + '/.auraboot-source.json')
            info.size = len(data)
        with tarfile.open(raw, 'a') as archive:
            archive.addfile(info, io.BytesIO(data))
        with raw.open('rb') as src, destination.open('xb') as out:
            with gzip.GzipFile(filename='', fileobj=out, mode='wb', mtime=0, compresslevel=6) as gz:
                shutil.copyfileobj(src, gz)


def unpack_for_ci(repo, target, prefix, *, native=False):
    """Build both suites from the same exported bytes, never from dirty local files."""
    target.mkdir(mode=0o700)
    artifact = target / (prefix + '-source.tar.gz')
    package(repo, artifact, prefix)
    digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    subprocess.run(['tar', 'xzf', str(artifact)], cwd=target, check=True)
    tree = target / prefix
    manifest = tree / '.auraboot-source.json'
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repo, text=True).strip()
    if json.loads(manifest.read_bytes())['commit'] != commit or (tree / '.git').exists():
        raise ValueError('Unexpected source archive identity')
    if native:
        # Native staging verifies a clean Git index, exact commit and original remote.
        # Attach metadata only. Never check out or replace extracted files.
        metadata = target / 'metadata'
        subprocess.run(['git', 'clone', '--quiet', '--shared', '--no-checkout', str(repo),
                        str(metadata)], check=True)
        (metadata / '.git').rename(tree / '.git')
        manifest.rename(target / manifest.name)
        origin = subprocess.check_output(['git', 'remote', 'get-url', 'origin'], cwd=repo, text=True).strip()
        subprocess.run(['git', 'remote', 'set-url', 'origin', origin], cwd=tree, check=True)
        subprocess.run(['git', 'read-tree', 'HEAD'], cwd=tree, check=True)
        if (subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=tree, text=True).strip() != commit
                or subprocess.check_output(['git', 'status', '--porcelain'], cwd=tree)):
            raise ValueError('Extracted source differs from the frozen Git tree')
    receipt = dict(commit=commit, sha256=digest, native=native, directory=str(tree))
    (target / 'source.json').write_text(json.dumps(receipt, indent=2))
    return tree


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--prefix', required=True)
    parser.add_argument('--native-ci', action='store_true')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    if args.native_ci:
        print(unpack_for_ci(root, args.destination.resolve(), args.prefix, native=True))
    else:
        package(root, args.destination, args.prefix)
