import home_guard  # noqa: F401
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'mods/tasks/bin'))
from herdr_task import agent_registry as R


FAKE = '''#!/usr/bin/python3
import json,os,sys
from pathlib import Path
home=Path(os.environ['HOME']);assert home==Path.cwd() and home.name.startswith('agent-metadata-')
assert Path(os.environ['CODEX_HOME']).parent==home and Path(os.environ['CLAUDE_CONFIG_DIR']).parent==home
assert not any(k in os.environ for k in ('OPENAI_API_KEY','ANTHROPIC_AUTH_TOKEN','HC_SOCKET','CLAUDE_CODE_OAUTH_TOKEN'))
assert not (Path(os.environ['CODEX_HOME'])/'auth.json').exists()
if sys.argv[1:]==['--version']:
    print(VERSION);sys.exit(0)
if len(sys.argv)==5 and sys.argv[1:4]==['app-server','generate-json-schema','--out']:
    paper=Path(sys.argv[4]);assert paper.parent==home
    folder=paper/'v2';folder.mkdir()
    (folder/'ThreadStartParams.json').write_text(json.dumps({'definitions':{'ApprovalsReviewer':{'enum':ENUM}}}))
    sys.exit(0)
raise RuntimeError('A metadata probe must not start an agent or use other commands')
'''


