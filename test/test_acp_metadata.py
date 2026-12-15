"""ACP metadata probes use only inert synthetic executable and no live provider."""
import home_guard  # noqa: F401
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from herdr_task import acp_metadata as A


def reply(**updates):
    result = {"protocolVersion":1,"agentInfo":{"name":"Fixture ACP","version":"1.2.3"},
              "agentCapabilities":{"loadSession":True,"promptCapabilities":{"image":True},
                "sessionCapabilities":{"list":{},"resume":{},"fork":None},"mcpCapabilities":{"http":True}},
              "authMethods":[{"id":"never projected","opaque":"synthetic sensitive value"}]}
    result.update(updates)
    return json.dumps({"jsonrpc":"2.0","id":1,"result":result}).encode()


class AcpMetadata(unittest.TestCase):
    def test_sanitized_receipt_only_advertised_v1_fields(self):
        result=A.receipt(reply())
        self.assertEqual(result["protocolVersion"],1)
        self.assertEqual(result["agentInfo"],{"name":"Fixture ACP","version":"1.2.3"})
        self.assertEqual(result["authMethodCount"],1)
        self.assertFalse(result["agentFormVerified"])
        self.assertTrue(result["capabilities"]["sessionList"])
        self.assertTrue(result["capabilities"]["sessionResume"])
        self.assertFalse(result["capabilities"]["sessionFork"])
        self.assertTrue(result["capabilities"]["image"])
        self.assertFalse(result["capabilities"]["audio"])
        self.assertNotIn("synthetic sensitive value",json.dumps(result))
        self.assertNotIn("never projected",json.dumps(result))

    def test_malformed_unsupported_mismatched_or_duplicate_receipts_fail(self):
        raws=(reply(protocolVersion=2),reply(protocolVersion=True),
              reply(agentInfo={"name":"line\nbreak"}),reply(authMethods="not a list"),
              b'{"jsonrpc":"2.0","id":1,"id":2,"result":{}}',
              b'{"jsonrpc":"2.0","id":2,"result":{}}',
              b'{"jsonrpc":"2.0","id":1,"method":"terminal/create"}',
              b'\xff', b"x"*(A.MAX_FRAME+1))
        for raw in raws:
            with self.subTest(raw=raw[:100]):
                with self.assertRaises(A.AcpMetadataError):A.receipt(raw)

    def test_only_literal_transport_and_available_isolation_are_admitted(self):
        for exe,args in (("relative",["acp"]),("/bin/true",[]),("/bin/true",["acp","--extra"]),("/bin/true",["--acp"])):
            with patch.object(A.subprocess,"Popen") as launch:
                with self.assertRaises(A.AcpMetadataError):A.probe(exe,args)
                launch.assert_not_called()
        with patch.object(A,"BWRAP","/unavailable-bwrap"),patch.object(A.subprocess,"Popen") as launch:
            with self.assertRaisesRegex(A.AcpMetadataError,"isolation is unavailable"):A.probe("/bin/true",["acp"])
            launch.assert_not_called()


@unittest.skipUnless(os.environ.get("SHEP_TEST_ACP_ISOLATION")=="1","explicit local offline isolation proof")
class AcpOfflineIsolation(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(prefix="acp-metadata-fixture-")
        self.addCleanup(tmp.cleanup);self.root=Path(tmp.name)
        self.marker=self.root/"private-marker";self.marker.write_text("synthetic marker only")

    def executable(self,body):
        path=self.root/"acp-fixture"
        path.write_text("#!/usr/bin/python3\n"+body)
        path.chmod(0o700)
        return str(path)

    def test_actual_isolated_executable_only_receives_initialize(self):
        body=f'''
import os,socket,sys,json
assert sys.argv[1:] == ["acp"]
assert os.environ["HOME"] == "/private/home"
assert not os.path.exists({str(self.marker)!r})
assert "SYNTHETIC_PROVIDER_TOKEN" not in os.environ
for family in (socket.AF_INET,socket.AF_UNIX):
    try:socket.socket(family,socket.SOCK_STREAM)
    except PermissionError:pass
    else:raise AssertionError("network isolation ineffective")
req=json.loads(sys.stdin.readline())
assert req["method"]=="initialize" and req["params"]["clientCapabilities"]=={{}}
print(json.dumps({{"jsonrpc":"2.0","id":req["id"],"result":{{"protocolVersion":1,
    "agentInfo":{{"name":"Fixture","version":"1.0"}},
    "agentCapabilities":{{"sessionCapabilities":{{"list":{{}}}}}},
    "authMethods":[]}}}}),flush=True)
assert sys.stdin.read()==""
'''
        path=self.executable(body)
        with patch.dict(os.environ,{"SYNTHETIC_PROVIDER_TOKEN":"inert"}):
            result=A.probe(path,["acp"])
        self.assertEqual(result["agentInfo"]["name"],"Fixture")
        self.assertTrue(result["capabilities"]["sessionList"])
        self.assertFalse(result["agentFormVerified"])

    def test_unsolicited_request_and_timeout_fail_closed(self):
        path=self.executable('import sys;sys.stdin.readline();print(\'{"jsonrpc":"2.0","id":1,"method":"terminal/create"}\',flush=True)\n')
        with self.assertRaisesRegex(A.AcpMetadataError,"receipt"):A.probe(path,["acp"])
        path=self.executable("import time,sys;sys.stdin.readline();time.sleep(60)\n")
        with patch.object(A,"TIMEOUT",0.25):
            with self.assertRaises(A.AcpMetadataError):A.probe(path,["acp"])


if __name__=="__main__":unittest.main()
