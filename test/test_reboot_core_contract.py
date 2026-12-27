"""Opt-in real core evidence, using hc's documented disposable session.

No live agents, settings, app window, machine links, auth or task CLI. Only
inert sleep programs in a unique non-default HC_SESSION with fresh XDG paths.
Run: SHEP_TEST_INERT_CORE=1 PYTHONPATH=test python3 -m unittest test_reboot_core_contract
"""
import home_guard  # noqa: F401
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/tasks/bin'))
from herdr_task import reboot as B


@unittest.skipUnless(os.environ.get('SHEP_TEST_INERT_CORE') == '1' and sys.platform.startswith('linux') and shutil.which('hc'),
                     'opt-in disposable Linux core (SHEP_TEST_INERT_CORE=1)')
class InertCore(unittest.TestCase):
    def test_schema_and_natural_exit_child_boundary(self):
        with tempfile.TemporaryDirectory(prefix='shep-inert-') as tmp:
            root = Path(tmp)
            for name in ('home', 'config', 'state', 'runtime', 'data', 'cache'):
                (root / name).mkdir(mode=0o700)
            session = 'sr-' + root.name.rsplit('-', 1)[-1]
            path = root / 'runtime/herdr-core' / (session + '.sock')
            env = dict(PATH=os.environ['PATH'], HOME=str(root / 'home'), HC_SESSION=session,
                       XDG_RUNTIME_DIR=str(root / 'runtime'), XDG_STATE_HOME=str(root / 'state'),
                       XDG_CONFIG_HOME=str(root / 'config'), XDG_DATA_HOME=str(root / 'data'),
                       XDG_CACHE_HOME=str(root / 'cache'), TERM='xterm-256color')
            hc = shutil.which('hc')
            def call(*args):
                result = subprocess.run([hc, *args], cwd=root, env=env, capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode, 0, result.stderr.strip() or result.stdout.strip())
                return json.loads(result.stdout)
            try:
                start = call('server', 'start', '--json')
                self.assertTrue(path.is_socket())
                parent = call('run', '--bg', '--no-parent', '--name', 'inert-parent', '--', 'sleep', '4')['address']
                child = call('run', '--bg', '--parent', parent, '--name', 'inert-child', '--', 'sleep', '12')['address']
                survivor = call('run', '--bg', '--parent', parent, '--outlive-parent', '--name', 'inert-survivor', '--', 'sleep', '12')['address']
                with B.OwnerCore(path) as c:
                    hello = c.call('hello', {'generation': 1, 'framed': False})
                    schema = c.call('rpc.discover')
                    cap = B.capability(hello, schema)
                    self.assertEqual(cap['code'], 'no-verified-exact-instance-contract')
                    self.assertEqual(hello['core']['id'], start['core']['id'])
                    self.assertFalse(cap['available'])
                    print('Actual hello:', hello['version'], 'generation', hello['generation'], 'features:', hello['features'])
                    methods = {m['name']: m for m in schema['methods']}
                    for method in ('terminal.send', 'terminal.kill', 'terminal.interrupt', 'terminal.wait'):
                        print('Actual schema', method, 'params:', [p['name'] for p in methods[method]['params']])
                    # This evidence is specific to the documented installed
                    # 0.1.21 contract. A future core must be separately verified.
                    if hello['version'] == '0.1.21':
                        self.assertEqual({p['name'] for p in methods['terminal.kill']['params']}, {'caller', 'terminal'})
                        self.assertEqual({p['name'] for p in methods['terminal.send']['params']}, {'caller','force','if','terminal','text','timeout','wait'})
                    t, _ = B.local_rows(c)
                    self.assertEqual(set(t), {parent, child, survivor})
                    self.assertEqual(c.call('server.status')['live'], 3)
                    self.assertTrue(t[child]['die_with_parent'])
                    self.assertFalse(t[survivor]['die_with_parent'])
                    self.assertEqual(B.get(c, parent)['state'], 'live')
                    self.assertIsNotNone(B.process_start(t[parent]['pid']))
                    deadline = time.monotonic() + 8
                    while time.monotonic() < deadline:
                        states = [B.get(c, a) for a in (parent, child, survivor)]
                        if states[0]['state'] == states[1]['state'] == 'finished':
                            break
                        time.sleep(0.1)
                    self.assertEqual([k['state'] for k in states], ['finished', 'finished', 'live'])
                    self.assertEqual(states[0]['exit_code'], 0)
                    print('Actual natural exit:', [(k['state'], k['reason'], k['exit_code'], k['signal']) for k in states])
                    print('Actual capability:', cap)
                original = B.process_start(start['pid'])
                self.assertTrue(original)
                kept = call('run', '--bg', '--no-parent', '--keep', '--name', 'inert-kept',
                            '--label', 'test.recovery=saved', '--', 'sleep', '12')['address']
                before = call('get', kept, '--json')
                # Stop ONLY this disposable core (not any agent on the user's
                # core). The surviving inert program is cleaned up here.
                self.assertTrue(call('server', 'stop', '--json')['stopped'])
                restarted = call('server', 'start', '--json')
                self.assertEqual(start['core']['id'], restarted['core']['id'])
                self.assertNotEqual((start['pid'], original), (restarted['pid'], B.process_start(restarted['pid'])))
                deadline = time.monotonic() + 5
                after = call('get', kept, '--json')
                while not after.get('foreground') and time.monotonic() < deadline:
                    time.sleep(0.1)
                    after = call('get', kept, '--json')
                self.assertEqual((after['state'], after['keep'], after['created_ms'], after['labels']['test.recovery']),
                                 ('live', True, before['created_ms'], 'saved'))
                self.assertNotEqual(after['pid'], before['pid'])
                self.assertIn((after.get('foreground') or {}).get('name'), ('bash', 'sh', 'zsh', 'fish', 'dash', 'ksh'))
                print('Actual scratch restart: stable core ID, changed core process observation')
            finally:
                # Always bound to the same freshly created session and XDG paths.
                if path.is_socket():
                    call('server', 'stop', '--json')
