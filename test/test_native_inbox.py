import home_guard  # noqa: F401 -- keep all fixtures away from real Herdr state
import os
import subprocess
import unittest


class NativeInbox(unittest.TestCase):
    def test_verified_requests_and_copied_closure(self):
        root = home_guard.ROOT
        r = subprocess.run(["node", os.path.join(root, "test/fixtures/native-inbox-replay.mjs"), root],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("late matching end: ready; 0 needs, 0 copied, 0 current, 1 quiet ends", r.stdout)
        self.assertIn("no action, policy, live request, or replay", r.stdout)

    def test_native_request_decision_states_and_read_schedule(self):
        root = home_guard.ROOT
        r = subprocess.run(["node", os.path.join(root, "test/fixtures/native-request-timing.mjs"), root],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertRegex(r.stdout, r"checking=0, new missing metadata=[1-9]\d*")
        self.assertIn("direct refresh 0 ms after receipt", r.stdout)
