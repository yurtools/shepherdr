// Real Chromium interaction against chat-permission-web.ts, no real answers.
// Use only the existing task browser, a loopback fixture and its inert routes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
const [cdp, base, shots] = process.argv.slice(2);
assert(cdp && /^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser = await chromium.connectOverCDP(cdp);
const page = browser.contexts().flatMap(c => c.pages()).find(p => new URL(p.url()).origin === base);
assert(page, 'Open the loopback permission fixture in the task browser first');
const fixture = async (body?: Record<string,unknown>) => {
  const r = body ? await page.request.post(base+'/fixture/control',{data:body}) : await page.request.get(base+'/fixture/state');
  assert(r.ok());return r.json();
};
const button=(name:string)=>page.getByRole('button',{name,exact:true});
const feedback=(lane:string)=>page.locator(`[data-permission-feedback=${lane}]`);
const visible=async (piece:string)=>page.getByText(piece,{exact:false}).first().waitFor({state:'visible'});
const waitFixture=async(predicate:(state:any)=>boolean,description:string)=>{
  const until=Date.now()+20000;
  while(Date.now()<until){if(predicate(await fixture()))return;await Bun.sleep(50);}
  assert.fail(`Fixture did not reach ${description}`);
};
const waitState=(expected:string)=>waitFixture(state=>state.adviceState===expected,expected);
const enabled=async(name:string)=>{await page.waitForFunction(name=>[...document.querySelectorAll('button')].some(b=>b.textContent?.trim()===name&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'),name);};
const disabled=async(name:string)=>{await page.waitForFunction(name=>[...document.querySelectorAll('button')].some(b=>b.textContent?.trim()===name&&b.getAttribute('aria-disabled')==='true'),name);};
const shot=async(name:string)=>{if(shots)await page.screenshot({path:join(shots,name+'.png')});};
const reset=async(extra:Record<string,unknown>={},compact=false)=>{
  await fixture({replace:true,closed:false,unreachable:false,failed:false,delay:2000,startDelay:1000,...extra});
  const s=await fixture();await visible(`Read synthetic-${s.generation}.txt`);
  if(compact){await page.locator('[data-permission-activity]').waitFor({state:'visible'});for(const label of ['Allow once','Deny','Advice','Delegate decision'])await button(label).waitFor({state:'detached'});}
  else await enabled('Advice');
  return s;
};
const latency: number[]=[];
async function pressAdvice(){
  await page.evaluate(()=>{
    const node=document.querySelector('[data-permission-feedback=advice]')!;
    const old=node.textContent;
    document.addEventListener('click',()=>{
      const start=performance.now();
      const observer=new MutationObserver(()=>{if(node.textContent===old)return;Object.assign(window,{fixtureLatency:performance.now()-start});observer.disconnect();});
      observer.observe(node,{childList:true,subtree:true,characterData:true});
    },{once:true,capture:true});
    Object.assign(window,{fixtureLatency:null});
  });
  const box=await button('Advice').boundingBox();assert(box);
  await button('Advice').click();
  await page.waitForFunction(()=>typeof (window as any).fixtureLatency==='number');
  latency.push(await page.evaluate(()=>(window as any).fixtureLatency));
  // Physical extra click on the same control while its async request is pending.
  const current=await button('Advice').boundingBox();assert(current);await page.mouse.click(current.x+current.width/2,current.y+current.height/2);
}
try {
  await page.setViewportSize({width:1280,height:800});await page.goto(base);await visible('Synthetic permission fixture.');
  await button('Request origin').click();await page.getByText('Working',{exact:true}).waitFor();
  const baseline=(await fixture()).activity.length;
  // Hold the inert start stage long enough to inspect its separate controls.
  let before=await reset({delay:5000,startDelay:5000});await pressAdvice();await disabled('Advice');await enabled('Allow once');await enabled('Deny');await enabled('Delegate decision');
  await visible('Preparing an Advice worker');
  await visible('Advice worker is preparing an explanation');await page.getByText('Advice worker is preparing an explanation',{exact:false}).first().scrollIntoViewIfNeeded();await shot('desktop-pending');
  const initial=(await fixture()).activity.length;assert.equal(initial-before.activity.length,1);
  await button('Copied view').click();await visible('Read synthetic-'+before.generation+'.txt');await disabled('Advice');await enabled('Deny');
  await page.setViewportSize({width:390,height:844});await visible('Advice worker is preparing an explanation');await shot('phone-copy-pending');
  await waitState('ready');await visible('This is a synthetic explanation');await enabled('Deny');await page.getByText('This is a synthetic explanation',{exact:false}).first().scrollIntoViewIfNeeded();await shot('phone-copy-result');
  assert.equal((await fixture()).activity.length,initial);
  // A fresh connection sees the current request and existing journal, not a replay.
  before=await reset({delay:8000});await pressAdvice();await disabled('Advice');
  const connected=(await fixture()).connections;await fixture({disconnect:true});
  await waitFixture(state=>state.connections>connected,'a new websocket connection');
  await visible('Advice worker is preparing an explanation');await disabled('Advice');
  await button('Cancel advice').click();await waitState('cancelled');await visible('No decision was sent');await enabled('Allow once');
  await page.getByText('No decision was sent',{exact:false}).first().scrollIntoViewIfNeeded();await shot('phone-cancelled');assert.equal((await fixture()).activity.length-before.activity.length,2);
  // Error, timeout, and retry are observations; no command runs.
  before=await reset({failed:true});await pressAdvice();await waitState('failed');await visible('did not return a usable explanation');await enabled('Advice');await page.getByText('did not return a usable explanation',{exact:false}).first().scrollIntoViewIfNeeded();await shot('phone-failed');
  await fixture({advice:'expired'});await visible('Advice timed out');await enabled('Advice');
  // The same ID with a different payload must not inherit an outstanding attempt.
  before=await reset({delay:3500});await pressAdvice();await disabled('Advice');await waitState('pending');
  await reset();await page.waitForTimeout(3600);assert.equal((await fixture()).adviceState,'');await enabled('Advice');
  assert.equal(await feedback('advice').textContent(),'Advice does not decide permission.');
  before=await reset({delay:3500});await pressAdvice();await waitState('pending');await fixture({closed:true});await visible('request no longer waiting');
  await button('Advice').waitFor({state:'detached'});await page.waitForTimeout(3600);assert.equal((await fixture()).adviceState,'pending');
  // Checking/valid delegation is compact; human fallback restores controls.
  await reset({review:'checking'},true);await visible('Checking saved rules');await shot('phone-checking');
  // The copied worker's activity is not the Assistant's own input prompt.
  assert.notEqual(await page.locator('textarea[name=message]').getAttribute('aria-label'),'Reply instead…');
  await page.setViewportSize({width:1280,height:800});await button('Request origin').click();await visible('Checking saved rules');
  await page.getByRole('textbox',{name:'Approval in progress'}).waitFor({state:'visible'});
  const actionCount=(await fixture()).activity.length;await page.getByRole('textbox',{name:'Approval in progress'}).fill('Synthetic draft stays while reviewing');
  await button('Send').waitFor({state:'visible'});assert(await button('Send').isDisabled());await page.getByRole('textbox',{name:'Approval in progress'}).press('Enter');
  assert.equal(await page.getByRole('textbox',{name:'Approval in progress'}).inputValue(),'Synthetic draft stays while reviewing');assert.equal((await fixture()).activity.length,actionCount);
  await page.getByRole('textbox',{name:'Approval in progress'}).fill('');await button('Copied view').click();await page.setViewportSize({width:390,height:844});

  await reset({review:'assistant',reviewProgress:{reviewer:'feature',delivery:'sent',owner_availability:'busy',reason:'review-pending',expires:Date.now()/1000-1}});await visible('Assistant review expired');await enabled('Allow once');
  await reset({review:'assistant',reviewProgress:{reviewer:'feature',delivery:'sent',owner_availability:'busy',reason:'review-pending'}},true);
  const priorIntervention=(await fixture()).activity.length;await shot('phone-delegated-compact');
  await visible('Waiting for Feature Assistant review');await enabled('Decide myself');await button('Decide myself').click();await visible('busy or blocked');await visible('Delegation continues');assert.equal((await fixture()).activity.length,priorIntervention);await disabled('Delegate decision');await enabled('Advice');await enabled('Deny');await page.getByText('busy or blocked',{exact:false}).first().scrollIntoViewIfNeeded();await shot('phone-owner-busy');
  await fixture({review:'person',reviewProgress:{reason:'review-unavailable',delivery:'not-sent'}});await enabled('Delegate decision');await enabled('Deny');
  // New review route: queued/running are quiet, human reveal is non-mutating,
  // and a real verified ask/failure brings the full original decision back.
  const beforeReview=await reset();await enabled('Delegate decision');await button('Delegate decision').click();
  await visible('Preparing independent review');await enabled('Decide myself');await shot('phone-independent-queued');
  await button('Decide myself').click();await visible('Reviewer start is not confirmed');await visible('Delegation continues');
  await disabled('Delegate decision');await enabled('Allow once');await enabled('Deny');await enabled('Advice');
  const queued=await fixture();assert.equal(queued.activity.length,beforeReview.activity.length+1);assert.equal(queued.activity.at(-1).command,'review');
  await fixture({review:'assistant',reviewProgress:{reviewer:'independent',delivery:'sent',reason:'review-pending',expires:queued.reviewProgress.expires}});
  await visible('Reviewer start confirmed');await enabled('Hide controls');await button('Hide controls').click();
  await visible('Waiting for independent review');await enabled('Decide myself');await button('Allow once').waitFor({state:'detached'});await shot('phone-independent-reviewing');
  await fixture({review:'person',reviewProgress:{reviewer:'independent',reason:'assistant-asked',review_reason:'The synthetic target is unknown.'}});
  await visible('Independent reviewer asks you: The synthetic target is unknown.');await enabled('Delegate decision');await enabled('Allow once');await enabled('Deny');await shot('phone-independent-handback');
  await reset({review:'person',reviewProgress:{reviewer:'independent',reason:'review-invalid-result'}});await visible('decision could not be verified');await enabled('Allow once');await enabled('Delegate decision');
  await reset({review:'assistant',reviewProgress:{reviewer:'independent',delivery:'sent',reason:'review-pending',expires:Date.now()/1000-1}});await visible('Independent review expired');await enabled('Deny');
  // Check actual receipt history: only inert information requests, never answers.
  const state=await fixture(), activity=state.activity.slice(baseline);assert(activity.every((a:any)=>a.type==='permission-info'));
  console.log(JSON.stringify({browser:'Chromium desktop and 390×844 viewport',clickToDomMs:latency.map(x=>Math.round(x*10)/10),transport:'inert fixture only',informationRequests:activity.length,answers:0,checks:'duplicate press, copied view, resize, delayed result, reconnect, cancellation, failure, expiry, replacement, closure, busy/missing owner, compact checking/delegation, expiry, non-mutating manual reveal, independent review receipt, queue/start/hand-back/failure'},null,2));
} finally { await browser.close(); }
