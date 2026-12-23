import home_guard  # noqa: F401
import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / 'mods/tasks/bin/herdr-task'

class ToolingPreview(unittest.TestCase):
 def test_real_cli_matches_launch_and_explains_rows(self):
  with tempfile.TemporaryDirectory() as tmp:
   root = Path(tmp)
   guide = root / 'guide.md'; guide.write_text('private guide body')
   missing = root / 'missing.md'
   cfg = {'everywhere': {'instructions': {'common': 'common'}, 'tooling': [
    {'name': 'JVM', 'path': str(guide)},
    {'name': 'Duplicate', 'path': str(root / 'sub/../guide.md')},
    {'name': 'Missing', 'path': str(missing)}]},
    'spaces': {'pilot': {'tooling': [{'name': 'Implementation', 'path': str(root / 'worker.md'), 'roles': ['worker']}]}, 'control': {}}}
   settings = root / 'settings.json'; settings.write_text(json.dumps(cfg))
   env = dict(os.environ, HERDR_TASK_SETTINGS=str(settings))
   def call(role, space, mode):
    return json.loads(subprocess.check_output([sys.executable, str(CLI), 'instructions', '--role', role, '--space', space, mode, '--json'], env=env, text=True))
   for role, space in [('worker', 'pilot'), ('reviewer', 'pilot'), ('worker', 'control')]:
    preview = call(role, space, '--tooling-preview'); launch = call(role, space, '--launch-context')
    self.assertEqual(preview['toolingChars'], len(launch['tooling']))
    rows = preview['rows']; names = [r['name'] for r in rows if r['included']]
    self.assertEqual('Implementation' in names, role == 'worker' and space == 'pilot')
    self.assertIn('JVM', names); self.assertNotIn('Duplicate', names)
    duplicate = next(r for r in rows if r['name'] == 'Duplicate')
    self.assertEqual(duplicate['winner'], 'JVM')
    self.assertEqual(duplicate['winnerOrigin'], 'everywhere')
    self.assertEqual(duplicate['path'], str(root / 'sub/../guide.md'))
    self.assertEqual(duplicate['status'], 'readable')
    self.assertEqual(next(r for r in rows if r['name'] == 'Missing')['status'], 'missing')
    self.assertNotIn('private guide body', json.dumps(preview))
    if role == 'reviewer': self.assertEqual(next(r for r in rows if r['name'] == 'Implementation')['reason'], 'Excluded for this role')
