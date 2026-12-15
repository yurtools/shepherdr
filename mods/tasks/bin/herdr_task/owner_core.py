"""Bounded caller-free reads from an already-running local owner core.

The transport is shared by inventory and scoped Feature observations. It has no
mutation or autostart capability; callers keep their own ownership validation.
"""
import json
import os
import re
import socket
import stat
import time
from pathlib import Path

GENERATION = 1
MAX_FRAME = 16 * 1024 * 1024
READ_METHODS = frozenset(('hello', 'rpc.discover', 'server.status', 'terminal.list', 'terminal.get', 'doc.get'))


def bare(value):
    return isinstance(value, str) and value not in ('.', '..') and re.fullmatch(r'[a-zA-Z0-9_.-]{1,128}', value) is not None


class Unknown(ValueError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def require(condition, code):
    if not condition:
        raise Unknown(code)


class OwnerCore:
    """Plain documented JSON-RPC on an already-running default local socket.

    Unlike hc connect/get, opening the socket cannot auto-start a core or name
    the caller (terminal.get's caller is also a child-news acknowledgement).
    No alternate session, route, implicit install, or arbitrary RPC dispatch.
    """
    def __init__(self, path):
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket.settimeout(8)
        self.next = 0
        self.deadline = time.monotonic() + 45
        try:
            self.socket.connect(str(path))
            self.stream = self.socket.makefile('rb')
        except BaseException:
            self.socket.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.stream.close()
        self.socket.close()

    def call(self, method, params=None):
        # This is an internal read adapter, not a proxy for user requests.
        if method not in READ_METHODS:
            raise ValueError('Inventory only reads the owner core.')
        params = params or {}
        allowed = {'hello': {'generation', 'framed'}, 'terminal.list': {'all', 'labels'},
                   'terminal.get': {'terminal'}, 'doc.get': {'name'}}
        if (set(params) - allowed.get(method, set()) or method == 'terminal.get' and not bare(params.get('terminal'))
                or method == 'doc.get' and params.get('name') not in ('herdr-app', 'shepherdr')
                or method == 'hello' and params != {'generation': GENERATION, 'framed': False}):
            raise ValueError('Inventory only reads local owner facts without a caller.')
        return self._request(method, params)

    def _request(self, method, params):
        left = self.deadline - time.monotonic()
        require(left > 0, 'core-unavailable')
        self.socket.settimeout(min(8, left))
        self.next += 1
        self.socket.sendall((json.dumps(dict(jsonrpc='2.0', id=self.next, method=method, params=params or {})) + '\n').encode())
        line = self.stream.readline(MAX_FRAME + 1)
        require(bool(line) and len(line) <= MAX_FRAME and line.endswith(b'\n'), 'core-unavailable')
        reply = json.loads(line)
        require(isinstance(reply, dict) and reply.get('id') == self.next and reply.get('jsonrpc') == '2.0'
                and 'result' in reply and 'error' not in reply, 'core-unavailable')
        return reply['result']


def default_socket():
    runtime = os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    require(os.path.isabs(runtime), 'core-unavailable')
    path = Path(runtime) / 'herdr-core/default.sock'
    info = path.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == os.getuid(), 'core-unavailable')
    return path

