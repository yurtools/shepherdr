import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'mods/workspace-sessions/bin/feature-history'
SID = '00000000-0000-0000-0000-000000000001'
SECOND = '00000000-0000-0000-0000-000000000002'
THIRD = '00000000-0000-0000-0000-000000000003'


class FeatureHistory(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='feature-history-')
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / 'account'
        self.home.mkdir()
        self.folder = self.root / 'project'
        self.folder.mkdir()
        self.input = {'kind': 'codex', 'home': str(self.home), 'session': SID, 'folder': str(self.folder)}

    def read(self, success=True, **changes):
        result = subprocess.run(['python3', str(HELPER), json.dumps({**self.input, **changes})],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0 if success else 1, result.stderr)
        data = json.loads(result.stdout)
        if not success:
            self.assertEqual(set(data), {'error'})
        return data

    def write(self, relative, row):
        path = self.home / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(row) + '\n')
        return path

    def codex(self, generation=None, base=None, *, prefix='sessions', cwd=None, source='cli'):
        path = prefix + '/2026/12/10/rollout-2026-12-10-' + SID + ('_' + generation if generation else '') + '.jsonl'
        payload = {'id': SID, 'cwd': str(cwd or self.folder), 'source': source, 'history_mode': 'paginated'}
        if base:
            payload['history_base'] = {'thread_id': base, 'end_ordinal_exclusive': 2, 'end_byte_offset': 123}
        return self.write(path, {'type': 'session_meta', 'ordinal': 2 if base else 0, 'payload': payload})

    def claude(self, project='project', cwd=None, session=SID):
        return self.write('projects/' + project + '/' + SID + '.jsonl', {
            'sessionId': session, 'cwd': str(cwd or self.folder), 'isSidechain': False, 'type': 'assistant',
        })

    def assertPath(self, result, path):
        self.assertEqual(result['path'], str(path))
        self.assertEqual(result['identity'], f'{path.stat().st_dev}:{path.stat().st_ino}')
        self.assertEqual(result['session'], SID)

    def test_exact_codex_and_no_writes(self):
        path = self.codex()
        data, st = path.read_bytes(), path.stat()
        self.assertPath(self.read(), path)
        self.assertEqual(path.read_bytes(), data)
        self.assertEqual(path.stat().st_mtime_ns, st.st_mtime_ns)
        alternate = self.root / 'other-account'
        alternate.mkdir()
        self.read(False, home=str(alternate))
        self.read(False, folder=str(self.root))
        self.read(False, session=SECOND)

    def test_unique_generation_leaf_not_latest_mtime(self):
        parent = self.codex()
        child = self.codex(SECOND, SID)
        os.utime(parent, (1000000000, 2000000000))
        self.assertPath(self.read(), child)
        self.codex(THIRD, SID)
        self.read(False)  # fork, not arbitrary mtime preference

    def test_duplicate_physical_generation_and_wrong_source(self):
        self.codex(source={'subagent': 'worker'})
        self.read(False)
        self.codex()
        self.codex(prefix='archived_sessions')
        self.read(False)

    def test_claude_exact_main_session_and_duplicate(self):
        path = self.claude()
        self.assertPath(self.read(kind='claude'), path)
        self.claude('another')
        self.read(False, kind='claude')

    def test_claude_wrong_cwd_and_session(self):
        self.claude(cwd=self.root)
        self.read(False, kind='claude')
        self.claude(session=SECOND)
        self.read(False, kind='claude')

    def test_symlink_file_and_account_rejected(self):
        path = self.codex()
        foreign = self.root / 'foreign.jsonl'
        path.rename(foreign)
        path.symlink_to(foreign)
        self.read(False)
        alias = self.root / 'aliased-account'
        alias.symlink_to(self.home, target_is_directory=True)
        self.read(False, home=str(alias))


if __name__ == '__main__':
    unittest.main()
