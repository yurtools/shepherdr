#!/usr/bin/env python3
"""Hide an exact Assistant view without ending its agent or its space.

A durable space label protects the parked agent from the orphan sweeper.
Structural mutations are never retried on an uncertain reply.
"""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

spec = importlib.util.spec_from_file_location('close_tab', Path(__file__).with_name('close-tab.py'))
close = importlib.util.module_from_spec(spec)
spec.loader.exec_module(close)
HIDDEN = 'shepherdr.assistant.hidden'
SHELLS = {'bash', 'dash', 'fish', 'ksh', 'nu', 'pwsh', 'sh', 'tcsh', 'zsh'}


def hc(*args):
    r = subprocess.run(['hc', *args], capture_output=True, text=True, timeout=15, check=True)
    return json.loads(r.stdout) if args[0] == 'get' else None


def stamp(t):
    if t.get('state') != 'live' or not t.get('pid') or not t.get('created_ms'):
        raise ValueError('The running Assistant could not be verified.')
    return (t.get('address'), t['pid'], t['created_ms'])


def hide(tab, address, pane=None, feature=None):
    if not address:
        close.close_tab(tab)  # Lazy Assistant: no agent to park.
        return
    original = hc('get', address, '--json')
    identity = stamp(original)
    labels = original.get('labels', {})
    if feature:
        if '/' in address or labels.get('herdr.role') != 'feature' or labels.get('herdr.feature') != feature or labels.get('herdr.task'):
            raise ValueError('This terminal is not the requested Feature Assistant.')
    elif labels.get('herdr.feature') or not (labels.get('herdr.role') == 'coordinator' or original.get('template') in ('assistant', 'coordinator')):
        raise ValueError('This terminal is not a space Assistant.')
    if labels.get(HIDDEN):
        raise ValueError('A prior hide is unresolved. Use Show Assistant to inspect its current view.')

    def prepare(before, current):
        now = hc('get', address, '--json')
        if stamp(now) != identity:
            raise ValueError('The Assistant session changed; no view was closed.')
        source = next(t for t in current['tabs'] if t['id'] == tab)
        entries = source.get('terminals', [])
        # A terminal pane is removed with terminal.park before tab closure.
        # In Chat the terminal is already parked behind its labelled pane.
        shown = [t for t in entries if t.get('terminal') == address]
        chat = now.get('labels', {}).get('herdr.chat')
        owner_tab = now.get('labels', {}).get('herdr.coordinator.tab')
        if not shown and (not chat or owner_tab != tab.split('/')[-1]):
            raise ValueError('The original Assistant view could not be verified.')
        if pane and not (any(t.get('pane') == pane for t in shown) or chat and chat.split('/')[-1] == pane.split('/')[-1]):
            raise ValueError('The requested pane no longer belongs to this Assistant.')
        space = before['id'].split('/')[-1]
        if space not in [now.get('labels', {}).get('herdr.coordinator.space'), now.get('labels', {}).get('herdr.space')]:
            raise ValueError('The Assistant belongs to a different space.')
        if feature:
            if not shown or labels.get('herdr.feature') != now.get('labels', {}).get('herdr.feature'):
                raise ValueError('The original Feature terminal changed.')
            # Keep the shell as proof of a stopped session. Running Features
            # still follow the original close action.
            foreground = now.get('foreground') or {}
            if foreground.get('name') not in SHELLS or not foreground.get('pid'):
                return False
            close.app('do', 'terminal.park', '--terminal', address)
            hc('keep', address)
            return True
        # Write BEFORE removing either view: the sweeper must never see an
        # unprotected missing chat. Keep this marker on any uncertain failure.
        hc('label', address, f'{HIDDEN}={space}')
        if shown:
            close.app('do', 'terminal.park', '--terminal', address)
        hc('keep', address)
        if stamp(hc('get', address, '--json')) != identity:
            raise ValueError('Assistant identity changed while hiding its view.')
        return True
    if pane:
        before = close.locate(tab)
        parked = prepare(before, before)
        # Park already removes a terminal pane. A Chat pane has no terminal
        # and can now be closed safely behind the durable hidden marker.
        if not parked or original.get('labels', {}).get('herdr.chat'):
            close.app('do', 'pane.close', '--pane', pane)
    else:
        close.close_tab(tab, prepare)


def main():
    args = sys.argv[1:]
    feature = None
    if len(args) >= 2 and args[-2] == '--feature':
        feature, args = args[-1], args[:-2]
    if len(args) not in (2, 3) or any(x.startswith('-') for x in args) or (feature is not None and (not feature or feature.startswith('-'))):
        raise ValueError('An exact Assistant tab and terminal are required.')
    # Serialize duplicate clicks/processes. No task/admission claims are touched.
    root = Path(os.environ.get('HERDR_APP_HOME', str(Path.home() / '.config/herdr-app'))) / 'data/assistant-views'
    root.mkdir(parents=True, exist_ok=True)
    name = hashlib.sha256(args[0].encode()).hexdigest() + '.lock'
    with (root / name).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        hide(*args, feature=feature)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print(f'Assistant view was not closed: {error}', file=sys.stderr)
        sys.exit(1)
