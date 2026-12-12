import home_guard  # noqa: F401
import json, os, unittest
from unittest import mock
import test_approval_policy as fixtures
import test_approval_rules as rules
from herdr_task import approvals as A

class RuleSources(unittest.TestCase):
 setUp=fixtures.ApprovalPolicy.setUp
 mode=fixtures.ApprovalPolicy.mode
 def cli(self,*args):return rules.UI.main(rules.UI.parser().parse_args(list(args)))
 def capture(self):return self.cli('rule-source','--request',str(self.path),'--terminal','worker','--hash',A.status_key(self.req))
 def test_captured_rule_survives_answer_deletion_and_terminal_reuse_without_answering(self):
  info=self.capture();original=info['context'];answer=self.path.parent.parent/'ans'/self.path.name
  A.write(answer,A.response('deny','Another decision')['response']);before=answer.read_bytes()
  self.path.unlink();self.path.with_suffix('.context').unlink()
  with mock.patch.object(A,'hc_get',side_effect=AssertionError('Captured source must not follow the current terminal')):
   preview=self.cli('source-preview','--source',info['rule_source'],'--match','prefix','--prefix','git')
   self.assertTrue(preview['valid'])
   saved=self.cli('source-grant','--source',info['rule_source'],'--scope','space','--match','prefix','--prefix','git','--hours','0')
  self.assertEqual(answer.read_bytes(),before)
  self.assertEqual(saved['rule']['account'],original['account']);self.assertEqual(saved['rule']['cwd'],original['cwd'])
  self.assertEqual(saved['rule']['space'],original['space']);self.assertEqual(saved['rule']['pattern'],['git'])
  self.assertEqual(saved['rule']['expires'],0);self.assertEqual(saved['action'],'saved')
 def test_changed_request_does_not_change_captured_command_or_context(self):
  info=self.capture();A.write(self.path,{**self.req,'tool_input':{'command':'git push'}})
  A.write(self.path.with_suffix('.context'),{'account':'OTHER','cwd':'/other'})
  saved=self.cli('source-grant','--source',info['rule_source'])['rule']
  self.assertEqual(saved['pattern'],['git','status','--short']);self.assertEqual(saved['account'],info['context']['account'])
  self.assertFalse((self.path.parent.parent/'ans'/self.path.name).exists())
 def test_future_rule_does_not_answer_existing_matching_hooks(self):
  self.mode('rules')
  concurrent=self.path.with_name('worker.2.json')
  A.write(concurrent,self.req)
  saved=self.cli('source-grant','--source',self.capture()['rule_source'],'--scope','space','--decision','deny')
  for path in (self.path,concurrent):
   self.assertEqual(self.cli('evaluate','--request',str(path),'--terminal','worker','--respond')['action'],'wait')
   self.assertFalse((path.parent.parent/'ans'/path.name).exists())
  later=self.path.with_name('worker.3.json');A.write(later,self.req)
  cutoff=int(saved['rule']['after_request_ns'])
  os.utime(later,ns=(cutoff+1,cutoff+1))
  self.assertEqual(self.cli('evaluate','--request',str(later),'--terminal','worker','--respond')['action'],'answered')
  self.assertEqual(A.read(later.parent.parent/'ans'/later.name)['hookSpecificOutput']['decision']['behavior'],'deny')

 def test_history_rule_fences_other_pending_requests(self):
  self.mode('rules')
  req,ctx=A.request_context(self.path)
  A.audit(req,ctx,'deny','Fixture history','user')
  A.grant_history(A.history_rows()[-1]['id'],decision='allow')
  self.assertEqual(A.evaluate(self.path)['action'],'wait')
  later=self.path.with_name('worker.4.json');A.write(later,self.req)
  cutoff=int(A.rules()[-1]['after_request_ns'])
  os.utime(later,ns=(cutoff+1,cutoff+1))
  self.assertEqual(A.evaluate(later)['action'],'allow')

 def test_tampered_sources_and_other_stores_cannot_create_rules(self):
  info=self.capture();token=info['rule_source']
  for invalid in ('',token[:-1]+('0' if token[-1]!='0' else '1'),'not-a-source'):
   with self.assertRaisesRegex(ValueError,'source'):self.cli('source-grant','--source',invalid)
  with mock.patch.dict(os.environ,{'HERDR_APP_HOME':str(self.base/'other-app')}):
   with self.assertRaisesRegex(ValueError,'source'):self.cli('source-grant','--source',token)
   self.assertFalse((A.store()/'rules.json').exists())
  self.assertFalse((A.store()/'rules.json').exists())
 def test_capture_refuses_replaced_hash_and_secret_source(self):
  with self.assertRaises(ValueError):self.cli('rule-source','--request',str(self.path),'--terminal','worker','--hash','wrong')
  self.req={**self.req,'tool_input':{'command':'curl -H "Authorization: secret-value" example.invalid'}};A.write(self.path,self.req)
  with self.assertRaisesRegex(ValueError,'redacted|reusable'):self.capture()
 def test_captured_pipeline_keeps_selected_stage_and_literal_prefix_validation(self):
  self.req={**self.req,'tool_input':{'command':'git status && timeout 50s hc wait'}};A.write(self.path,self.req)
  info=self.capture();self.path.unlink()
  saved=self.cli('source-grant','--source',info['rule_source'],'--stage','1','--match','prefix','--prefix','timeout 50s hc wait')['rule']
  self.assertEqual(saved['pattern'],['timeout','50s','hc','wait'])
  with self.assertRaises(ValueError):self.cli('source-grant','--source',info['rule_source'],'--stage','1','--match','prefix','--prefix','git')

 def test_corrupt_source_key_is_preserved_and_fails_closed(self):
  self.capture();key=A.store()/'rule-source-key.json';A.write(key,{})
  with self.assertRaisesRegex(ValueError,'key'):self.capture()
  self.assertEqual(A.read(key),{})
 def test_completed_source_rule_keeps_creation_audit_and_original_tool_identity(self):
  self.req={**self.req,'tool_name':'mcp__browser__open','tool_input':{'url':'https://example.invalid'}};A.write(self.path,self.req)
  info=self.capture();self.path.unlink()
  saved=self.cli('source-grant','--source',info['rule_source'],'--match','tool','--scope','account')
  self.assertEqual(saved['rule']['tool'],'mcp__browser__open');self.assertEqual(saved['rule']['match'],'tool')
  row=A.history_rows()[-1];self.assertEqual(row['decision'],'saved');self.assertEqual(row['source'],'user-rule')
  self.assertEqual(A.history_inspect(row['id'])['tool'],'mcp__browser__open')
