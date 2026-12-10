"""Generated names follow Herdr core limits; full identities remain separate."""
import home_guard  # noqa: F401
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mods/tasks/bin'))
from herdr_task import base, launch

class TerminalNames(unittest.TestCase):
    def test_guard_preserves_valid_names_and_distinguishes_long_prefixes(self):
        self.assertEqual(base.terminal_name('herdr-automations'), 'herdr-automations')
        self.assertEqual(base.terminal_name('a'*32), 'a'*32)
        long = 'same-prefix-' * 5
        self.assertRegex(base.terminal_name(long+'a'), r'^[a-z0-9_-]{1,32}$')
        self.assertEqual(base.terminal_name(long+'a'), base.terminal_name(long+'a'))
        self.assertNotEqual(base.terminal_name(long+'a'), base.terminal_name(long+'b'))
        self.assertRegex(base.terminal_name('Hey: こんにちは!'), r'^[a-z0-9_-]{1,32}$')

    def test_common_agent_launch_bounds_display_name_not_authority_labels(self):
        long = 'generated-worker-name-' + 'b'*64
        label = 'herdr.review.attempt=' + 'b'*64
        with mock.patch.object(launch, 'low_priority', side_effect=lambda cmd, name: cmd) as low:
            argv = launch.agent_process_command(['synthetic-provider'], '/fixture', long,
                                              ['--label', label], ['--no-parent'], transient=True)
        self.assertEqual(argv[argv.index('--name')+1], base.terminal_name(long))
        self.assertEqual(low.call_args.args[1], base.terminal_name(long))
        self.assertIn(label, argv)

if __name__ == '__main__':
    unittest.main()
