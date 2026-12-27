import home_guard  # noqa: F401
import json
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest import mock

import test_agent_registry as fixture
import herdr_task
from herdr_task import agent_registry as R, agent_profiles as P


class FlatProfiles(unittest.TestCase):
    setUp=fixture.AgentRegistry.setUp
    fake=fixture.AgentRegistry.fake

    def native(self,key='profile-one',name='Nightly One',home=None,exe=None,**more):
        return {'id':key,'name':name,'adapter':'codex-native','executable':str(exe or self.exe),
                'home':str(home or self.named),'args':[],'enabled':True,**more}

    def terminal(self, id='program-one', name='Terminal One', **more):
        return {'id':id,'name':name,'adapter':'terminal','executable':str(self.stock_claude),
                'home':None,'args':['--label','one two'],'enabled':True,**more}

    def call(self,op,payload=None):return R.dispatch('profile-'+op,payload,self.app)
    def get(self,id,out=None):return next(r for r in (out or self.call('list'))['profiles'] if r['id']==id)

    def test_native_args_round_trip_resolution_and_stale_edit(self):
        untouched=self.get('builtin-codex-default')
        self.call('add',self.native(args=['--no-alt-screen','--image','a file.png']))
        self.call('verify',{'id':'profile-one'})
        row=self.get('profile-one')
        expected={k:row[k] for k in P.FIELDS if k in row}
        resolved=self.call('resolve',{'id':'profile-one'})
        self.assertEqual(resolved['args'],['--no-alt-screen','--image','a file.png'])
        self.assertEqual(resolved['prefix'][-1],str(self.exe))
        self.call('args',{'id':'profile-one','expected':expected,'args':['--no-alt-screen']})
        self.assertEqual(self.get('profile-one')['args'],['--no-alt-screen'])
        self.assertEqual(self.get('builtin-codex-default'),untouched)
        with self.assertRaisesRegex(R.RegistryError,'changed'):
            self.call('args',{'id':'profile-one','expected':expected,'args':[]})
        with self.assertRaisesRegex(R.RegistryError,'managed'):
            self.call('edit',{'id':'profile-one','args':['--sandbox','read-only']})

    def test_discovery_only_finds_familiar_inert_executables_and_never_registers_or_probes(self):
        for key in ('kimi','opencode','goose','proprietary'):
            self.fake(self.bin/key,'not invoked',[])
        with mock.patch.object(R.subprocess,'run',side_effect=AssertionError('Discovery must not run a CLI')) as run:
            before=self.call('list')
            found=self.call('discover')
            self.assertEqual(found['version'],1)
            rows={r['key']:r for r in found['suggestions']}
            self.assertEqual(set(rows),{'codex','claude','kimi','opencode','goose'})
            self.assertEqual(rows['codex']['home'],str(self.primary))
            self.assertEqual(rows['claude']['adapter'],'claude-native')
            self.assertEqual(rows['kimi'],{'key':'kimi','name':'Kimi','adapter':'terminal','executable':str(self.bin/'kimi'),'home':None,'args':[]})
            self.assertEqual(self.call('list'),before)
            self.assertFalse(R.registry_path(self.app).exists())
            # The person explicitly overwrites the suggested path, name and
            # arguments. An unknown proprietary executable is still accepted.
            draft={k:v for k,v in rows['kimi'].items() if k!='key'}
            draft.update(id='private-cli',name='Private Agent',executable=str(self.bin/'proprietary'),args=['--fixture','two words'],enabled=True)
            self.call('add',draft);self.call('verify',{'id':'private-cli'})
            self.assertEqual(self.call('resolve',{'id':'private-cli'})['prefix'],[str(self.bin/'proprietary'),'--fixture','two words'])
            self.assertNotIn('kimi',{p['id'] for p in self.call('list')['profiles']})
            self.assertRaises(R.RegistryError,self.call,'add',{**draft,'id':'duplicate','name':'Different name'})
            run.assert_not_called()

    def test_flat_virtual_profiles_are_single_list_and_legacy_v2_unchanged(self):
        data=self.call('list');self.assertEqual(data['version'],3)
        self.assertEqual({r['id'] for r in data['profiles']},{'builtin-codex-default','builtin-claude-default'})
        self.assertEqual({r['name'] for r in data['profiles']},{'Codex','Claude Code'})
        codex=self.get('builtin-codex-default',data)
        self.assertEqual(codex['executable'],'codex');self.assertEqual(codex['resolvedExecutable'],str(self.stock_codex))
        resolved=self.call('resolve',{'id':codex['id']})
        self.assertEqual({k:v for k,v in resolved.items() if k!='prefix'},codex)
        self.assertEqual(resolved['prefix'][-1],str(self.stock_codex))
        self.assertEqual(R.catalog(self.app)['version'],2);self.assertFalse(R.registry_path(self.app).exists())

    def test_public_status_distinguishes_stock_update_custom_probe_and_missing_paths(self):
        self.call('add',self.native('stock-named','Stock named',exe='codex'))
        self.call('add',self.native('custom-named','Custom named',exe=self.exe))
        stock=self.get('stock-named')
        self.assertTrue(stock['available']);self.assertNotIn('probe',stock)
        custom=self.get('custom-named')
        self.assertFalse(custom['available']);self.assertTrue(custom['executableAvailable'])
        self.assertTrue(custom['homeAvailable']);self.assertTrue(custom['installationEnabled'])
        self.call('verify',{'id':'stock-named'});self.call('verify',{'id':'custom-named'})
        self.assertTrue(self.get('stock-named')['probe']['fresh'])
        self.fake(self.stock_codex,'codex-cli 0.177.1',['user','auto_review'])
        self.fake(self.target,'codex-cli 0.177.1-nightly.1',['user','auto_review'])
        stock=self.get('stock-named');custom=self.get('custom-named')
        self.assertTrue(stock['available']);self.assertFalse(stock['probe']['fresh'])
        self.assertFalse(stock['capabilities']['nativeReview'])
        self.assertFalse(custom['available']);self.assertFalse(custom['probe']['fresh'])
        self.call('verify',{'id':'stock-named'})
        self.assertTrue(self.get('stock-named')['probe']['fresh'])
        self.stock_codex.unlink()
        stock=self.get('stock-named')
        self.assertFalse(stock['available']);self.assertFalse(stock['executableAvailable'])
        self.named.rmdir()
        self.assertFalse(self.get('custom-named')['homeAvailable'])

    def test_same_binary_different_homes_and_same_home_different_binary(self):
        first=self.native();second_home=self.temp/'second-home';second_home.mkdir()
        second=self.native('profile-two','Nightly Two',second_home)
        self.call('add',first);self.call('add',second)
        a,b=self.get('profile-one'),self.get('profile-two')
        self.assertEqual(a['installation'],b['installation']);self.assertFalse(a['available'])
        with self.assertRaises(R.RegistryError):self.call('resolve',{'id':a['id']})
        out=self.call('verify',{'id':a['id']})
        for key in ('profile-one','profile-two'):
            self.assertTrue(self.get(key,out)['capabilities']['nativeReview'])
        b=self.call('resolve',{'id':'profile-two'});self.assertIn('CODEX_HOME='+str(second_home),b['prefix'])
        other_dir=self.temp/'other-binary';other_dir.mkdir()
        other=self.fake(other_dir/'codex','codex-cli 0.175.0',['user'])
        self.call('add',self.native('third','Another binary',exe=other))
        c=self.get('third');self.assertNotEqual(c['installation'],a['installation']);self.assertEqual(c['home'],a['home'])
        self.call('verify',{'id':'third'});self.assertFalse(self.get('third')['capabilities']['nativeReview'])
        self.fake(self.target,'codex-cli 0.175.1',['user'])
        self.assertFalse(self.get('profile-one')['available']);self.assertFalse(self.get('profile-two')['available'])
        self.assertTrue(self.get('third')['available'])

    def test_duplicates_names_create_vs_edit_and_retired_ids(self):
        self.call('add',self.native())
        for value in (self.native(),self.native('different','Unique'),self.native('different','Nightly One',home=self.primary),self.terminal(name='nightly one')):
            with self.subTest(value=value),self.assertRaises(R.RegistryError):self.call('add',value)
        alias_dir=self.temp/'alias';alias_dir.mkdir();alias=alias_dir/'codex';alias.symlink_to(self.target)
        with self.assertRaises(R.RegistryError):self.call('add',self.native('alias','Alias',exe=alias))
        with self.assertRaises(R.RegistryError):self.call('edit',{'id':'missing','name':'No'})
        record=self.named/'kept.jsonl';record.write_text('synthetic')
        self.call('remove',{'id':'profile-one'});self.assertEqual(record.read_text(),'synthetic')
        with self.assertRaises(R.RegistryError):self.call('add',self.native())
        with self.assertRaises(R.RegistryError):self.call('resolve',{'id':'profile-one'})

    def test_edit_preserves_old_binding_until_explicit_changed_executable(self):
        self.call('add',self.native());self.call('verify',{'id':'profile-one'})
        old=self.call('resolve',{'id':'profile-one'})
        self.call('edit',{'id':'profile-one','name':'Renamed'})
        self.assertEqual(self.call('resolve',{'id':'profile-one'})['prefix'], old['prefix'])
        another_dir=self.temp/'new-bin';another_dir.mkdir()
        exe=self.fake(another_dir/'codex','codex-cli 0.175.0',['user'])
        self.call('edit',{'id':'profile-one','executable':str(exe)})
        current=self.get('profile-one');self.assertNotEqual(current['installation'],old['installation'])
        with self.assertRaises(R.RegistryError):R.resolve({'agent':'codex','profile':'profile-one','installation':old['installation']},self.app)
        self.call('verify',{'id':'profile-one'})
        fresh=R.resolve({'agent':'codex','profile':'profile-one'},self.app)
        self.assertEqual(fresh['executable'],str(exe));self.assertEqual(fresh['profile'],'profile-one')
        self.call('disable',{'id':'profile-one'})
        with self.assertRaises(R.RegistryError):self.call('resolve',{'id':'profile-one'})
        self.call('edit',{'id':'profile-one','enabled':True});self.assertTrue(self.get('profile-one')['available'])

    def test_exact_fingerprint_reused_for_stock_absolute_alias(self):
        self.call('add',self.native(exe=self.stock_codex))
        self.assertFalse(self.get('profile-one')['available'])  # custom, unprobed
        self.call('verify',{'id':'builtin-codex-default'})
        self.assertTrue(self.get('profile-one')['available'])
        self.assertTrue(self.get('profile-one')['capabilities']['nativeReview'])
        self.assertNotEqual(self.get('profile-one')['installation'],self.get('builtin-codex-default')['installation'])

    def test_legacy_native_rows_and_generic_manifest_overlay_keep_original_data(self):
        path=R.registry_path(self.app);path.parent.mkdir(parents=True)
        raw={'profiles':[{'id':'legacy-account','agent':'codex','home':str(self.named),'name':'Legacy','privateLegacyField':'retained'}]}
        path.write_text(json.dumps(raw));program=self.app/'programs.json'
        manifest={'programs':{'custom-old':{'name':'Old tool','run':[str(self.stock_claude),'--arg'],'shepherdrAgentManifest':1},
                              'legacy-shell':{'name':'Traditional','run':['sh']}},'unrelated':7}
        program.write_text(json.dumps(manifest));original=program.read_bytes()
        legacy=self.get('legacy-account');self.assertEqual(legacy['profile'],'legacy-account');self.assertEqual(legacy['installation'],'builtin-codex')
        self.assertEqual(self.call('list')['legacyKeys'],['legacy-shell'])
        old=self.get('custom-old');self.assertEqual(old['adapter'],'terminal');self.assertEqual(old['args'],['--arg'])
        self.assertEqual(self.call('resolve',{'id':'custom-old'})['prefix'],[str(self.stock_claude),'--arg'])
        self.call('edit',{'id':'custom-old','name':'Retained launcher'});self.assertEqual(program.read_bytes(),original)
        self.call('disable',{'id':'custom-old'});self.assertFalse(self.get('custom-old')['available'])
        compat=R.dispatch('terminal-list',None,self.app);self.assertFalse(compat['agents'][0]['available'])
        self.call('remove',{'id':'custom-old'});self.assertEqual(program.read_bytes(),original)
        self.assertEqual(R.dispatch('terminal-list',None,self.app)['agents'],[])
        with self.assertRaises(R.RegistryError):R.dispatch('terminal-add',{'id':'custom-old','name':'Resurrect','adapter':'terminal','executable':str(self.stock_claude),'args':[]},self.app)
        self.assertEqual(json.loads(path.read_text())['profiles'][0]['privateLegacyField'],'retained')

    def test_acp_declared_profile_metadata_only_and_terminal_literal_launch_receipt(self):
        acp=self.terminal('future-acp','ACP future',adapter='acp',home=str(self.named),features={'chat':True,'models':True})
        with mock.patch.object(R.subprocess,'Popen',side_effect=AssertionError('generic verification cannot launch')) as spawn:
            self.call('add',acp);row=self.get('future-acp');self.assertFalse(row['available']);self.assertFalse(any(row['capabilities'].values()))
            verified=self.get('future-acp',self.call('verify',{'id':'future-acp'}));self.assertTrue(verified['probe']['fileVerified'])
            self.assertFalse(verified['probe']['fresh']);self.assertIn('ACP',verified['reason'])
            self.assertNotIn('prefix',self.call('resolve',{'id':'future-acp'}))
            self.call('add',self.terminal());self.call('verify',{'id':'program-one'})
            out=self.call('resolve',{'id':'program-one'});self.assertEqual(out['prefix'],[str(self.stock_claude),'--label','one two'])
            self.assertTrue(out['available']);self.assertFalse(any(out['capabilities'].values()));spawn.assert_not_called()

    def test_acp_exact_initialize_metadata_is_not_managed_capability(self):
        acp=self.terminal('acp-exact','ACP exact',adapter='acp',args=['acp'])
        self.call('add',acp)
        metadata={'protocolVersion':1,'agentInfo':{'name':'Fixture Agent','version':'1.2.3'},
                  'capabilities':dict.fromkeys(P.ACP_META_CAPS,True),'authMethodCount':1,'agentFormVerified':False}
        helper=mock.Mock(return_value=metadata)
        with mock.patch.object(herdr_task,'acp_metadata',SimpleNamespace(probe=helper),create=True):
            row=self.get('acp-exact',self.call('verify',{'id':'acp-exact'}))
            helper.assert_called_once_with(str(self.stock_claude),['acp'])
            self.assertTrue(row['probe']['protocolVerified']);self.assertEqual(row['probe']['protocol'],metadata)
            self.assertFalse(row['available']);self.assertFalse(any(row['capabilities'].values()))
            self.assertNotIn('prefix',self.call('resolve',{'id':'acp-exact'}))
            self.call('edit',{'id':'acp-exact','args':['other']})
            self.assertFalse(self.get('acp-exact')['probe']['protocolVerified'])
            self.call('verify',{'id':'acp-exact'});helper.assert_called_once()  # only metadata-stat for unknown args
            self.call('edit',{'id':'acp-exact','args':['acp']})
            helper.return_value={**metadata,'credential':'never-project'}
            row=self.get('acp-exact',self.call('verify',{'id':'acp-exact'}))
            self.assertFalse(row['probe']['protocolVerified']);self.assertNotIn('credential',json.dumps(row))

    def test_native_extra_args_feature_overrides_and_adapter_change_refuse(self):
        for bad in (self.native(args=['--model','anything']),self.native(features={'permissionHooks':False}),self.native(features={'chat':False}),self.native(features={'wrong':True}),self.terminal(home=str(self.named)),self.terminal(features={'chat':True})):
            with self.subTest(bad=bad),self.assertRaises(R.RegistryError):self.call('add',bad)
        self.call('add',self.native(features={'chat':True}));self.assertEqual(self.get('profile-one')['features'],{'chat':True})
        with self.assertRaises(R.RegistryError):self.call('edit',{'id':'profile-one','adapter':'terminal','home':None})
        with self.assertRaises(R.RegistryError):self.call('remove',{'id':'builtin-codex-default'})
        self.call('disable',{'id':'builtin-codex-default'});self.assertFalse(self.get('builtin-codex-default')['available'])
