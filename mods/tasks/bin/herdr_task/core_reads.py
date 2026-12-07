"""Operation-local transport reuse, with fresh results for every observation.

Only the known local read commands are translated. Other commands keep their
CLI semantics. An unavailable initial socket retains the existing CLI path;
an established connection that fails is never silently replaced mid-operation.
"""
import contextlib
import contextvars
import os

from .owner_core import OwnerCore, bare, default_socket, GENERATION

_current = contextvars.ContextVar('owner_core_reads', default=None)


class Reads:
    def __init__(self, core):
        self.core = core
        self.broken = False

    def read(self, method, params):
        if self.broken:
            return None
        try:
            return self.core.call(method, params)
        except (OSError, ValueError, TypeError):
            self.broken = True
            return None


def command(args):
    if len(args) == 2 and args[0] == 'get' and bare(args[1]):
        return 'terminal.get', {'terminal': args[1]}
    if tuple(args) == ('server', 'status'):
        return 'server.status', {}
    if not args or args[0] != 'ls':
        return None
    params = {'all': False}
    index = 1
    labels = {}
    while index < len(args):
        arg = args[index]
        if arg == '--all':
            params['all'] = True
        elif arg == '--label' and index + 1 < len(args) and '=' in args[index + 1]:
            key, value = args[index + 1].split('=', 1)
            if not key or key in labels:
                return None
            labels[key] = value
            index += 1
        else:
            return None
        index += 1
    if labels:
        params['labels'] = labels
    return 'terminal.list', params


def read(args):
    active = _current.get()
    request = command(args) if active is not None else None
    return (True, active.read(*request)) if request is not None else (False, None)


@contextlib.contextmanager
def scoped():
    active = _current.get()
    if active is not None:
        yield active
        return
    # Explicit alternate sockets/sessions retain their original CLI routing.
    if os.environ.get('HC_SESSION') not in (None, '', 'default') or os.environ.get('HC_SOCKET'):
        yield None
        return
    core = None
    try:
        path = default_socket()
        caller_socket = os.environ.get('HC_TERMINAL_SOCKET')
        if caller_socket and os.path.realpath(caller_socket) != os.path.realpath(path):
            raise ValueError('An alternate caller core is selected.')
        core = OwnerCore(path)
        hello = core.call('hello', {'generation': GENERATION, 'framed': False})
        if (not isinstance(hello, dict) or type(hello.get('generation')) is not int or hello['generation'] != GENERATION
                or not isinstance(hello.get('core'), dict) or not bare(hello['core'].get('id'))
                or not isinstance(hello.get('methods'), list)
                or not all(isinstance(method, str) for method in hello['methods'])
                or not {'server.status', 'terminal.list', 'terminal.get'} <= set(hello['methods'])):
            raise ValueError('Unsupported owner read protocol.')
    except BaseException as error:
        if core is not None:
            core.__exit__()
        if not isinstance(error, (OSError, ValueError, TypeError)):
            raise
        yield None
        return
    active = Reads(core)
    token = _current.set(active)
    try:
        yield active
    finally:
        _current.reset(token)
        core.__exit__()
