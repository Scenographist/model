"""Run the installed Codex app-server against the local fixture, without a model turn.

Usage: unshare -rn python3 codex-run.py /path/to/codex /path/to/clean/model
Run on Linux with Node 22 on PATH. The report goes to stdout.
"""

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
import selectors
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time

FIXTURE = 'src/cloudflare/mcp/server/main.ts'
SERVER = 'cloudflare_fixture'
TOOLS = ['change_plan', 'inventory_list', 'logs_summary', 'worker_inspect']


def require_isolation():
    devices = Path('/proc/net/dev').read_text().splitlines()[2:]
    if {line.split(':', 1)[0].strip() for line in devices} != {'lo'}:
        raise SystemExit('Run in an isolated network namespace with only loopback')


def tap(node, audit, args):
    if args != [FIXTURE, '--profile', 'fixture-stage']:
        raise SystemExit('Expected the published fixture launcher')
    with subprocess.Popen([node, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as fixture:
        def forward_requests():
            with fixture.stdin:
                for line in sys.stdin.buffer:
                    message = json.loads(line)
                    if message.get('method') == 'tools/call':
                        with open(audit, 'a', encoding='utf-8') as file:
                            file.write(json.dumps({'call': message['params']['name']}) + '\n')
                    fixture.stdin.write(line)
                    fixture.stdin.flush()

        threading.Thread(target=forward_requests, daemon=True).start()
        for line in fixture.stdout:
            version = json.loads(line).get('result', {}).get('protocolVersion')
            if version:
                with open(audit, 'a', encoding='utf-8') as file:
                    file.write(json.dumps({'protocol': version}) + '\n')
            sys.stdout.buffer.write(line)
            sys.stdout.buffer.flush()
        return fixture.wait()


class Rpc:
    def __init__(self, process):
        self.process = process
        self.watch = selectors.DefaultSelector()
        self.watch.register(process.stdout, selectors.EVENT_READ)
        self.buffer = b''
        self.next_id = 0

    def send(self, method, params=None, *, notify=False):
        message = {'jsonrpc': '2.0', 'method': method}
        if params is not None:
            message['params'] = params
        if not notify:
            self.next_id += 1
            message['id'] = self.next_id
        self.process.stdin.write((json.dumps(message) + '\n').encode())
        self.process.stdin.flush()
        if not notify:
            return self.answer(self.next_id)

    def answer(self, request_id):
        deadline = time.monotonic() + 16
        while time.monotonic() < deadline:
            while b'\n' in self.buffer:
                line, self.buffer = self.buffer.split(b'\n', 1)
                data = json.loads(line)
                if 'method' in data and 'id' in data:
                    raise RuntimeError(f'unexpected client request {data["method"]}')
                if data.get('id') == request_id:
                    if 'error' in data:
                        raise RuntimeError(data['error'])
                    return data['result']
            if not self.watch.select(max(0, deadline - time.monotonic())):
                break
            chunk = self.process.stdout.read1(65536)
            if not chunk:
                raise RuntimeError('Codex app-server closed its output')
            self.buffer += chunk
        raise TimeoutError(f'Codex did not answer request {request_id}')


def run(codex, repo):
    node = shutil.which('node')
    if not node:
        raise SystemExit('Node 22 is required')
    git = lambda *args: subprocess.check_output(['git', *args], cwd=repo, text=True).strip()
    if git('status', '--porcelain', '--', 'src', 'contracts/cloudflare/mcp/clients/codex.config.toml'):
        raise SystemExit('Use an unmodified fixture source and launch template')
    with tempfile.TemporaryDirectory(prefix='sceno-codex-mcp-') as tmp:
        home = Path(tmp)
        audit = home / 'fixture.jsonl'
        wrapper = home / 'node'
        wrapper.write_text('#!/bin/sh\nexec ' + shlex.join([sys.executable, str(Path(__file__).resolve()), '--tap', node, str(audit)]) + ' "$@"\n')
        wrapper.chmod(0o700)
        template = (repo / 'contracts/cloudflare/mcp/clients/codex.config.toml').read_text()
        (home / 'config.toml').write_text(template.replace('"/path/to/model"', json.dumps(str(repo))))
        env = {'HOME': tmp, 'CODEX_HOME': tmp, 'PATH': f'{tmp}:{os.defpath}'}
        version = subprocess.check_output([codex, '--version'], env=env, text=True, timeout=8).strip().split()[-1]
        node_version = subprocess.check_output([node, '--version'], env=env, text=True, timeout=8).strip()[1:]
        targets = {name: 'ref_' + hashlib.sha256(json.dumps(['fixture', name], separators=(',', ':')).encode()).hexdigest()[:32] for name in ('stage', 'gallery')}
        with subprocess.Popen([codex, 'app-server', '--stdio'], cwd=repo, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
            rpc = Rpc(process)
            try:
                rpc.send('initialize', {'clientInfo': {'name': 'sceno-offline-probe', 'version': '1'}, 'capabilities': {}})
                rpc.send('initialized', notify=True)
                status = rpc.send('mcpServerStatus/list', {'serverName': SERVER})
                tools = sorted(status['data'][0]['tools'])
                assert tools == TOOLS
                thread = rpc.send('thread/start', {'cwd': str(repo), 'ephemeral': True, 'approvalPolicy': 'never', 'sandbox': 'read-only'})['thread']['id']
                calls = []
                for number, name, wanted in [(1, 'stage', 'ok'), (2, 'gallery', 'denied')]:
                    request_id = f'00000000-0000-4000-8000-{number:012d}'
                    result = rpc.send('mcpServer/tool/call', {'threadId': thread, 'server': SERVER, 'tool': 'inventory_list', 'arguments': {'v': 1, 'requestId': request_id, 'target': targets[name], 'kind': 'all'}})
                    data = result['structuredContent']
                    assert data['requestId'] == request_id and data['status'] == wanted
                    assert json.loads(result['content'][0]['text']) == data
                    assert bool(result.get('isError')) == (wanted == 'denied')
                    assert data['auditId'].startswith('ref_') and ('data' in data) == (wanted == 'ok')
                    calls.append({'status': data['status'], 'code': data.get('error', {}).get('code'), 'sameAnswers': True})
            finally:
                rpc.watch.close()
                process.stdin.close()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait(timeout=4)
        events = [json.loads(line) for line in audit.read_text().splitlines()]
        protocols = sorted({event['protocol'] for event in events if 'protocol' in event})
        calls_received = [event['call'] for event in events if 'call' in event]
        assert len(protocols) == 1 and calls_received == ['inventory_list', 'inventory_list']
        print(json.dumps({'v': 1, 'client': 'codex', 'day': datetime.now(timezone.utc).date().isoformat(), 'node': node_version, 'version': version, 'serverCommit': git('rev-parse', 'HEAD'), 'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'model': 'scripted', 'network': 'loopback-only', 'protocol': protocols[0], 'tools': tools, 'calls': calls, 'callsReceived': calls_received}, indent=2))


if __name__ == '__main__':
    require_isolation()
    if sys.argv[1:2] == ['--tap']:
        raise SystemExit(tap(sys.argv[2], sys.argv[3], sys.argv[4:]))
    run(str(Path(sys.argv[1]).resolve()), Path(sys.argv[2]).resolve())
