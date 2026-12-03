"""Strict native-manager observations. Never maintain or evaluate policy.

The store's existing exclusive sentinel serializes snapshots with writers. An
observer never removes another operation's lock, creates a missing store,
prunes expired records or writes policy/history/request files.
"""
import contextlib
import hashlib
import json
import math
import os
import re
import stat
import time
from pathlib import Path

from . import approvals as A


def identity(path):
    try:
        s = path.stat()
    except FileNotFoundError:
        # A dangling store symlink is unavailable, not an empty store.
        if path.is_symlink():
            raise ValueError('Approval store target is unavailable.')
        return None
    if not stat.S_ISDIR(s.st_mode):
        raise ValueError('Approval store is not a directory.')
    return [str(path.resolve()), str(s.st_dev), str(s.st_ino)]


def file_identity(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def unique(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError('Duplicate JSON field.')
        out[k] = v
    return out


def invalid_constant(_):
    raise ValueError('Invalid JSON number.')


def strict_read(path, missing=None):
    """A missing file is distinct from unreadable, oversized or changed data."""
    try:
        before = path.lstat()
    except FileNotFoundError:
        return missing
    if not stat.S_ISREG(before.st_mode) or before.st_size > 4*1024*1024:
        raise ValueError('Approval data is not a bounded regular file.')
    with path.open('rb') as f:
        body = f.read(4*1024*1024+1)
        if len(body) != before.st_size or file_identity(os.fstat(f.fileno())) != file_identity(before):
            raise ValueError('Approval data changed during observation.')
    if file_identity(path.lstat()) != file_identity(before):
        raise ValueError('Approval data changed during observation.')
    return json.loads(body.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid_constant)


@contextlib.contextmanager
def snapshot_lock(folder):
    source = identity(folder)
    if source is None:
        # No store to lock; validate that it remains absent. Never create it.
        yield source
        if identity(folder) is not None:
            raise ValueError('Approval store appeared during observation.')
        return
    lock = folder / '.lock'
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ValueError('Approval settings are busy. Refresh to try again.') from None
    own = os.fstat(fd)
    def owns_lock():
        try:
            s = lock.lstat()
            return (s.st_dev, s.st_ino) == (own.st_dev, own.st_ino)
        except FileNotFoundError:
            return False
    try:
        if identity(folder) != source or not owns_lock():
            raise ValueError('Approval store changed during observation.')
        yield source
        if identity(folder) != source or not owns_lock():
            raise ValueError('Approval store changed during observation.')
    finally:
        os.close(fd)
        if owns_lock():
            lock.unlink()


def nonempty(v):
    return isinstance(v, str) and bool(v)


def number(v):
    return type(v) in (int, float) and math.isfinite(v)


def strings(row, names):
    return all(row.get(k) is None or isinstance(row[k], str) for k in names)


def tokens(v):
    return isinstance(v, list) and all(isinstance(s, str) for s in v)


def rule_row(row):
    return (isinstance(row, dict) and nonempty(row.get('id')) and nonempty(row.get('tool'))
            and row.get('scope') in ('task', 'space', 'account', 'global')
            and row.get('match') in ('exact', 'prefix', 'request', 'tool')
            and row.get('decision') in ('allow', 'deny') and number(row.get('expires'))
            and abs(row['expires']) <= 8640000000000
            and (row['match'] in ('request', 'tool') and row.get('pattern') is None
                 or tokens(row.get('pattern')) and (row['match'] in ('request', 'tool') or bool(row['pattern'])))
            and (row['match'] != 'request' or nonempty(row.get('action_key')))
            and strings(row, ('account', 'cwd', 'space', 'task', 'session', 'action_key'))
            and (row['scope'] == 'global' or nonempty(row.get('account')) and nonempty(row.get('cwd'))))


def history_row(row):
    if not (isinstance(row, dict) and number(row.get('at')) and nonempty(row.get('key'))
            and isinstance(row.get('command'), str) and strings(row, ('id', 'source', 'decision', 'reason', 'space', 'task', 'terminal', 'account'))):
        return False
    seed = row.get('rule_seed')
    if seed is not None:
        if not (isinstance(seed, dict) and isinstance(seed.get('context'), dict)
                and nonempty(seed['context'].get('account')) and nonempty(seed['context'].get('cwd'))
                and nonempty(seed.get('tool')) and nonempty(seed.get('action_key'))
                and strings(seed['context'], ('terminal', 'space', 'task', 'session'))
                and (seed.get('words') is None or tokens(seed['words']))
                and (seed.get('stages') is None or isinstance(seed['stages'], list) and all(tokens(s) for s in seed['stages']))
                and (seed.get('analysis') is None or isinstance(seed['analysis'], dict))):
            return False
    return True


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)


def observe(kind, space='', ident=None):
    folder = A.store()
    with snapshot_lock(folder) as source:
        raw = strict_read(folder / ('rules.json' if kind == 'rules' else 'history.json'), [])
        validator = rule_row if kind == 'rules' else history_row
        if not isinstance(raw, list) or not all(validator(row) for row in raw):
            raise ValueError(f'Approval {kind} has invalid records.')
        rows = []
        seen = set()
        expired = 0
        now = time.time()
        for original in raw:
            row = dict(original)
            if kind == 'history':
                # Same historical identity convention as the existing editor.
                row.setdefault('id', hashlib.sha256(json.dumps([row.get('key'), row.get('at'), row.get('source')]).encode()).hexdigest()[:16])
            if not nonempty(row.get('id')) or row['id'] in seen:
                raise ValueError(f'Approval {kind} has invalid or duplicate identities.')
            seen.add(row['id'])
            global_rule = kind == 'rules' and row.get('scope') == 'global'
            if space and not (global_rule or row.get('space') == space or not row.get('space')):
                continue
            if kind == 'rules':
                if A.expired(row, now):
                    expired += 1
                    continue
                row['inherited'] = bool(space and global_rule)
            rows.append(row)
        rows = rows[-500:]
        # A clear-history click can affect even entries outside the selected
        # space. Bind it to the complete history, not just the displayed rows.
        # A digest of the canonical record inventory avoids returning hidden
        # command/account content. Visible records are compared in full as well.
        encoded = canonical(raw)  # rejects non-finite numbers even in retained metadata
        revision = hashlib.sha256(encoded.encode()).hexdigest() if kind == 'history' else None
        result = {'complete': True, 'kind': kind, 'space': space, 'store': source, 'rows': rows,
                  'expired': expired, 'revision': revision}
        if ident is not None:
            if kind != 'history' or not any(r['id'] == ident for r in rows):
                raise ValueError('This history entry is no longer available. Refresh history.')
            # The existing inspector only reads historical evidence; it is not
            # the request inspector (which maintains policy/context).
            try:
                info = A.history_inspect(ident)
                selected = next(r for r in rows if r['id'] == ident)
                context = info['context']
                if any(selected.get(k) and selected[k] != context.get(k) for k in ('account', 'space', 'task', 'terminal')):
                    raise ValueError('The original history account or folder context could not be verified.')
                result['info'] = info
            except ValueError as e:
                # A valid old history entry may not have reusable evidence.
                # That refusal is not a failed list observation.
                result['info_error'] = str(e)
            if strict_read(folder / 'history.json', []) != raw:
                raise ValueError('Approval history changed during observation.')
        return result


def observe_request(path, terminal, expected):
    """Verify the captured context of a still-open request, without filling it in."""
    path = Path(path or '')
    folder = A.app_home() / 'data/chat-asks'
    if path.parent != folder / 'req' or not re.fullmatch(r'[\w.-]+\.json', path.name) or not terminal or not expected:
        raise ValueError('The original approval request is not verified.')
    req = strict_read(path)
    context = strict_read(path.with_suffix('.context'))
    if not (isinstance(req, dict) and isinstance(context, dict) and A.status_key(req) == expected
            and context.get('request_key') == A.request_key(req) and context.get('terminal') == terminal
            and nonempty(context.get('account')) and nonempty(context.get('cwd')) and A.is_permission(req)):
        raise ValueError('The original approval request or context changed.')
    def pending():
        for receipt in (folder / 'ans' / path.name, folder / 'end' / path.stem):
            try:
                receipt.lstat()
            except FileNotFoundError:
                continue
            raise ValueError('This request has already been answered or closed.')
    pending()
    if strict_read(path) != req or strict_read(path.with_suffix('.context')) != context:
        raise ValueError('The original approval request or context changed.')
    pending()
    return {'complete': True, 'request_hash': expected, 'context': context}
