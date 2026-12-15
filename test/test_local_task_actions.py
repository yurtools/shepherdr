import home_guard  # noqa: F401
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

BIN = str(Path(__file__).resolve().parent.parent / 'mods/tasks/bin')
sys.path.insert(0, BIN)
from herdr_task import cli, link
from herdr_task import admission as A, role_restarts as RR, reboot_control as C


class LocalActions(unittest.TestCase):
    def test_role_restart_cli_keeps_the_owner_protocol_intact(self):
        request = json.dumps(dict(version=1, op='status', operation='a'*12))
        with patch.object(sys, 'argv', ['herdr-task', 'role-restart', request]), patch.object(RR, 'cli', return_value=0) as route:
            self.assertEqual(cli.main(), 0)
        route.assert_called_once_with([request])

    def test_legacy_same_session_restart_follows_one_detached_attempt(self):
        payload = dict(version=1, op='restart', owner='fixture-owner', old='t4',
                       argv=json.dumps(['codex', 'resume', 'saved-session']), resume=True)
        states = [dict(operation='a'*12, finished=False),
                  dict(operation='a'*12, finished=True, address='t5')]
        with patch.object(C, 'StopCore') as core, patch.object(RR, 'owner_call', side_effect=states) as call, patch.object(A.time, 'sleep'):
            self.assertEqual(A.restart_role(payload, 'fixture-owner'), dict(owner='fixture-owner', address='t5'))
        requests = [c.args[-1] for c in call.call_args_list]
        self.assertEqual([r['op'] for r in requests], ['start', 'status'])
        self.assertEqual(requests[1]['operation'], 'a'*12)

    def test_unresolved_restart_error_identifies_exact_recovery_without_private_details(self):
        message = A.busy_message(dict(claim=dict(kind='role-restart', operation='a'*12, old='t4', phase='uncertain', argv='PRIVATE')))
        self.assertIn('t4', message)
        self.assertIn('a'*12, message)
        self.assertIn('Restart recovery', message)
        self.assertNotIn('PRIVATE', message)

    def invoke(self, args):
        out = io.StringIO()
        with patch.object(sys, 'argv', ['herdr-task', *args]), contextlib.redirect_stdout(out):
            rc = cli.main()
        return rc, out.getvalue()

    def test_detachment_pins_owner_epoch_and_preserves_the_exact_acceptance(self):
        args = ['accept', 'APP-3', '--task-key', 'project#3', '--folder', '/project', '--expect', 'review-token', '--json']
        state = dict(owner='fixture-owner', epoch=7, hold=None)
        result = subprocess.CompletedProcess([], 0, '{"state":"done"}', '')
        with patch('herdr_task.features.owner_id', return_value='fixture-owner'), patch.object(cli.admission, 'status', return_value=state), patch.object(link, 'action', return_value=result) as act:
            self.assertEqual(self.invoke(['_local-action', *args]), (0, result.stdout))
        machine, actual = act.call_args.args
        self.assertIsNone(machine)
        self.assertEqual(actual[:len(args)], args)
        self.assertEqual(actual[len(args):], ['--admission-protocol', '1', '--admission-owner', 'fixture-owner', '--admission-epoch', '7'])

    def test_stale_owner_epoch_refuses_before_any_job(self):
        for fields in (['--admission-epoch', '6'], ['--admission-owner=other']):
            state = dict(owner='fixture-owner', epoch=7, hold={} if fields else {'operation':'held'})
            with patch('herdr_task.features.owner_id', return_value='fixture-owner'), patch.object(cli.admission, 'status', return_value=state), patch.object(link, 'action') as act:
                rc, text = self.invoke(['_local-action', 'accept', 'APP-3', *fields, '--json'])
            self.assertEqual(rc, 1, text)
            act.assert_not_called()

    def test_acceptance_transport_can_run_while_reboot_hold_defers_actual_worker_dispatch(self):
        state = dict(owner='fixture-owner', epoch=7, hold={'operation':'held'})
        result = subprocess.CompletedProcess([], 0, '{"state":"done"}', '')
        with patch('herdr_task.features.owner_id', return_value='fixture-owner'), patch.object(cli.admission, 'status', return_value=state), patch.object(link, 'action', return_value=result) as act:
            rc, text = self.invoke(['_local-action', 'accept', 'APP-3', '--json'])
        self.assertEqual(rc, 0, text)
        act.assert_called_once()
        self.assertEqual(act.call_args.args[1][-2:], ['--admission-epoch', '7'])

    def test_result_lookup_never_restarts_and_rejects_nonreceipt_paths(self):
        result = subprocess.CompletedProcess([], 0, '{"state":"done"}', '')
        with patch.object(link, 'follow', return_value=result) as follow, patch.object(link, 'action') as act:
            self.assertEqual(self.invoke(['_local-job', 'a'*12, '--json']), (0, result.stdout))
            self.assertIsNone(follow.call_args.args[0])
            self.assertEqual(follow.call_args.args[1], 'a'*12)
            for key in ('../outside', '', 'a'*32):
                self.assertEqual(self.invoke(['_local-job', key, '--json'])[0], 1)
            self.assertEqual(self.invoke(['_local-action', 'start', 'APP-3'])[0], 1)
            act.assert_not_called()
            follow.assert_called_once()

    def test_lost_local_start_acknowledgement_is_followed_without_redispatch(self):
        lost = subprocess.CompletedProcess([], 5, '', '{"error":{"kind":"unavailable","message":"lost the line during the call"}}')
        with patch.object(link, 'start', return_value=lost) as start, patch.object(link, 'follow') as follow:
            result = link.action(None, ['accept', 'APP-3', '--json'])
        self.assertEqual(result.returncode, link.PENDING)
        self.assertTrue(json.loads(result.stdout)['local'])
        start.assert_called_once()
        follow.assert_not_called()

    def test_real_detached_script_finishes_once_after_caller_receives_pending(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            binary = root/'fake-task'
            release, calls = root/'release', root/'calls'
            core = root/'.local/state/herdr-core/default'
            core.mkdir(parents=True)
            (core/'core.json').write_text('{"id":"fixture-owner"}')
            binary.write_text(f'''#!/usr/bin/env python3
import pathlib,time,json,sys,os
p=pathlib.Path(__file__).parent
os.environ['HOME']=str(p)
os.environ['HERDR_TASK_STORE']=str(p/'tasks')
sys.path.insert(0,{BIN!r})
from herdr_task import admission as A
with A.admitted('task-accept',owner='fixture-owner'):
 with (p/'calls').open('a') as f:f.write('once\\n')
 while not (p/'release').exists():time.sleep(.01)
 print(json.dumps(dict(state='done',args=sys.argv[1:])))
''')
            binary.chmod(0o700)
            processes = []
            commands = []
            def fake_hc(args):
                commands.append(args)
                cmd = args[args.index('--')+1:]
                self.assertNotIn('--on', args)
                if args[1] == 'run':
                    processes.append(subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True))
                    return subprocess.CompletedProcess(args, 0, '{"address":"fixture-action"}', '')
                return subprocess.run(cmd, capture_output=True, text=True)
            try:
                with patch.object(link, 'run', side_effect=fake_hc), patch.object(link, 'WHERE', SimpleNamespace(roots={'state':str(root/'state')})), patch.object(sys, 'argv', [str(binary)]), patch.dict(os.environ, {'HERDR_TASK_ACTION_WAIT':'0'}):
                    first = link.action(None, ['accept', 'APP-3', '--expect', 'frozen', '--json'])
                    self.assertEqual(first.returncode, link.PENDING)
                    pending = json.loads(first.stdout)
                    self.assertTrue(pending['local'])
                    self.assertNotIn('machine', pending)
                    until = time.monotonic()+3
                    while not calls.exists() and time.monotonic()<until:time.sleep(.01)
                    journal = root/'tasks/.reboot-admission/journal.json'
                    self.assertEqual(json.loads(journal.read_text())['claim']['kind'], 'task-accept')
                    self.assertIsNone(processes[0].poll())
                    release.touch()
                    processes[0].communicate(timeout=5)
                    final = link.follow(None, pending['pending'], ['_local-job', pending['pending'], '--json'], time.monotonic()+1)
                self.assertEqual(final.returncode, 0, final.stderr)
                self.assertEqual(json.loads(final.stdout)['args'], ['accept','APP-3','--expect','frozen','--json'])
                self.assertEqual(calls.read_text(), 'once\n')
                settled = json.loads(journal.read_text())
                self.assertIsNone(settled['claim'])
                self.assertEqual(settled['recent'][-1]['outcome'], 'settled')
                self.assertEqual(sum(c[1]=='run' for c in commands), 1)
                self.assertIn('--no-parent', commands[0])
            finally:
                release.touch()
                for p in processes:
                    if p.poll() is None:p.communicate(timeout=5)
