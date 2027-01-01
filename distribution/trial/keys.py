"""Initialize the private Docker volumes once, never repair or rotate live keys."""
import base64
import os
import secrets
from pathlib import Path


def initialize(db, api, web):
    paths = [db/'password', api/'jwt', api/'field', api/'protocol', web/'session']
    ready = api/'ready'
    if ready.exists():
        for path in paths:
            if not path.is_file() or not path.read_text().strip():
                raise RuntimeError('Incomplete key set. Restore the original volumes.')
        return
    if any(path.exists() for path in paths):
        raise RuntimeError('Partial initialization. Restore all volumes together.')
    os.umask(0o077)
    for path in paths:
        value = (base64.b64encode(secrets.token_bytes(32)).decode()
                 if path.name == 'field' else secrets.token_hex(32))
        with path.open('x') as output:
            output.write(value)
        os.chown(path, 1001 if path.parent == web else 1000, -1)
    ready.touch(exist_ok=False)


if __name__ == '__main__':
    initialize(Path('/db-key'), Path('/api-keys'), Path('/web-key'))
