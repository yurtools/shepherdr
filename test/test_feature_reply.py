import home_guard  # noqa: F401
import json
from pathlib import Path
import re
import subprocess
import unittest

ROOT = Path(__file__).resolve().parent.parent


class SelectedReply(unittest.TestCase):
    def test_stale_chosen_reply_never_creates_feature_with_unrelated_tail(self):
        source = (ROOT / "mods/chat/main.js").read_text()
        method = re.search(r"  featureFrom\(row, cx\) \{(.*?)\n  \}", source, re.S).group(1)
        # Execute the actual method with a fixture of the rendered reply and
        # its current conversation, no window/core/session/log/prompt.
        script = """
const {featureReply,REMOTE_FEATURES_ENABLED,REMOTE_FEATURES_GATED}=await import('./core/feature-launch.js');
const calls=[], errors=[];
let space={id:'sp1',tabs:[{id:'tab'}]};
const panes=()=>[{pane:'pane',tab:'tab'}], spaces=()=>[space];
const agent={sessionOf:()=> 'session'}, startFeature=(...args)=>calls.push(args);
const toast=e=>errors.push(e);
const fn=new Function('panes','spaces','agent','startFeature','toast','featureReply','REMOTE_FEATURES_GATED','REMOTE_FEATURES_ENABLED',
 'return function(row,cx){'+BODY+'}');
const chat={myPane:()=> 'pane',kind:'codex',path:'fixture',conv:{items:[
 {id:'before',kind:'user',text:'Earlier context'},{id:'chosen',kind:'agent',text:'Chosen reply'},
 {id:'later',kind:'agent',text:'Unrelated later reply'}]}};
const actual=fn(panes,spaces,agent,startFeature,toast,featureReply,REMOTE_FEATURES_GATED,REMOTE_FEATURES_ENABLED);
actual.call(chat,{of:'missing',side:'agent',text:'Old reply'},{});
const stale=calls.length;
actual.call(chat,{of:'chosen',side:'agent',text:'Chosen reply'},{});
const valid=calls.at(-1)?.slice(1), localErrors=errors.length;
space={...space,id:'alpha/sp1',machine:'alpha'};
actual.call(chat,{of:'chosen',side:'agent',text:'Chosen reply'},{});
console.log(JSON.stringify({stale,valid,errors:localErrors,linkedCalls:calls.length-1,linkedError:errors.at(-1)?.body,gate:REMOTE_FEATURES_ENABLED}));
""".replace("BODY", json.dumps(method))
        r = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
        got = json.loads(r.stdout)
        # On the dependency base, stale=1 and its context contains all later
        # replies: this exact regression test fails there.
        self.assertEqual(got["stale"], 0, f"Stale reply caused {got['stale']} create action(s)")
        self.assertEqual(got["errors"], 1)
        self.assertEqual(got["valid"][0].count("Chosen reply"), 1)
        self.assertNotIn("Unrelated later reply", got["valid"][0])
        self.assertEqual(got["valid"][1], {"session": "session", "message": "chosen"})
        self.assertEqual(got["linkedCalls"], 0)
        self.assertFalse(got["gate"])
        self.assertIn("local spaces only", got["linkedError"])
        print("Exact Chat action: stale reply created zero Features; valid chosen reply included once.")


if __name__ == "__main__":
    unittest.main()
