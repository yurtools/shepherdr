import home_guard  # noqa: F401
import tempfile
import unittest
from pathlib import Path
import test_reboot_inventory  # adds the guarded herdr_task path
from herdr_task import reboot_ui as UI, admission as A

class Controller(unittest.TestCase):
    def test_cas_and_restart_keep_scope_and_invalidation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            base={'version':1,'owner':'core-one'}
            get={**base,'op':'get'}
            initial=UI.store(root,'core-one',get)
            self.assertEqual(initial['revision'],0)
            value={'operation':'prep-one','plan':{'invalidated':True},'pending':{'op':'stop'}}
            put={**base,'op':'put','revision':0,'value':value}
            self.assertEqual(UI.store(root,'core-one',put)['revision'],1)
            with self.assertRaises(A.Refused):
                UI.store(root,'core-one',put)
            self.assertEqual(UI.store(root,'core-one',get)['value'],value)
            with self.assertRaises(A.Refused):
                UI.store(root,'core-two',{'version':1,'owner':'core-two','op':'get'})
            with self.assertRaises(A.Refused):
                UI.store(root,'core-one',{**put,'revision':1,'value':{'tooLarge':'x'*UI.LIMIT}})
            self.assertEqual(UI.store(root,'core-one',get)['revision'],1)
            self.assertFalse((root/'journal.json').exists())  # independent of owner admission
