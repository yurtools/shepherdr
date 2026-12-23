import home_guard  # noqa: F401
import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/tasks/bin'))
from herdr_task import agent_registry, revive, admission
from herdr_task.base import Fail

SID = '01234567-89ab-cdef-0123-456789abcdef'
CORE = 'fixture-core'

class RemoteRecovery(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        # The real catalog checks executable availability for the saved
        # account. This fixture needs no workstation Codex installation.
        binary_dir = self.root / 'bin'
        binary_dir.mkdir()
        codex = binary_dir / 'codex'
        codex.write_text('#!/bin/sh\nexit 99\n')
        codex.chmod(0o700)
        search = mock.patch.object(agent_registry, 'path_search', return_value=str(binary_dir))
        search.start()
        self.addCleanup(search.stop)
        patch=mock.patch.object(admission,"directory",lambda:self.root/"admission")
        patch.start();self.addCleanup(patch.stop)
        self.cwd = str(self.root / 'project')
        Path(self.cwd).mkdir()
        self.home = self.root / 'account'
        self.log = self.home / 'sessions/2026/12/01' / f'rollout-2026-12-01T00-00-00-{SID}.jsonl'
        self.log.parent.mkdir(parents=True)
        self.log.write_text(json.dumps({'type':'session_meta','payload':{'id':SID,'cwd':self.cwd}})+'\n')
        self.app = self.root / 'app'
        (self.app / 'data').mkdir(parents=True)
        self.profile = self.app / 'data/agent-profiles.json'
        self.profile.write_text(json.dumps({'profiles':[{'id':'fixture','agent':'codex','home':str(self.home)}]}))
        env = mock.patch.dict(os.environ, {'HERDR_APP_HOME':str(self.app)})
        env.start();self.addCleanup(env.stop)
        self.k = {'address':'t1','created_ms':11,'state':'live','pid':100,'keep':True,'cwd':self.cwd,
                  'argv':['env',f'CODEX_HOME={self.home}','codex','--no-daemon','first words'],
                  'foreground':{'name':'codex','pid':101,'cwd':self.cwd,'argv':['codex','--no-daemon']},
                  'status':{'app':'codex','state':'idle'},'labels':{'herdr.role':'coordinator','herdr.coordinator.space':'s1','herdr.chat.slot':'slot','herdr.chat.origin':'origin'}}
        self.terms={'t1':self.k};self.sent=[];self.sessions={101:(SID,str(self.log))};self.start_ok=True
        def hc_json(*args):
            if args[0]=='server':return {'core':{'id':CORE}}
            if args[0]=='get':return copy.deepcopy(self.terms.get(args[1]))
            if args[0]=='ls':return {'terminals':list(self.terms.values())}
            self.fail(str(args))
        def run(args,env=None):
            if args[:2]==['hc','label']:
                key,value=args[3].split('=',1);self.terms[args[2]]['labels'][key]=value
            elif args[:2]==['hc','send']:
                self.sent.append(args[3])
                if not self.start_ok:return subprocess.CompletedProcess(args,1,'','fixture launch failed')
                self.k['foreground']={'name':'codex','pid':201,'cwd':self.cwd,'argv':['codex','--no-daemon']}
                self.k['argv']=['env',f'CODEX_HOME={self.home}','codex','--no-daemon']
                self.k['status']={'app':'codex','state':'idle'};self.sessions[201]=(SID,str(self.log))
            else:self.fail(str(args))
            return subprocess.CompletedProcess(args,0,'','')
        for name,value in [('hc_json',hc_json),('run',run),('session_of',lambda pid,*a,**kw:self.sessions.get(pid,(None,None)))]:
            patch=mock.patch.object(revive,name,value);patch.start();self.addCleanup(patch.stop)

    def request(self):return {'terminal':'t1','core':CORE,'stamp':revive.stamp(self.k,'fixture/t1')}
    def reopen(self):return revive.remote_session(self.request())
    def crash(self, pid=200):
        self.k.update(pid=pid,argv=['/bin/bash'],foreground={'name':'bash','pid':pid,'cwd':self.cwd,'argv':['/bin/bash']},status=None)
    def capture(self):
        self.assertEqual(self.reopen()['session'],SID);self.assertEqual(self.sent,[])
    def test_live_agent_reuse_then_exact_resume_no_prompt_replay(self):
        self.capture();self.crash();r=self.reopen();self.assertEqual(r['session'],SID);self.assertEqual(r['pid'],201)
        self.assertEqual(len(self.sent),1);self.assertIn(f'CODEX_HOME={self.home}',self.sent[0]);self.assertIn(f'resume --no-daemon {SID}',self.sent[0]);self.assertNotIn('first words',self.sent[0]);self.assertNotIn('Carry on',self.sent[0]);self.reopen();self.assertEqual(len(self.sent),1)
    def test_held_remote_resume_refuses_before_label_or_shell_input(self):
        self.capture()
        self.crash()
        before=copy.deepcopy(self.k)
        admission.control("hold","recovery-hold",revision=admission.status()["revision"])
        with self.assertRaises(admission.Refused):
            self.reopen()
        self.assertEqual(self.k,before)
        self.assertFalse(self.sent)
        revive.revive_pass({})
        self.assertFalse(self.sent)
        admission.control("release","recovery-hold")
        revive.revive_pass({})
        self.assertFalse(self.sent)
        self.assertEqual(self.reopen()["session"],SID)
        self.assertEqual(len(self.sent),1)

    def test_intentional_stop_not_replaced(self):
        self.capture();self.crash(pid=100)
        with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])
    def test_missing_record_or_saved_log_refuses(self):
        self.crash()
        with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])
    def test_missing_or_ambiguous_account_refuses(self):
        self.capture();self.crash()
        for profiles in [[],[{'id':x,'agent':'codex','home':str(self.home)} for x in ['first','second']]]:
            self.profile.write_text(json.dumps({'profiles':profiles}))
            with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])
    def test_mismatched_ownership_and_cwd_refuse(self):
        self.capture();self.crash();saved=copy.deepcopy(self.k)
        for key in ['herdr.role','herdr.coordinator.space','herdr.chat.slot']:
            self.k['labels'][key]='different'
            with self.assertRaises(Fail):self.reopen()
            self.k['labels']=copy.deepcopy(saved['labels'])
        self.k['foreground']['cwd']='/unrelated'
        with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])
    def test_wrong_core_stale_stamp_and_duplicate_refuse(self):
        self.capture();self.crash();req=self.request();req['core']='other'
        with self.assertRaises(Fail):revive.remote_session(req)
        req=self.request();req['stamp']['pid']=999
        with self.assertRaises(Fail):revive.remote_session(req)
        other=copy.deepcopy(self.k);other.update(address='t2',foreground={'name':'codex','pid':201,'cwd':self.cwd});self.terms['t2']=other;self.sessions[201]=(SID,str(self.log))
        with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])
    def test_failed_start_is_not_ready_or_replayed(self):
        self.capture();self.crash();self.start_ok=False
        with self.assertRaises(Fail):self.reopen()
        with self.assertRaises(Fail):self.reopen()
        report={};revive.revive_pass(report);self.assertEqual(len(self.sent),1)
    def test_missing_session_does_not_fall_back_to_fresh(self):
        self.capture();self.crash();self.log.unlink()
        with self.assertRaises(Fail):self.reopen()
        revive.revive_pass({});self.assertEqual(self.sent,[])

    def test_ordinary_kept_agent_has_exact_record_before_chat_opens(self):
        self.k['labels']={'herdr.space':'s1','herdr.chat.origin':'origin'}
        revive.revive_pass({})
        rec=revive.read_record(self.k)
        self.assertEqual(rec['session'],SID)
        self.assertEqual(rec['core'],CORE)
        self.crash()
        revive.revive_pass({})  # ordinary local scheduler never launches it
        self.assertEqual(self.sent,[])
        self.assertEqual(self.reopen()['session'],SID)
        self.assertEqual(len(self.sent),1)

    def test_legacy_receipt_without_exact_session_and_ownership_refuses(self):
        self.crash();self.k['labels'][revive.LABEL]=json.dumps({'how':'fresh','pid':200,'sent':1})
        with self.assertRaises(Fail):self.reopen()
        self.assertEqual(self.sent,[])

    def test_ambiguous_live_session_does_not_get_a_saved_identity(self):
        self.sessions[101]=(None,None)
        with self.assertRaises(Fail):self.reopen()
        self.assertIsNone(revive.read_record(self.k));self.assertEqual(self.sent,[])
