"""Space-preserving close: inert native commands, no real terminal or space."""
import home_guard  # noqa: F401
import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('assistant_close_tab', ROOT / 'mods/coordinator/close-tab.py')
C = importlib.util.module_from_spec(spec)
spec.loader.exec_module(C)


def space(tabs, identity='project'):
    return {'id': identity, 'folder': '/fixture/project', 'tabs': [{'id': t} for t in tabs]}


class PreserveSpace(unittest.TestCase):
    def run_close(self, snapshots, created=None, failed=False):
        commands = []
        snapshots = iter(snapshots)

        def app(*args):
            commands.append(args)
            if args == ('ls',):
                return {'spaces': [next(snapshots)]}
            if args[:2] == ('do', 'tab.new'):
                if failed:
                    raise subprocess.TimeoutExpired(args, 15)
                return created if created is not None else {'tab': 'replacement'}
            if args[:2] == ('do', 'tab.close'):
                return {}
            raise AssertionError(args)
        with mock.patch.object(C, 'app', app), mock.patch.object(C.time, 'sleep'):
            C.close_tab('assistant')
        return commands

    def test_last_assistant_creates_and_verifies_terminal_before_unconfirmed_close(self):
        commands = self.run_close([space(['assistant']), space(['assistant', 'replacement'])])
        self.assertEqual(commands, [('ls',), ('do', 'tab.new', '--space', 'project', '--name', 'Terminal', '--focus', 'false', '--folder', '/fixture/project'),
                                    ('ls',), ('do', 'tab.close', '--id', 'assistant')])
        self.assertFalse(any('confirmed' in str(a) for a in commands))

    def test_existing_sibling_needs_no_terminal_creation(self):
        commands = self.run_close([space(['assistant', 'notes'])] * 2)
        self.assertFalse(any(c[:2] == ('do', 'tab.new') for c in commands))

    def test_waits_for_acknowledged_replacement_without_repeating_creation(self):
        commands = self.run_close([space(['assistant']), space(['assistant']), space(['assistant', 'replacement'])])
        self.assertEqual(sum(c[:2] == ('do', 'tab.new') for c in commands), 1)

    def test_missing_or_malformed_receipt_never_closes_or_retries(self):
        for created in [{}, {'tab': 'assistant'}, {'tab': ''}]:
            with self.subTest(created=created), self.assertRaises(ValueError):
                self.run_close([space(['assistant'])], created=created)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_close([space(['assistant'])], failed=True)

    def test_source_moved_or_sibling_disappeared_cannot_delete_a_space(self):
        for snapshots in [[space(['assistant', 'notes']), space(['assistant'])],
                          [space(['assistant']), space(['assistant', 'replacement'], 'different')],
                          [space(['assistant']), space(['replacement'])]]:
            with self.subTest(snapshots=snapshots), self.assertRaises(ValueError):
                self.run_close(snapshots)

    def test_duplicate_tab_metadata_is_refused(self):
        with self.assertRaises(ValueError):
            self.run_close([space(['assistant', 'assistant'])])




class HideAssistant(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('hide_assistant', ROOT / 'mods/coordinator/hide-assistant.py')
        self.h = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.h)
        self.commands = []
        self.record = {'address': 'agent', 'state': 'live', 'pid': 123, 'created_ms': 456,
                       'labels': {'herdr.role': 'coordinator', 'herdr.coordinator.space': 'project',
                                  'herdr.coordinator.tab': 'assistant', 'herdr.chat': 'chat-pane'}}
        self.layout = space(['assistant', 'other'])
        self.layout['tabs'][0]['terminals'] = []

    def hc(self, *args):
        self.commands.append(('hc', *args))
        if args[0] == 'get': return self.record.copy()

    def app(self, *args):
        self.commands.append(('app', *args))
        if args == ('ls',): return {'spaces': [self.layout]}
        return {}

    def hide(self, pane=None, feature=None):
        with mock.patch.object(self.h, 'hc', self.hc), mock.patch.object(self.h.close, 'app', self.app):
            self.h.hide('assistant', 'agent', pane, feature)

    def test_chat_hide_marks_before_closing_and_preserves_agent_and_workers(self):
        self.hide()
        marker = ('hc', 'label', 'agent', 'shepherdr.assistant.hidden=project')
        closure = ('app', 'do', 'tab.close', '--id', 'assistant')
        self.assertLess(self.commands.index(marker), self.commands.index(closure))
        self.assertIn(('hc', 'keep', 'agent'), self.commands)
        self.assertFalse(any('kill' in c or 'confirmed' in c or 'terminal.park' in c for c in self.commands))

    def test_terminal_hide_parks_before_close_and_restores_keep(self):
        self.record['labels'].pop('herdr.chat')
        self.layout['tabs'][0]['terminals']=[{'terminal':'agent','pane':'terminal-pane'}]
        self.hide()
        park=('app','do','terminal.park','--terminal','agent')
        self.assertLess(self.commands.index(park), self.commands.index(('hc','keep','agent')))
        self.assertLess(self.commands.index(('hc','keep','agent')),self.commands.index(('app','do','tab.close','--id','assistant')))

    def test_split_chat_closes_only_exact_pane(self):
        self.hide('chat-pane')
        self.assertIn(('app','do','pane.close','--pane','chat-pane'),self.commands)
        self.assertFalse(any('tab.close' in c for c in self.commands))

    def test_feature_close_preserves_a_stopped_shell_but_closes_a_running_agent(self):
        self.record['labels'].pop('herdr.chat')
        self.record['labels'].update({'herdr.role': 'feature', 'herdr.feature': 'feature-id'})
        self.layout['tabs'][0]['terminals'] = [{'terminal': 'agent', 'pane': 'terminal-pane'}]
        self.record['foreground'] = {'name': 'bash', 'pid': 123}
        self.hide(feature='feature-id')
        self.assertIn(('app', 'do', 'terminal.park', '--terminal', 'agent'), self.commands)
        self.assertIn(('hc', 'keep', 'agent'), self.commands)
        self.assertFalse(any('label' in c for c in self.commands))
        self.commands.clear()
        self.record['foreground'] = {'name': 'codex', 'pid': 125}
        self.hide(feature='feature-id')
        self.assertIn(('app', 'do', 'tab.close', '--id', 'assistant'), self.commands)
        self.assertFalse(any('terminal.park' in c for c in self.commands))

    def test_changed_owner_or_session_refuses_before_structural_mutation(self):
        for label,value in [('herdr.role','worker'),('herdr.coordinator.space','different'),('shepherdr.assistant.hidden','project')]:
            old=self.record['labels'].copy();self.record['labels'][label]=value;self.commands=[]
            with self.assertRaises(ValueError): self.hide()
            self.assertFalse(any('tab.close' in c or 'terminal.park' in c for c in self.commands))
            self.record['labels']=old

    def test_unknown_park_receipt_never_closes_or_retries(self):
        self.record['labels'].pop('herdr.chat')
        self.layout['tabs'][0]['terminals']=[{'terminal':'agent','pane':'terminal-pane'}]
        app=self.app
        def failed(*args):
            if 'terminal.park' in args:
                self.commands.append(('app',*args));raise subprocess.TimeoutExpired(args,15)
            return app(*args)
        with mock.patch.object(self.h,'hc',self.hc),mock.patch.object(self.h.close,'app',failed),self.assertRaises(subprocess.TimeoutExpired):
            self.h.hide('assistant','agent')
        self.assertEqual(sum('terminal.park' in c for c in self.commands),1)
        self.assertFalse(any('tab.close' in c for c in self.commands))


