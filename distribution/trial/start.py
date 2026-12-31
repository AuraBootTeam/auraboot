"""Single-use local installer. Hand the web port to the actual BFF after setup."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs
from urllib.request import urlopen

BASE = 'http://127.0.0.1:6443'
ROOT = Path(__file__).parent
STATE = ROOT / 'state'
PORT = int(os.getenv('AURABOOT_PORT', '3000'))
HOSTS = {f'{host}:{PORT}' for host in ('localhost', '127.0.0.1')}
TOKEN = secrets.token_urlsafe(32)


def initialized():
    with urlopen(BASE + '/api/bootstrap/status', timeout=15) as response:
        value = json.load(response)['data']['initialized']
    if type(value) is not bool:
        raise ValueError('Unknown bootstrap status')
    return value


def install(form):
    mode = form['mode']
    if initialized():
        raise RuntimeError('Already initialized')
    (STATE / 'started').touch(exist_ok=False)
    env = dict(os.environ, ADMIN_EMAIL=form['email'], ADMIN_PASSWORD=form['password'],
               COMPANY_NAME=form['company'], BACKEND_URL=BASE, AURA_DEMO_REQUIRE_EMPTY='1',
               DELIVERY_EVIDENCE_ROOT=str(STATE/'receipts'),
               DELIVERY_SAMPLE_PASSWORD='Aa9!' + secrets.token_hex(12),
               FRONTEND_BASE_URL=f'http://localhost:{PORT}')
    command = (['bash', str(ROOT/'scripts/project-delivery-demo.sh')] if mode == 'demo'
               else ['bash', str(ROOT/'scripts/quickstart.sh'), '--platform-only'])
    # Keep raw API responses and credentials out of Docker logs.
    with subprocess.Popen(command, env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) as child:
        for line in child.stdout:
            if 'plugin reference integrity' in line or 'admin created' in line:
                print('Administrator created' if 'admin created' in line else 'References verified', flush=True)
        if child.wait():
            raise RuntimeError('Initialization did not complete')
    if not initialized():
        raise RuntimeError('Bootstrap not persisted')
    (STATE/'completed').write_text(mode)


class Setup(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *args):
        pass

    def reply(self, code, text, locale=None):
        data = text.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; "
                         f"script-src 'nonce-{TOKEN}'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'")
        if locale:
            self.send_header('Set-Cookie', f'locale={locale}; Path=/; SameSite=Lax; Max-Age=31536000')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get('Host') not in HOSTS | {'127.0.0.1:3000'}:
            return self.reply(403, 'Use localhost.')
        if self.path != '/':
            return self.reply(404, 'Setup in progress')
        self.reply(200, (ROOT/'setup.html').read_text().replace('__TOKEN__', TOKEN))

    def do_POST(self):
        host = self.headers.get('Host')
        if (host not in HOSTS or self.headers.get('Origin') != 'http://' + host
                or self.path != '/install' or self.headers.get_content_type() != 'application/x-www-form-urlencoded'):
            return self.reply(403, 'Use localhost.')
        try:
            length = int(self.headers['Content-Length'])
            if not 0 < length <= 4096:
                raise ValueError()
            fields = parse_qs(self.rfile.read(length).decode(), max_num_fields=6, strict_parsing=True)
            form = {k: v[0] for k, v in fields.items() if len(v) == 1}
            if (form['token'] != TOKEN or form['mode'] not in ('demo', 'blank')
                    or form['lang'] not in ('zh-CN', 'en-US') or not form['company'].strip()
                    or '@' not in form['email'] or not 12 <= len(form['password'].encode()) <= 64
                    or any('\x00' in v for v in form.values())):
                raise ValueError()
        except (TypeError, ValueError, KeyError):
            return self.reply(400, 'Please check the form.')
        try:
            install(form)
        except Exception as error:
            print('Setup stopped:', type(error).__name__, flush=True)
            return self.reply(409, 'Setup incomplete. Keep the volumes and check docker compose logs.')
        self.server.done = True
        self.reply(200, 'OK', form['lang'])


def main():
    os.umask(0o077)
    if (STATE/'completed').exists():
        if not initialized():
            raise RuntimeError('Missing database. Restore all original volumes together.')
    else:
        if (STATE/'started').exists() or initialized():
            raise RuntimeError('Incomplete or existing installation. No automatic import.')
        with HTTPServer(('', 3000), Setup) as server:
            server.done = False
            while not server.done:
                server.handle_request()
    os.environ['SESSION_SECRET'] = Path('/web-key/session').read_text().strip()
    os.execvp(sys.argv[1], sys.argv[1:])


if __name__ == '__main__':
    main()
