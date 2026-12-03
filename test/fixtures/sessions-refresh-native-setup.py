"""Assemble the inert native check; never load an installed mod's init."""
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
source = root / "mods/workspace-sessions"
dest = Path(sys.argv[1])
# Use a new scratch directory only (never overwrite any installed mod).
dest.mkdir()
(dest / "core").mkdir()
for name in ("sidebar.js", "history-refresh.js", "pane-refresh-view.js", "ui.js",
             "stamp.js", "keyholder.js", "core/pane-refresh.js", "core/feature-state.js", "mod.json"):
    shutil.copyfile(source / name, dest / name)
shutil.copyfile(source / "main.js", dest / "sessions.js")
shutil.copyfile(root / "mods/spaces-chat/machine-connection-row.js", dest / "machine-connection-row.js")
shutil.copyfile(Path(__file__).with_name("sessions-refresh-native.js"), dest / "main.js")
# Real draw methods, but their live data and action routes are replaced in
# scratch. No installed paths, helpers, reads, writes or lifecycle dispatch.
for name, replacements in {
    "sessions.js": [('import { props, theme, closeOverlay, nextCommand, spaces as currentSpaces } from "herdr";',
                     'import { theme } from "herdr";\nimport { props, closeOverlay, nextCommand, spaces as currentSpaces } from "./fixture-io.js";')],
    "sidebar.js": [('import { theme, shared } from "herdr";','import { theme } from "herdr";\nimport { shared } from "./fixture-io.js";'),
                   ('import { spaces as currentSpaces } from "herdr";','import { spaces as currentSpaces } from "./fixture-io.js";')],
}.items():
    text = (dest / name).read_text()
    for old, new in replacements:
        assert old in text, name
        text = text.replace(old, new)
    (dest / name).write_text(text)
(dest / "fixture-io.js").write_text("""
export const scope={space:"fixture",folder:"/fixture/project"};
export const space={id:scope.space,folder:scope.folder,name:"Fixture project",active:true,tabs:[]};
export const rows=[1,2].map(i=>({key:"fixture-"+i,space:scope.space,folder:scope.folder,cwd:scope.folder,
  home:"/fixture/account-"+i,session:"fixture-session-"+i,path:"/fixture/log-"+i,title:"Saved conversation "+i,
  account:i===1?"Account one":"Account two",model:"Saved model",updated:1780000000000-i,argv:[],terminal:null,kind:"codex"}));
export const features=[{id:"fixture-feature",space:scope.space,name:"Retained Feature",status:"active",session:"saved"}];
export const spaces=()=>[space];
export const terminals=()=>[{address:"fixture-worker",state:"live",status:"working",labels:{"herdr.feature":"fixture-feature","herdr.task":"FIX-1"}}];
export const props=()=>({space:scope.space,pane:"fixture-pane",overlay:"fixture-dialog"});
export const shared=k=>k==="workspace.features"?features:null;
export const blocked=()=>{throw Error("Fixture cannot execute actions");};
export const closeOverlay=blocked,nextCommand=blocked;
""")
(dest / "live.js").write_text('export {spaces,terminals} from "./fixture-io.js"; export const inRender=f=>f();')
# Use exact pure scope and row functions from this branch, with inert I/O.
src = (source / "session-history.js").read_text()
pure = src[src.index("export function historyScope"):src.index("const text = x")]
(dest / "session-history.js").write_text('import {shared,spaces as currentSpaces,blocked} from "./fixture-io.js";\n' +
                                        pure + '\nexport const historyRead=blocked,openHistory=blocked,requestSession=blocked;')
(dest / "features.js").write_text("""
import {features,blocked} from "./fixture-io.js";
export const featureRecords=()=>features,misplacedFeatures=()=>[];
export const featureRequest=blocked,startFeature=blocked,workspaceCall=blocked,refreshLinkedFeatures=blocked;
export const REMOTE_FEATURES_ENABLED=false,REMOTE_FEATURES_GATED="Linked Features are gated.";
""")
(dest / "feature-list-refresh.js").write_text("""
import {blocked} from "./fixture-io.js";
export const featureListStatus=()=>({phase:"stale",error:"Could not read Feature owner records.",manual:false,hasGood:true});
export const requestFeatureList=blocked,featureRowCurrent=()=>false,verifyFeatureRow=blocked,selectedFeatureSpace=()=>true;
""")
(dest / "native-feature-routing.js").write_text('import {blocked} from "./fixture-io.js"; export const linkedFeatureListing=()=>null,queueNativeFeature=blocked;')