class RealHelperEntry(unittest.TestCase):
    def test_cli_hide_uses_only_exact_inert_commands_and_keeps_worker(self):
        import json
        import os
        import tempfile
        with tempfile.TemporaryDirectory(prefix='assistant-hide-') as root:
            root=Path(root)
            state={'record':{'address':'agent','state':'live','pid':123,'created_ms':456,
                            'labels':{'herdr.role':'coordinator','herdr.coordinator.space':'project','herdr.coordinator.tab':'assistant'}},
                   'spaces':[{'id':'project','tabs':[{'id':'assistant','terminals':[{'terminal':'agent','pane':'pane'}]}]}],
                   'worker':{'address':'worker','state':'live'},'calls':[]}
            (root/'state.json').write_text(json.dumps(state))
            fake = r'''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
p=Path(os.environ['FIXTURE_STATE']);s=json.loads(p.read_text());a=sys.argv[1:];name=Path(sys.argv[0]).name;s['calls'].append([name,*a]);out={}
if name=='hc':
 if a[0]=='get':out=s['record']
 elif a[0]=='label':
  for pair in a[2:]:
   k,v=pair.split('=',1);s['record']['labels'][k]=v
 elif a[0]=='keep':s['record']['keep']=True
 else:raise SystemExit('Unexpected core mutation')
else:
 if a==['ls']:out={'spaces':s['spaces']}
 elif a[:2]==['do','tab.new']:s['spaces'][0]['tabs'].append({'id':'replacement','terminals':[]});out={'tab':'replacement'}
 elif a[:2]==['do','terminal.park']:s['spaces'][0]['tabs'][0]['terminals']=[];s['record']['keep']=False
 elif a[:2]==['do','tab.close']:s['spaces'][0]['tabs']=[t for t in s['spaces'][0]['tabs'] if t['id']!=a[3]]
 else:raise SystemExit('Unexpected app mutation')
p.write_text(json.dumps(s));print(json.dumps(out))
'''
            for name in ['hc','herdr-app']:
                f=root/name;f.write_text(fake);f.chmod(0o700)
            env=dict(os.environ,PATH=str(root)+os.pathsep+os.environ['PATH'],FIXTURE_STATE=str(root/'state.json'),HERDR_APP_HOME=str(root/'app'))
            run=subprocess.run(['python3',str(ROOT/'mods/coordinator/hide-assistant.py'),'assistant','agent'],env=env,text=True,capture_output=True,timeout=20)
            self.assertEqual(run.returncode,0,run.stderr)
            result=json.loads((root/'state.json').read_text())
            self.assertEqual(result['record']['pid'],123);self.assertTrue(result['record']['keep'])
            self.assertEqual(result['record']['labels']['shepherdr.assistant.hidden'],'project')
            self.assertEqual(result['worker'],state['worker']);self.assertEqual([t['id'] for t in result['spaces'][0]['tabs']],['replacement'])
            self.assertFalse(any('kill' in c or 'true' in c for c in result['calls']))


if __name__ == '__main__':
    unittest.main()
