import {expect,test} from 'bun:test';
import {featureViews, isFeatureAssistant, machineOf, chatPane} from './spaces.js';

const feature={id:'feature',space:'space',name:'Durable feature',tab:'stale-tab',pane:'stale-pane'};
function fixture() {
 return {features:[feature],spaces:[{id:'space',tabs:[{id:'tab'}]}],panes:[{pane:'chat',mod:'chat',tab:'tab'}],
  terminals:[{address:'agent',state:'live',labels:{'herdr.role':'feature','herdr.feature':'feature','herdr.chat':'chat'}}],slots:{},companions:{}};
}
test('feature identity survives startup, status/program/title changes and rebound Chat/Terminal panes',()=>{
 const s=fixture();
 for(const status of ['idle','working','blocked','done',{state:'working',app:'codex'}]) {
  s.terminals[0]={...s.terminals[0],status,program:{name:'Codex'},title:'Changing automatic title'};
  expect(featureViews(s).byTab.get('tab')).toBe(feature);
 }
 s.panes=[{pane:'terminal-pane',terminal:'agent',tab:'tab'}];delete s.terminals[0].labels['herdr.chat'];
 expect(featureViews(s).byPane.get('terminal-pane')).toBe(feature);
 s.panes=[{pane:'replacement-chat',mod:'chat',tab:'tab'}];s.terminals[0].labels['herdr.chat']='replacement-chat';
 expect(featureViews(s).byTab.get('tab')).toBe(feature);
});
test('an agentless or stopped restored chat uses its durable feature slot, never stored record addresses',()=>{
 const s=fixture();s.terminals=[];s.slots={'feature-feature':{feature:'feature',space:'space',tab:'tab',pane:'chat'}};
 expect(featureViews(s).byPane.get('chat')).toBe(feature);
 expect(featureViews({...s,slots:{}}).byTab.size).toBe(0);
 for(const change of [{tab:'stale-tab'},{pane:'stale-pane'},{space:'other'},{feature:'other'}]) {
  expect(featureViews({...s,slots:{'feature-feature':{...s.slots['feature-feature'],...change}}}).byTab.size).toBe(0);
 }
});
test('workers, ordinary agents, foreign spaces and obsolete/reused bindings cannot own a feature tab',()=>{
 const s=fixture();s.slots={'feature-feature':{feature:'feature',space:'space',tab:'tab',pane:'chat'}};
 for(const labels of [
  {'herdr.feature':'feature','herdr.task':'JOB-1'},
  {'herdr.feature':'feature','herdr.role':'worker'},
  {'herdr.feature':'feature','herdr.role':'feature','herdr.task':'JOB-1'},
  {'herdr.role':'coordinator'}, {},
 ]) {
  expect(featureViews({...s,terminals:[{...s.terminals[0],labels:{...labels,'herdr.chat':'chat'}}]}).byTab.size).toBe(0);
 }
 expect(featureViews({...s,features:[{...feature,space:'other'}]}).byTab.size).toBe(0);
 expect(featureViews({...s,spaces:[{...s.spaces[0],machine:'remote'}]}).byTab.size).toBe(0);
});
test('extra feature views and conflicting feature owners leave the host tab name alone',()=>{
 const s=fixture();s.companions={view:{pane:'chat'}};
 expect(featureViews(s).byTab.size).toBe(0);expect(featureViews(s).byPane.get('chat')).toBe(feature);
 s.companions={};s.features.push({...feature,id:'another'});s.panes.push({pane:'another-chat',mod:'chat',tab:'tab'});
 s.terminals.push({address:'another-agent',state:'live',labels:{'herdr.role':'feature','herdr.feature':'another','herdr.chat':'another-chat'}});
 expect(featureViews(s).byTab.size).toBe(0);
});
test('a current live feature view outranks a saved slot pointing to a reused empty chat',()=>{
 const s=fixture();s.spaces[0].tabs.push({id:'reused-tab'});s.panes.push({pane:'reused-chat',mod:'chat',tab:'reused-tab'});
 s.slots={'feature-feature':{feature:'feature',space:'space',tab:'reused-tab',pane:'reused-chat'}};
 expect([...featureViews(s).byTab.keys()]).toEqual(['tab']);expect(featureViews(s).byPane.has('reused-chat')).toBe(false);
});

