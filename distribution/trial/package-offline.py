"""Package a verified linux/amd64 docker save archive without a hidden .env."""
import argparse
import hashlib
from pathlib import Path
from zipfile import ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
PREFIX = 'auraboot-trial/'
IMAGES = ('db', 'core', 'web')


def package(source, output, release):
    template = (HERE / 'compose.yaml').read_text()
    compose = template.replace('${AURA_REGISTRY:-auraboot-local}', 'auraboot-local')
    if 'AURA_REGISTRY' in compose or any(
            f'image: auraboot-local/trial-{image}:1.0.0-1' not in compose for image in IMAGES):
        raise ValueError('Unexpected image references; review the offline bundle')
    files = {'compose.yaml': compose.encode(), 'README.md': (HERE / 'offline.md').read_bytes()}
    for name in ('LICENSE.txt', 'NOTICE', 'LICENSE-SCOPE.md'):
        files[name] = (release / name).read_bytes()
    with ZipFile(output, 'x') as bundle:
        checks = []
        for name, data in files.items():
            bundle.writestr(ZipInfo(PREFIX + name), data)
            checks.append(f'{hashlib.sha256(data).hexdigest()}  {name}')
        digest = hashlib.sha256()
        with source.open('rb') as stream, bundle.open(
                ZipInfo(PREFIX + 'images.tar.gz'), 'w', force_zip64=True) as target:
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
                target.write(chunk)
        checks.append(f'{digest.hexdigest()}  images.tar.gz')
        bundle.writestr(ZipInfo(PREFIX + 'SHA256SUMS'), '\n'.join(checks) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--release', type=Path, required=True, help='Verified source release directory')
    args = parser.parse_args()
    package(args.archive, args.output, args.release)