class AgentRegistry(unittest.TestCase):
    def setUp(self):
        scratch=tempfile.TemporaryDirectory();self.addCleanup(scratch.cleanup)
        self.temp=Path(scratch.name)
        self.app=self.temp/'app';self.home=self.temp/'home';self.home.mkdir()
        self.primary=self.home/'.codex';self.primary.mkdir()
        self.claude=self.home/'.claude';self.claude.mkdir()
        self.bin=self.temp/'bin';self.bin.mkdir()
        self.stock_codex=self.fake(self.bin/'codex','codex-cli 0.175.0',['user','auto_review'])
        self.stock_claude=self.fake(self.bin/'claude','2.0.76 (Claude Code)',[])
        self.custom=self.temp/'other';self.custom.mkdir()
        # Like the installed provider, a stock-named invocation can point to a
        # version-specific JS launcher whose canonical basename is not codex.
        self.target=self.fake(self.custom/'codex.js','codex-cli 0.175.0-nightly.1',['user','auto_review'])
        self.exe=self.custom/'codex';self.exe.symlink_to(self.target)
        self.named=self.temp/'other-account';self.named.mkdir()
        self.env=mock.patch.dict(os.environ,{'HOME':str(self.home),'HERDR_APP_HOME':str(self.app),
                    'PATH':str(self.bin)+':/usr/bin:/bin','CODEX_HOME':str(self.temp/'wrong-inherited-home'),
                    'OPENAI_API_KEY':'synthetic-inherited-token','ANTHROPIC_AUTH_TOKEN':'synthetic-inherited-token'})
        self.env.start();self.addCleanup(self.env.stop)
        self.search=mock.patch.object(R,'path_search',return_value=str(self.bin));self.search.start();self.addCleanup(self.search.stop)

    def fake(self,path,version,choices):
        path.write_text('VERSION='+repr(version)+'\n'+'ENUM='+repr(choices)+'\n'+FAKE.split('\n',1)[1])
        # Shebang must be the first line, no shell wrapper.
        data=path.read_text();path.write_text('#!/usr/bin/python3\n'+data);path.chmod(0o700)
        return path

    def install(self, key='nightly', agent='codex', executable=None):
        return R.dispatch('save-installation',{'id':key,'name':'Other installation','agent':agent,
                   'executable':str(executable or self.exe)},self.app)

    def account(self,key='nightly-account',agent='codex',install='nightly',home=None):
        return R.dispatch('save-account',{'id':key,'name':'Other account','agent':agent,
                     'home':str(home or self.named),'installation':install},self.app)

    def pick(self,profile='nightly-account',agent='codex',installation='nightly'):
        return {'agent':agent,'profile':profile,'installation':installation}

    def find(self, data, group, key):
        return next(r for r in data[group] if r['id']==key)

    def test_create_is_not_an_upsert_and_duplicate_names_binaries_homes_are_rejected(self):
        self.install();self.account()
        before=R.registry_path(self.app).read_bytes()
        for command,payload in [
            ('add-installation',{'id':'nightly','name':'Different','agent':'codex','executable':str(self.exe)}),
            ('add-installation',{'id':'another','name':'Other installation','agent':'codex','executable':str(self.stock_codex)}),
            ('add-installation',{'id':'another','name':'Unique install','agent':'codex','executable':str(self.exe)}),
            ('add-account',{'id':'nightly-account','name':'Different','agent':'codex','installation':'nightly','home':str(self.named)}),
            ('add-account',{'id':'another-account','name':'Different','agent':'codex','installation':'nightly','home':str(self.named)}),
            ('add-account',{'id':'another-account','name':'other ACCOUNT','agent':'codex','installation':'nightly','home':str(self.primary)}),
        ]:
            with self.subTest(command=command,payload=payload),self.assertRaises(R.RegistryError):R.dispatch(command,payload,self.app)
            self.assertEqual(R.registry_path(self.app).read_bytes(),before)

    def test_remove_is_metadata_only_and_retired_ids_never_rebind(self):
        self.install();self.account()
        kept=self.named/'recording.jsonl';kept.write_text('synthetic conversation')
        before=R.registry_path(self.app).read_bytes()
        for command,key in [('remove-installation','nightly'),('remove-installation','builtin-codex'),('remove-account','builtin-codex-default')]:
            with self.assertRaises(R.RegistryError):R.dispatch(command,{'id':key},self.app)
            self.assertEqual(R.registry_path(self.app).read_bytes(),before)
        result=R.dispatch('remove-account',{'id':'nightly-account'},self.app)
        self.assertFalse(any(p['id']=='nightly-account' for p in result['profiles']))
        self.assertEqual(kept.read_text(),'synthetic conversation')
        with self.assertRaises(R.RegistryError):self.account()
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        R.dispatch('remove-installation',{'id':'nightly'},self.app)
        self.assertTrue(self.exe.exists())
        with self.assertRaises(R.RegistryError):self.install()

    def test_custom_json_manifest_uses_literal_argv_and_existing_programs_catalog(self):
        self.app.mkdir()
        marker=self.temp/'called'
        exe=self.bin/'proprietary';exe.write_text('#!/bin/sh\ntouch '+str(marker)+'\n');exe.chmod(0o700)
        programs=self.app/'programs.json';programs.write_text(json.dumps({'programs':{'legacy':{'name':'Legacy','run':['legacy']}},'unrelated':1}))
        manifest={'id':'custom-work','name':'Proprietary agent','adapter':'terminal','executable':str(exe),'args':['--name','one two']}
        result=R.dispatch('terminal-add',manifest,self.app);self.assertEqual(result['agents'][0]['args'],manifest['args'])
        self.assertTrue(result['agents'][0]['available']);self.assertFalse(marker.exists())
        self.assertEqual(json.loads(programs.read_text())['programs']['custom-work']['run'],[str(exe),'--name','one two'])
        before=programs.read_bytes()
        for value in [manifest,{**manifest,'id':'custom-duplicate'},{**manifest,'id':'custom-duplicate','name':'Another'},
                      {**manifest,'id':'custom-false','adapter':'codex'},{**manifest,'id':'custom-false','capabilities':{'nativeReview':True}}]:
            with self.assertRaises(R.RegistryError):R.dispatch('terminal-add',value,self.app)
            self.assertEqual(programs.read_bytes(),before)
        changed=R.dispatch('terminal-edit',{**manifest,'name':'Renamed'},self.app)
        self.assertEqual(changed['agents'][0]['name'],'Renamed')
        R.dispatch('terminal-remove',{'id':'custom-work'},self.app)
        self.assertEqual(R.dispatch('terminal-list',{},self.app)['agents'],[])
        self.assertEqual(json.loads(programs.read_text()),{'programs':{'legacy':{'name':'Legacy','run':['legacy']}},'unrelated':1})
        self.assertFalse(marker.exists());self.assertTrue(exe.exists())

    def test_virtual_defaults_read_only_no_provider_or_auth_access(self):
        auth=self.primary/'auth.json';auth.write_text('synthetic unpublished data')
        with mock.patch.object(R.subprocess,'Popen',side_effect=AssertionError('list cannot probe')) as spawn:
            data=R.catalog(self.app)
            self.assertEqual(data['version'],2)
            self.assertEqual({r['id'] for r in data['installations']},{'builtin-codex','builtin-claude'})
            self.assertEqual({r['id'] for r in data['profiles']},{'builtin-codex-default','builtin-claude-default'})
            codex=R.resolve({'agent':'codex'},self.app)
            claude=R.resolve({'agent':'claude'},self.app)
            self.assertEqual(codex['home'],str(self.primary));self.assertEqual(claude['home'],str(self.claude))
            self.assertEqual(codex['executable'],str(self.stock_codex));self.assertEqual(claude['executable'],str(self.stock_claude))
            self.assertFalse(codex['capabilities']['nativeReview'])
            self.assertTrue(codex['capabilities']['managed'])
            self.assertIn('CODEX_HOME='+str(self.primary),codex['prefix']);self.assertIn('OPENAI_API_KEY',codex['prefix'])
            self.assertIn('CLAUDE_CONFIG_DIR='+str(self.claude),claude['prefix']);self.assertIn('ANTHROPIC_AUTH_TOKEN',claude['prefix'])
            self.assertEqual(claude['prefix'][-1],str(self.stock_claude));spawn.assert_not_called()
        self.assertFalse(R.registry_path(self.app).exists())
        self.assertEqual(auth.read_text(),'synthetic unpublished data')

    def test_legacy_profiles_migrate_non_destructively_and_unknown_fields_stay_private(self):
        path=R.registry_path(self.app);path.parent.mkdir(parents=True)
        raw={'futureField':{'retain':True},'profiles':[{'id':'old-account','name':'My old account','agent':'codex',
               'home':str(self.named),'futureProfileField':'synthetic-not-public'}]}
        path.write_text(json.dumps(raw))
        listed=self.find(R.catalog(self.app),'profiles','old-account')
        self.assertEqual(listed['installation'],'builtin-codex');self.assertTrue(listed['enabled'])
        self.assertNotIn('futureProfileField',listed)
        self.assertEqual(json.loads(path.read_text()),raw)
        self.install()
        stored=json.loads(path.read_text());self.assertEqual(stored['version'],2)
        self.assertEqual(stored['futureField'],raw['futureField'])
        self.assertEqual(stored['profiles'][0]['futureProfileField'],'synthetic-not-public')
        self.assertEqual(stored['profiles'][0]['installation'],'builtin-codex')
        self.assertEqual(R.resolve({'agent':'codex','profile':'old-account'},self.app)['home'],str(self.named))

    def test_stock_update_preserves_managed_named_account_but_not_stale_native_review(self):
        self.account(key='stock-named',install='builtin-codex')
        pick={'agent':'codex','profile':'stock-named'}
        R.dispatch('probe',{'id':'builtin-codex'},self.app)
        before=R.resolve(pick,self.app)
        self.assertTrue(before['capabilities']['nativeReview'])
        # A nightly updater replaces the PATH executable, potentially by a
        # symlink to a new versioned launcher (all programs are inert fixtures).
        release=self.temp/'release-0.177.1';release.mkdir()
        updated=self.fake(release/'codex.js','codex-cli 0.177.1',['user','auto_review'])
        self.stock_codex.unlink();self.stock_codex.symlink_to(updated)
        with mock.patch.object(R.subprocess,'Popen',side_effect=AssertionError('resolve cannot probe')) as spawn:
            catalog=R.catalog(self.app)
            install=self.find(catalog,'installations','builtin-codex')
            self.assertTrue(install['available']);self.assertFalse(install['probe']['fresh'])
            self.assertFalse(install['capabilities']['nativeReview'])
            after=R.resolve(pick,self.app)
            self.assertEqual(after['prefix'],before['prefix'])  # exact account/stock invocation remains
            self.assertEqual(after['home'],str(self.named));self.assertEqual(after['executable'],str(self.stock_codex))
            self.assertEqual(after['capabilities'],R.static_caps(False));spawn.assert_not_called()
        # The affected workspace explicitly uses Native Auto-review. The
        # existing policy adapter must turn this stale optional proof into
        # a real on-request human fallback, not a CLI bypass or stale native handoff.
        from herdr_task import approvals as A
        effective=A.launch_argv([*after['prefix'],'--dangerously-bypass-approvals-and-sandbox'],
                                'fixture-space','feature',str(self.temp),'codex-review',lambda _name,default:default)
        self.assertNotIn('approvals_reviewer="auto_review"',effective)
        self.assertNotIn('--dangerously-bypass-approvals-and-sandbox',effective)
        self.assertEqual(effective[effective.index('-a')+1],'on-request')
        R.dispatch('probe',{'id':'builtin-codex'},self.app)
        self.assertTrue(R.resolve(pick,self.app)['capabilities']['nativeReview'])
        R.dispatch('disable-account',{'id':'stock-named'},self.app)
        with self.assertRaises(R.RegistryError):R.resolve(pick,self.app)
        R.dispatch('save-account',{'id':'stock-named','agent':'codex','enabled':True},self.app)
        self.named.rmdir()
        with self.assertRaises(R.RegistryError):R.resolve(pick,self.app)
        self.named.mkdir();self.stock_codex.unlink()
        with self.assertRaises(R.RegistryError):R.resolve(pick,self.app)

    def test_malformed_stock_probe_is_not_treated_as_a_stale_valid_receipt(self):
        self.account(key='stock-named',install='builtin-codex')
        R.dispatch('probe',{'id':'builtin-codex'},self.app)
        path=R.registry_path(self.app);data=json.loads(path.read_text())
        install=self.find(data,'installations','builtin-codex');probe=install['probe']
        # An invalid shape is not an optional stale observation, even if the
        # executable and account are otherwise present.
        self.fake(self.stock_codex,'codex-cli 0.177.1',['user'])
        corruptions=[{**probe,'fingerprint':'broken'},{**probe,'schema':True},{**probe,'agent':'claude'},
                     {**probe,'version':'unverified'},{**probe,'checkedAt':0},{**probe,'nativeReview':'yes'},
                     {**probe,'evidence':None},{k:v for k,v in probe.items() if k!='evidence'}]
        for broken in corruptions:
            with self.subTest(broken=broken):
                install['probe']=broken;path.write_text(json.dumps(data))
                r=self.find(R.catalog(self.app),'installations','builtin-codex')
                self.assertFalse(r['available']);self.assertFalse(any(r['capabilities'].values()))
                with self.assertRaises(R.RegistryError):R.resolve({'agent':'codex','profile':'stock-named'},self.app)

    def test_custom_exact_install_probe_symlink_and_stale_fingerprint(self):
        self.install();self.account()
        data=R.catalog(self.app);r=self.find(data,'installations','nightly')
        self.assertTrue(r['executableAvailable']);self.assertFalse(r['available'])
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        data=R.dispatch('probe',{'id':'nightly'},self.app)
        r=self.find(data,'installations','nightly');self.assertTrue(r['available']);self.assertTrue(r['probe']['fresh'])
        bound=R.resolve(self.pick(),self.app)
        self.assertEqual(bound['executable'],str(self.exe));self.assertEqual(bound['prefix'][-1],str(self.exe))
        self.assertIn('SHEPHERDR_AGENT_INSTALLATION=nightly',bound['prefix'])
        self.assertIn('SHEPHERDR_AGENT_PROFILE=nightly-account',bound['prefix'])
        self.assertTrue(bound['capabilities']['nativeReview']);self.assertEqual(bound['home'],str(self.named))
        self.fake(self.target,'codex-cli 0.174.0',['user'])
        r=self.find(R.catalog(self.app),'installations','nightly')
        self.assertFalse(r['probe']['fresh']);self.assertFalse(r['available']);self.assertFalse(any(r['capabilities'].values()))
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        R.dispatch('probe',{'id':'nightly'},self.app)
        self.assertFalse(R.resolve(self.pick(),self.app)['capabilities']['nativeReview'])

    def test_no_unknown_disabled_wrong_provider_or_home_fallback(self):
        self.install();self.account();R.dispatch('probe',{'id':'nightly'},self.app)
        for pick in ({'agent':'codex','installation':'nightly'},self.pick('missing'),self.pick(installation='builtin-codex'),self.pick(agent='claude'),{'agent':'unknown'}):
            with self.subTest(pick=pick),self.assertRaises(R.RegistryError):R.resolve(pick,self.app)
        sentinel=self.named/'keep.txt';sentinel.write_text('fixture')
        R.dispatch('disable-account',{'id':'nightly-account'},self.app)
        self.assertEqual(sentinel.read_text(),'fixture')
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        R.dispatch('save-account',{'id':'nightly-account','agent':'codex','enabled':True},self.app)
        self.assertEqual(R.resolve(self.pick(),self.app)['home'],str(self.named))
        R.dispatch('disable-installation',{'id':'nightly'},self.app)
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        self.assertTrue(self.exe.is_file());self.assertTrue(self.named.is_dir())
        R.dispatch('save-installation',{'id':'nightly','agent':'codex','enabled':True},self.app)
        self.assertTrue(R.resolve(self.pick(),self.app)['capabilities']['managed'])
        sentinel.unlink();self.named.rmdir()
        with self.assertRaises(R.RegistryError):R.resolve(self.pick(),self.app)
        self.assertFalse(self.named.exists())

    def test_builtin_stock_id_cannot_acquire_unprobed_custom_executable(self):
        with self.assertRaises(R.RegistryError):
            self.install(key='builtin-codex')
        self.assertFalse(R.registry_path(self.app).exists())
        self.assertEqual(R.resolve({'agent':'codex'},self.app)['executable'],str(self.stock_codex))
        path=R.registry_path(self.app);path.parent.mkdir(exist_ok=True,parents=True)
        raw={'version':2,'installations':[{'id':'builtin-codex','name':'Impostor','agent':'codex','executable':str(self.exe),'enabled':True}], 'profiles':[]}
        path.write_text(json.dumps(raw))
        with self.assertRaises(R.RegistryError):R.catalog(self.app)
        self.assertEqual(json.loads(path.read_text()),raw)

    def test_builtin_disable_and_reenable_without_creating_home(self):
        R.dispatch('disable-installation',{'id':'builtin-codex'},self.app)
        with self.assertRaises(R.RegistryError):R.resolve({'agent':'codex'},self.app)
        R.dispatch('save-installation',{'id':'builtin-codex','agent':'codex','enabled':True},self.app)
        self.assertEqual(R.resolve({'agent':'codex'},self.app)['profile'],'builtin-codex-default')
        R.dispatch('disable-account',{'id':'builtin-codex-default'},self.app)
        with self.assertRaises(R.RegistryError):R.resolve({'agent':'codex'},self.app)
        self.primary.rmdir()
        with self.assertRaises(R.RegistryError):R.dispatch('save-account',{'id':'builtin-codex-default','agent':'codex','enabled':True},self.app)
        self.assertFalse(self.primary.exists())

    def test_native_capability_requires_positive_schema_and_not_claude_banner(self):
        data=R.dispatch('probe',{'id':'builtin-codex'},self.app)
        self.assertTrue(self.find(data,'installations','builtin-codex')['capabilities']['nativeReview'])
        data=R.dispatch('probe',{'id':'builtin-claude'},self.app)
        self.assertTrue(self.find(data,'installations','builtin-claude')['capabilities']['managed'])
        self.assertFalse(self.find(data,'installations','builtin-claude')['capabilities']['nativeReview'])
        self.fake(self.target,'2.0.76 (Claude Code)',['user','auto_review']);self.install()
        with self.assertRaises(R.RegistryError):R.dispatch('probe',{'id':'nightly'},self.app)
        self.assertFalse(self.find(R.catalog(self.app),'installations','nightly')['available'])

    def test_invalid_payload_and_malformed_store_fail_without_rewrite(self):
        path=R.registry_path(self.app)
        with self.assertRaises(R.RegistryError):R.dispatch('save-installation',{'id':'bad','agent':'codex','name':'x','executable':'/bin/sh','argv':['sh']},self.app)
        with self.assertRaises(R.RegistryError):R.dispatch('save-installation',{'id':'bad','agent':'codex','name':'x','executable':'codex --anything'},self.app)
        self.assertFalse(path.exists())
        path.parent.mkdir(parents=True,exist_ok=True);raw='{"version":99,"profiles":[]}'
        path.write_text(raw)
        with self.assertRaises(R.RegistryError):R.catalog(self.app)
        with self.assertRaises(R.RegistryError):self.install()
        self.assertEqual(path.read_text(),raw)
        path.write_text('{"profiles":[],"profiles":[]}')
        with self.assertRaises(R.RegistryError):R.catalog(self.app)
        self.assertFalse((self.temp/'unmade-auth-home').exists())

    def test_concurrent_probe_rejects_installation_change(self):
        self.install();self.account()
        actual=R.metadata_probe
        def changed(row,receipt):
            result=actual(row,receipt)
            R.dispatch('disable-installation',{'id':'nightly'},self.app)
            return result
        with mock.patch.object(R,'metadata_probe',side_effect=changed),self.assertRaisesRegex(R.RegistryError,'changed during the probe'):
            R.dispatch('probe',{'id':'nightly'},self.app)
        self.assertFalse(self.find(R.catalog(self.app),'installations','nightly')['enabled'])

    def test_cli_early_local_dispatch_and_no_remote_install_path(self):
        entry=ROOT/'mods/tasks/bin/herdr-task'
        r=subprocess.run([sys.executable,str(entry),'agent-catalog','list'],capture_output=True,text=True,timeout=5)
        self.assertEqual(r.returncode,0,r.stderr);self.assertEqual(json.loads(r.stdout)['version'],2)
        r=subprocess.run([sys.executable,str(entry),'--on','never-a-real-machine','agent-catalog','list'],capture_output=True,text=True,timeout=5)
        self.assertNotEqual(r.returncode,0);self.assertIn('existing link',r.stderr)
        self.assertFalse(R.registry_path(self.app).exists())
        out=io.StringIO()
        with contextlib.redirect_stdout(out):self.assertEqual(R.cli(['resolve','{"agent":"unknown"}']),1)
        self.assertIn('error',json.loads(out.getvalue()))

    def test_read_only_approval_argv_wrapper(self):
        from herdr_task import approvals
        argv=['codex','-a','on-request']
        value={'argv':argv,'space':'fixture-space','role':'worker','cwd':str(self.temp)}
        with mock.patch.object(approvals,'launch_argv',return_value=[*argv,'-c','fixture=1']) as call:
            self.assertEqual(R.dispatch('approval-argv',value,self.app),{'argv':[*argv,'-c','fixture=1']})
            call.assert_called_once_with(argv,'fixture-space','worker',str(self.temp))
        for extra in ({'argv':['sh','-c','fixture']},{'cwd':'relative'},{'space':'remote/space'},{'role':'unknown'},{'argv':['codex',123]}):
            with self.subTest(extra=extra),self.assertRaises(R.RegistryError):R.dispatch('approval-argv',{**value,**extra},self.app)
