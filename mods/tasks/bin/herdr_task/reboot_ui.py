"""Local controller state for the two Spaces surfaces.

The owner journal remains the authority for every hold, target and receipt.
This separate record preserves the frozen cross-owner scope and invalidation
across window/service restarts. No owner command is executed by this store.
"""
import fcntl
import json
import os
import secrets
import tempfile

from . import admission as A, base, features as F

LIMIT = 96 * 1024


def store(root, owner, request):
    if (not isinstance(request, dict) or type(request.get('version')) is not int or request['version'] != 1
            or request.get('owner') != owner or request.get('op') not in ('get', 'put')):
        raise A.Refused('Invalid local preparation controller request.')
    path = root / 'controller.json'
    with (root / 'controller.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            with path.open() as f:
                current = json.load(f)
        except FileNotFoundError:
            current = dict(version=1, owner=owner, revision=0, value=None)
        if (not isinstance(current, dict) or current.get('version') != 1
                or current.get('owner') != owner or type(current.get('revision')) is not int
                or current['revision'] < 0 or 'value' not in current):
            raise A.Refused('The preparation controller record is unavailable or belongs to another owner.')
        if request['op'] == 'put':
            if set(request) != {'version','owner','op','revision','value'} or type(request['revision']) is not int or request['revision'] != current['revision']:
                raise A.Refused('The preparation changed in another view. Reopen before acting.')
            value = request['value']
            if value is not None and not isinstance(value, dict):
                raise A.Refused('Invalid preparation controller value.')
            current = {**current, 'revision': current['revision'] + 1, 'value': value}
            encoded = json.dumps(current, separators=(',', ':'), ensure_ascii=False)
            if len(encoded.encode()) > LIMIT:
                raise A.Refused('The preparation scope is too large. No further action is available.')
            fd, temp = tempfile.mkstemp(dir=root, prefix='.controller-')
            try:
                with os.fdopen(fd, 'w') as f:
                    f.write(encoded)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(temp, path)
                parent = os.open(root, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
                try:
                    os.fsync(parent)
                finally:
                    os.close(parent)
            finally:
                if os.path.exists(temp):
                    os.unlink(temp)
        elif set(request) != {'version','owner','op'}:
            raise A.Refused('Invalid preparation controller read.')
        return {**current, 'nonce': secrets.token_hex(16)}


def cli(argv):
    try:
        if (len(argv) != 1 or len(argv[0].encode()) > LIMIT or base.not_real()
                or base.WHERE.layout() > base.layout.LAYOUT):
            raise A.Refused('Only the supported default local preparation controller is allowed.')
        owner = F.owner_id()
        out = store(A.journal_directory(), owner, F.parse_payload(argv[0]))
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except (A.Refused, F.CatalogError, OSError, ValueError, TypeError) as exc:
        print(json.dumps({'version':1, 'error': str(exc) if isinstance(exc, A.Refused) else 'Local preparation controller unavailable.'}))
        return 1