// Characterization reference from the pre-index implementation.
function originalFeatureViews({ features = [], spaces = [], panes = [], terminals = [], slots = {}, companions = {} }) {
  const records = new Map(features.filter(r=>!r.creation&&!r.misplaced&&!String(r.space).includes("/")).map(r => [r.id, r]));
  const locations = new Map(spaces.filter(s => !s.machine).flatMap(s => s.tabs.map(t => [t.id, s.id])));
  const extras = new Set(Object.values(companions).map(r => r.pane));
  const visible = new Set(terminals.filter(k => isFeatureAssistant(k) && !machineOf(k.address) && panes.some(p => !extras.has(p.pane) &&
    (p.terminal === k.address || (p.mod === "chat" && p.pane === chatPane(k))))).map(k => k.labels["herdr.feature"]));
  const byPane = new Map(), byTab = new Map(), ambiguous = new Set();
  for (const p of panes) {
    const space = locations.get(p.tab);
    if (!space) continue;
    const attached = terminals.filter(k => k.state === "live" &&
      (k.address === p.terminal || (p.mod === "chat" && chatPane(k) === p.pane)));
    let id;
    if (attached.length) {
      // A stale slot must not claim a pane now occupied by another agent or a worker.
      if (!attached.every(k=>isFeatureAssistant(k)&&!machineOf(k.address)&&
          (!k.labels["herdr.coordinator.space"]||k.labels["herdr.coordinator.space"]===space))) continue;
      const ids = new Set(attached.map(k => k.labels["herdr.feature"]));
      if (ids.size !== 1) continue;
      id = attached[0].labels["herdr.feature"];
    } else if (p.mod === "chat") {
      const entry = Object.entries(slots).find(([slot, s]) => slot === `feature-${s.feature}` &&
        s.feature && s.space === space && s.pane === p.pane && s.tab === p.tab);
      id = entry?.[1].feature;
      if (visible.has(id)) continue; // A live owner outranks an obsolete slot's pane binding.
    }
    const record = records.get(id);
    if (!record?.name || record.space !== space) continue;
    byPane.set(p.pane, record);
    // A view beside an ordinary agent does not own that agent's tab name.
    if (extras.has(p.pane)) continue;
    if (byTab.has(p.tab) && byTab.get(p.tab).id !== id) ambiguous.add(p.tab);
    byTab.set(p.tab, record);
  }
  for (const tab of ambiguous) byTab.delete(tab);
  return { byPane, byTab };
}


test('indexed Feature views preserve ordering, duplicate and ambiguous claimants across mixed inventories',()=>{
 let seed=1329;const random=n=>{seed=(seed*1664525+1013904223)>>>0;return seed%n;};
 for(let run=0;run<500;run++){
  const features=Array.from({length:4},(_,i)=>({id:'f'+i,space:'space',name:'Feature '+i}));
  const spaces=[{id:'space',tabs:[{id:'t0'},{id:'t1'},{id:'t2'}]}];
  const panes=Array.from({length:random(12)},(_,i)=>({pane:'p'+random(7),tab:'t'+random(3),...(random(2)?{mod:'chat'}:{terminal:'a'+random(7)})}));
  const terminals=Array.from({length:random(18)},(_,i)=>({address:'a'+random(7),state:random(5)?'live':'finished',labels:{
   'herdr.role':['feature','worker','coordinator'][random(3)],'herdr.feature':'f'+random(4),
   ...(random(2)?{'herdr.chat':'p'+random(7)}:{}),...(random(4)?{}:{'herdr.task':'TASK-1'}),
   ...(random(3)?{}:{'herdr.coordinator.space':'foreign'})}}));
  const slots=Object.fromEntries(features.map(f=>['feature-'+f.id,{feature:f.id,space:'space',tab:'t'+random(3),pane:'p'+random(7)}]));
  const companions=random(2)?{extra:{pane:'p'+random(7)}}:{};
  const input={features,spaces,panes,terminals,slots,companions};
  const expected=originalFeatureViews(input),actual=featureViews(input);
  expect([...actual.byPane]).toEqual([...expected.byPane]);expect([...actual.byTab]).toEqual([...expected.byTab]);
 }
});
test('Feature inventory reads stay linear as panes increase',()=>{
 const s=fixture();let reads=0;
 s.terminals=Array.from({length:200},(_,i)=>({get address(){reads++;return 'a'+i;},state:'live',labels:{'herdr.role':'feature','herdr.feature':'feature','herdr.chat':'p'+i}}));
 for(const count of [200,1000]){
  s.panes=Array.from({length:count},(_,i)=>({pane:'p'+i,tab:'tab',mod:'chat'}));reads=0;
  featureViews(s);expect(reads).toBeLessThanOrEqual(200*4);
 }
});
