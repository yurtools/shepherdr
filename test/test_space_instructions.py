import home_guard  # noqa: F401
import contextlib,io,json,sys,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'mods/tasks/bin'))
from herdr_task import assistant_settings, space_instructions as prompts
class SpaceInstructions(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
  self.cfg={'everywhere':{'coordinator':{'agent':'codex'}},'spaces':{'a':{'folder':'/repo','instructions':{'coordinator':'Assistant A','feature':'Feature A','worker':'Worker A','reviewer':'Reviewer A'}},'b':{'folder':'/repo','instructions':{'worker':'Worker B','reviewer':'Reviewer B'}}}}
 def test_each_role_uses_only_the_selected_space_and_preserves_the_global_body(self):
  before=json.dumps(self.cfg)
  for role in prompts.ROLES:
   extra=prompts.space_instructions(role,'a',cfg=self.cfg);text=prompts.append_instructions('GLOBAL '+role,extra)
   self.assertTrue(text.startswith('GLOBAL '+role));self.assertIn(extra,text)
  self.assertEqual(prompts.space_instructions('worker','missing',cfg=self.cfg),'');self.assertEqual(prompts.space_instructions('worker','b',cfg=self.cfg),'Worker B');self.assertEqual(json.dumps(self.cfg),before)
 def test_no_addition_is_applied_without_an_unambiguous_space(self):
  s=SimpleNamespace(loc={'folder':'/repo'})
  self.assertEqual(prompts.space_instructions('worker',None,s,self.cfg),'')
  self.assertEqual(prompts.append_instructions('global\n','  '),'global\n')
 def test_worker_and_reviewer_additions_are_isolated_and_never_rewrite_global_templates(self):
  s=SimpleNamespace(path=str(self.root/'tasks.json'),loc={'folder':'/repo'});task={'id':7,'space':'a'}
  def load(role):return 'GLOBAL '+role+' ~/.config/herdr-core/templates/reviewer.md'
  with patch.object(prompts,'read_settings',return_value=self.cfg):
   a=prompts.worker_instructions(s,task,load=load);b=prompts.worker_instructions(s,{'id':8,'space':'b'},load=load)
  self.assertIn('Worker A',a);self.assertNotIn('Worker B',a);self.assertIn('Worker B',b)
  files=list(self.root.glob('*.reviewer.md'));self.assertEqual(len(files),2)
  bodies=[p.read_text() for p in files];self.assertTrue(any('Reviewer A' in x for x in bodies));self.assertTrue(any('Reviewer B' in x for x in bodies))
  self.assertIn('~/.config/herdr-core/templates/reviewer.md followed by',a)
  self.assertFalse(any('GLOBAL reviewer' in x for x in bodies),'the global prompt is read afresh by the reviewer, not snapshotted')
 def test_cli_composes_current_global_and_space_text_without_changing_the_file(self):
  path=self.root/'assistant.md';path.write_text('---\ncommand: codex\n---\nGLOBAL ONE\n')
  args=SimpleNamespace(role='coordinator',space='a',extra_only=False,json=True)
  with patch.object(prompts,'TEMPLATES',str(self.root)),patch.object(prompts,'read_settings',return_value=self.cfg):
   output=io.StringIO()
   with contextlib.redirect_stdout(output):prompts.cmd_instructions(args)
   text=json.loads(output.getvalue())['text'];self.assertLess(text.index('GLOBAL ONE'),text.index('Assistant A'));self.assertNotIn('command:',text)
   self.assertEqual(path.read_text(),'---\ncommand: codex\n---\nGLOBAL ONE\n')

 def test_common_instructions_are_added_once_for_every_role_and_only_the_selected_space(self):
  self.cfg["everywhere"]["instructions"] = {"common": "Shared verification"}
  self.cfg["spaces"]["a"]["instructions"]["common"] = "Project A branch rules"
  self.cfg["spaces"]["b"]["instructions"]["common"] = "Project B context"
  for role in prompts.ROLES:
   with self.subTest(role=role):
    body = prompts.role_instructions("Role instructions", role, "a", cfg=self.cfg)
    self.assertTrue(body.startswith("Role instructions\n\n## Common instructions\n\nShared verification"))
    self.assertEqual(body.count("Shared verification"), 1)
    self.assertIn("## Common instructions for this space\n\nProject A branch rules", body)
    self.assertNotIn("Project B context", body)
    extra = prompts.space_instructions(role, "a", cfg=self.cfg)
    if extra:
     self.assertLess(body.index("Project A branch rules"), body.index(extra))
  s = SimpleNamespace(loc={"folder": "/repo"}, path=str(self.root / "tasks.json"))
  with patch.object(prompts, "read_settings", return_value=self.cfg):
   fresh = prompts.terminal_tooling({"labels": {"herdr.role": "worker", "herdr.task.space": "a"}}, fresh=True)
   self.assertIn("Project A branch rules", fresh)
   prompts.worker_instructions(s, {"id": 7, "space": "a"}, load=lambda role: role)
  reviewer = next(self.root.glob("*.reviewer.md")).read_text()
  self.assertIn("Shared verification", reviewer)
  self.assertIn("Project A branch rules", reviewer)
  self.assertIn("Reviewer A", reviewer)

 def test_shipped_common_rules_are_used_until_the_global_setting_is_edited(self):
  guide = self.root / prompts.TOOLING_DIRECTORY / prompts.COMMON_DEFAULTS
  guide.parent.mkdir(parents=True)
  guide.write_text("Shipped common rules.\n")
  with patch.object(prompts, "HOME", str(self.root)):
   self.assertIn("Shipped common rules.", prompts.role_instructions("Reviewer", "reviewer", "a", cfg=self.cfg))
   self.cfg["everywhere"]["instructions"] = {"common": ""}
   self.assertNotIn("## Common instructions", prompts.role_instructions("Reviewer", "reviewer", "a", cfg=self.cfg))
   self.cfg["everywhere"]["instructions"] = {"common": "Custom rules."}
   self.assertIn("Custom rules.", prompts.role_instructions("Planner", "planner", None, cfg=self.cfg))

 def test_tooling_inherits_by_space_and_filters_by_role(self):
  self.cfg['everywhere']['tooling']=[
   {'name':'Build','path':'~/skills/build/SKILL.md'},
   {'name':'Worker only','path':'/tools/worker.md','roles':['worker']},
   {'name':'Invalid relative path','path':'tools/unsafe.md'},
  ]
  self.cfg['spaces']['a']['tooling']=[
   {'name':'Build copy','path':'~/skills/build/SKILL.md'},
   {'name':'Plan review','path':'/tools/review.md','roles':['reviewer']},
  ]
  self.cfg['spaces']['b']['tooling']=[{'name':'Space B tool','path':'/tools/b.md'}]
  reviewer=prompts.tooling_block('reviewer','owner/a',cfg=self.cfg)
  self.assertIn('/.config/herdr-core/tooling/shepherdr/SKILL.md',reviewer)
  self.assertIn(str(Path.home()/'skills/build/SKILL.md'),reviewer)
  self.assertIn('/tools/review.md',reviewer)
  self.assertNotIn('Build copy',reviewer)
  self.assertNotIn('/tools/worker.md',reviewer)
  self.assertNotIn('/tools/b.md',reviewer)
  self.assertNotIn('unsafe.md',reviewer)
  worker=prompts.tooling_block('worker','b',cfg=self.cfg)
  self.assertIn('/tools/worker.md',worker)
  self.assertIn('/tools/b.md',worker)
  self.assertNotIn('/tools/review.md',worker)

 def test_tooling_uses_the_edited_guide_metadata_and_configured_descriptions(self):
  guide=self.root/prompts.TOOLING_DIRECTORY/'SKILL.md'
  guide.parent.mkdir(parents=True)
  guide.write_text('---\nname: shepherdr\ndescription: >-\n  Use for your assigned\n  review procedure.\n---\nPrivate guide body.\n')
  self.cfg['spaces']['a']['tooling']=[
   {'name':'Build', 'path':'/tools/build.md', 'description':'Check the build.', 'roles':['worker']},
  ]
  with patch.object(prompts,'HOME',str(self.root)):
   worker=prompts.tooling_block('worker','a',cfg=self.cfg)
   reviewer=prompts.tooling_block('reviewer','a',cfg=self.cfg)
   self.assertIn('"description": "Use for your assigned review procedure."',worker)
   self.assertIn('"description": "Use for your assigned review procedure."',reviewer)
   self.assertIn('"description": "Check the build."',worker)
   self.assertNotIn("Check the build.",reviewer)
   self.assertNotIn("Private guide body.",worker)
   guide.write_text('---\ndescription: Follow the updated review procedure.\n---\n')
   self.assertIn("Follow the updated review procedure.", prompts.tooling_block('worker','a',cfg=self.cfg))

 def test_resume_hook_only_refreshes_the_managed_roles_tooling(self):
  self.cfg['spaces']['a']['tooling']=[{'name':'Worker only','path':'/tools/worker.md','roles':['worker']}]
  labels={'herdr.role':'worker','herdr.task.space':'a'}
  with patch.object(assistant_settings,'hc_json',return_value={'labels':labels}), \
       patch.object(assistant_settings.reactions,'agent_note',return_value='Reactions'), \
       patch.object(prompts,'read_settings',return_value=self.cfg):
   self.assertEqual(assistant_settings.session_note('t1','startup'),'Reactions')
   self.assertIn('/tools/worker.md',assistant_settings.session_note('t1','resume'))
   self.assertIn('/tools/worker.md',assistant_settings.session_note('t1','compact'))
   output=io.StringIO()
   with patch('sys.stdin',io.StringIO('{"source":"resume"}')),contextlib.redirect_stdout(output):
    assistant_settings.cmd_session_note(SimpleNamespace(terminal='t1'))
   self.assertIn('/tools/worker.md',json.loads('"'+output.getvalue()+'"'))
   labels.clear()
   self.assertEqual(assistant_settings.session_note('t1','resume'),'Reactions')
