#!/usr/bin/env python3
"""Close one tab without implicitly deleting its space. No agent launch/retry."""
import json
import subprocess
import sys
import time


def app(*args):
    result = subprocess.run(['herdr-app', *args], capture_output=True, text=True,
                            timeout=15, check=True)
    return json.loads(result.stdout)


def locate(tab):
    value = app('ls')
    spaces = value.get('spaces')
    if not isinstance(spaces, list):
        raise ValueError('The current spaces could not be verified.')
    found = [s for s in spaces if isinstance(s, dict) and isinstance(s.get('tabs'), list)
             and any(t.get('id') == tab for t in s['tabs'])]
    if len(found) != 1 or not isinstance(found[0].get('id'), str):
        raise ValueError('The original tab is no longer in one verified space.')
    space = found[0]
    ids = [t.get('id') for t in space['tabs']]
    if any(not isinstance(x, str) or not x for x in ids) or len(set(ids)) != len(ids):
        raise ValueError('The current tabs could not be verified.')
    return space


def close_tab(tab, prepare=None):
    before = locate(tab)
    replacement = None
    if len(before['tabs']) == 1:
        args = ['do', 'tab.new', '--space', before['id'], '--name', 'Terminal', '--focus', 'false']
        if before.get('folder'):
            args += ['--folder', before['folder']]
        # If the reply is lost or malformed, stop. Never retry this mutation or
        # close the source merely because a terminal might have been created.
        created = app(*args)
        replacement = created.get('tab')
        if not isinstance(replacement, str) or not replacement or replacement == tab:
            raise ValueError('The replacement Terminal was not acknowledged.')
    deadline = time.monotonic() + 5
    while True:
        current = locate(tab)
        if current['id'] != before['id']:
            raise ValueError('The tab moved to another space; close it deliberately there.')
        ids = {t['id'] for t in current['tabs']}
        if len(ids) > 1 and (replacement is None or replacement in ids):
            break
        if replacement is None or time.monotonic() >= deadline:
            raise ValueError('No replacement tab was verified; the Assistant stays open.')
        time.sleep(0.05)
    # Never bypass the host's last-tab guard if a sibling disappears after our
    # observation. Space deletion remains an explicit, separate user action.
    if prepare:
        prepare(before, current)
    if prepare:
        # terminal.park can remove its now-empty tab. Never target a later
        # replacement view or repeat the park in response to that removal.
        value = app('ls')
        if not isinstance(value.get('spaces'), list):
            raise ValueError('The post-park layout could not be verified.')
        if not any(t.get('id') == tab for s in value['spaces'] for t in s.get('tabs', [])):
            return
    app('do', 'tab.close', '--id', tab)


if __name__ == '__main__':
    try:
        if len(sys.argv) != 2 or not sys.argv[1] or sys.argv[1].startswith('-'):
            raise ValueError('One exact tab id is required.')
        close_tab(sys.argv[1])
    except (ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'Tab was not closed: {error}', file=sys.stderr)
        sys.exit(1)
