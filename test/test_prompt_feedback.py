"""Fresh prompts and migration preserve the feedback guidance and custom text."""
import home_guard  # noqa: F401
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'mods/tasks/bin'))
from herdr_task import space_instructions, templates


class PromptFeedback(unittest.TestCase):
    def test_fresh_roles_compose_common_and_role_instructions(self):
        common = (ROOT / 'tooling/shepherdr/common-instructions.md').read_text()
        cfg = {'everywhere': {'instructions': {'common': common}},
               'spaces': {'sample': {'instructions': {'common': 'Custom common.',
                                                       'worker': 'Custom worker.'}}}}
        with patch.object(space_instructions, 'HOME', str(ROOT)):
            for role in space_instructions.ROLES:
                name = 'assistant' if role == 'coordinator' else role
                source = (ROOT / 'templates' / (name + '.md')).read_text()
                body = templates.FRONT.sub('', source).strip()
                text = space_instructions.role_instructions(body, role, 'sample', cfg=cfg)
                self.assertIn(body, text)
                self.assertEqual(text.count('Custom common.'), 1)
                self.assertEqual('Custom worker.' in text, role == 'worker')
                self.assertIn('## Tooling', text)
                if role == 'worker':
                    for phrase in ('actual caller', 'inspect diagnostics', 'new evidence', 'next step'):
                        self.assertIn(phrase, text)
                if role == 'reviewer':
                    self.assertIn('distinguish defects from missing evidence', text)

    def test_previous_defaults_migrate_but_custom_text_does_not(self):
        old_worker = ('Keep status current and report meaningful milestones and pending long commands. '
                      'Run focused checks and identify the inputs and results they cover. Use the assigned '
                      'temporary folder for disposable work. Publish any evidence needed after completion '
                      'through the established task evidence or artifact workflow.')
        new_worker = templates.WORKER_MD.split('Trace the actual caller', 1)[1].split('\n\n## Return the result', 1)[0]
        previous = {
            'worker': templates.WORKER_MD.replace('Trace the actual caller' + new_worker, old_worker),
            'planner': templates.PLANNER_MD.replace(
                'For an authorized runtime, propose a small end-to-end milestone, its earliest meaningful check, and evidence of the integrated result.',
                'For an authorized runtime, propose a small end-to-end milestone.'),
            'reviewer': templates.REVIEWER_MD.replace(
                'Match evidence to the actual target, inputs, and requested behavior; reuse valid results and distinguish defects from missing evidence. Run additional targeted read-only checks where available and justified by a concrete gap.',
                'Validate evidence against the actual target and run additional targeted read-only checks where available and justified.'),
        }
        # The first YEF-1 default also migrates if it was saved without edits.
        current_feedback = templates.WORKER_MD.split("Trace the actual caller", 1)[1].split("\n\nKeep status current", 1)[0]
        previous_worker = templates.WORKER_MD.replace("Trace the actual caller" + current_feedback, 'Trace the actual caller and resolve uncertain dependencies against the version in use. Implement the smallest useful functional slice and exercise its normal path as early as authorized. Run the smallest relevant checks and inspect their actual diagnostics. Reuse existing tests and valid evidence. Add a harness or substitute environment only when the assignment or a demonstrated verification gap requires it; simplify or abandon one that obscures the failure.\n\nAfter a failed correction, collect new evidence or eliminate a plausible cause before another attempt. If attempts stop improving understanding, stop speculative changes and reassess the verified environment and assumptions; escalate a remaining blocker with evidence and the next step. Do not use a fixed retry count.')
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as old_dir:
            with patch.object(templates, 'TEMPLATES', directory), patch.object(templates, 'OLD_INSTRUCTIONS', old_dir):
                for role, prior in previous.items():
                    path = Path(directory, role + '.md')
                    path.write_text(templates.TEMPLATE_HEADS[role] + prior)
                    self.assertEqual(templates.instructions(role), templates.ROLE_BODIES[role].strip())
                    custom = prior.strip() + '\nPersonal instruction.'
                    path.write_text(templates.TEMPLATE_HEADS[role] + custom)
                    self.assertEqual(templates.instructions(role), custom)
                    self.assertIn('Personal instruction.', path.read_text())
                    path.unlink()
                    self.assertEqual(templates.instructions(role), templates.ROLE_BODIES[role].strip())
                path = Path(directory, 'worker.md')
                path.write_text(templates.TEMPLATE_HEADS['worker'] + previous_worker)
                self.assertEqual(templates.instructions('worker'), templates.WORKER_MD.strip())
