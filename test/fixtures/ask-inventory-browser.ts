// Existing task Chromium only, using the inert real-reader fixture.
// No permission/action click or send is performed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
const [cdp,base,shots,mode]=process.argv.slice(2);
assert(cdp&&/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser=await chromium.connectOverCDP(cdp);
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===base);
assert(page,'Open the fixture in the task browser first');
await page.bringToFront();
const state=async()=>{
 const r=await page.request.get(base+'/fixture/state');assert(r.ok());return r.json();
};
const control=async(kind:string)=>{
 const r=await page.request.post(base+'/fixture/control',{data:{kind}});assert(r.ok());return r.json();
};
const visible=async(text:string)=>page.waitForFunction(text=>document.body.innerText.includes(text),text);
const buttons=(name:string)=>page.getByRole('button',{name,exact:true}).filter({visible:true});
const checkButtons=async(disabled:boolean,count=1)=>{
 await page.waitForFunction(({disabled,count})=>{
  const visible=(b:Element)=>(b as HTMLElement).getClientRects().length>0;
  const nodes=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='Allow once'&&visible(b));
  return nodes.length>=count&&nodes.every(b=>b.matches(':disabled')===disabled);
 },{disabled,count});
 assert.equal(await buttons('Deny').first().isDisabled(),disabled);
};
const shot=async(name:string)=>{if(shots)await page.screenshot({path:join(shots,name+'.png')});};
const waitConnection=async(n:number)=>{
 const until=Date.now()+20_000;
 while(Date.now()<until){if((await state()).connections>n)return;await Bun.sleep(100);}
 assert.fail('No fresh fixture WebSocket connection');
};
const verified=(s:any,stale:boolean,needs=1)=>{
 assert.equal(s.open.length,1);assert.equal(s.open[0].stale,stale);assert.equal(s.ends.length,0);assert.equal(s.needs.length,needs);
 assert.equal(s.chats.length,2);
 const q=s.chats.map((c:any)=>c.questions[0]);assert(q.every((x:any)=>x&&x.id===q[0].id&&x.requestHash===q[0].requestHash&&!!x.inventoryStale===stale));
 assert(s.chats.every((c:any)=>c.questions.length===1&&c.ends.length===0));
 if(needs)assert.equal(s.needs[0].question.inventoryRevision,q[0].inventoryRevision);
 assert.equal(s.actions,0);
};
try{
 await page.setViewportSize({width:1280,height:800});
 await page.goto(base+'/?place=fixture-space');
 if((await state()).stage==='checking')await control('manual');
 await visible('Waiting for your decision');await checkButtons(false);
 if(mode==='initial'){
  const neutral=async()=>{
   await visible('Checking saved rules');
   await page.waitForFunction(()=>![...document.querySelectorAll('button')].some(b=>b.textContent?.trim()==='Allow once'&&b.getClientRects().length));
   verified(await state(),false,0);
  };
  await control('checking-finite');await neutral();await shot('initial-desktop-checking');
  await control('manual');await visible('Waiting for your decision');await checkButtons(false);
  await page.getByRole('button',{name:/FIX-1 Synthetic worker/}).first().click();
  await page.setViewportSize({width:390,height:844});await checkButtons(false);
  await control('checking-finite');await neutral();await shot('initial-phone-checking');
  await control('checking-expired');await visible('Approval status unavailable');await checkButtons(false);
  verified(await state(),false);await shot('initial-phone-expired');
  await control('manual');await visible('Waiting for your decision');await checkButtons(false);await shot('initial-phone-person');
  await control('checking-finite');await neutral();await control('closed');
  await visible('No longer waiting · outcome not reported');
  const final=await state();assert.equal(final.open.length,0);assert.equal(final.needs.length,0);assert.equal(final.ends.length,1);assert.equal(final.actions,0);
  console.log(JSON.stringify({browser:'Chromium 1280×800 and 390×844',checks:'finite checking, expired unknown, manual, neutral close; original and copied request',actions:final.actions,observations:final.observations,connections:final.connections}));
 }else if(mode==='before'){
  await control('checking');await visible('Checking saved rules');await checkButtons(false);await shot('before-desktop-checking');
  await control('manual');
  const s=await control('unavailable');assert.equal(s.open.length,0);assert.equal(s.ends.length,1);
  await visible('No longer waiting');await shot('before-desktop-false-close');
  await control('recover');await visible('No longer waiting');await checkButtons(false);await shot('before-desktop-recovery');
  assert.equal((await state()).actions,0);
  console.log(JSON.stringify({before:'checking still actionable; unavailable published false close; recovery shows card plus false history',actions:0}));
 }else{
  verified(await state(),false);
  await control('unavailable');await visible('Decision not verified');await checkButtons(true);
  await visible('Request not verified');verified(await state(),true);console.log('Desktop copied card and Needs you retained');await shot('after-desktop-copy-stale');
  // The Tasks panel's Needs you row is the built-in route to the original worker.
  await page.getByRole('button',{name:/FIX-1 Synthetic worker, Request not verified/}).click();
  await checkButtons(true,2);console.log('Desktop original and copy disabled');await shot('after-desktop-both-stale');
  await page.setViewportSize({width:390,height:844});await checkButtons(true);await shot('after-phone-origin-stale');
  const connected=(await state()).connections;
  await control('reconnect');await waitConnection(connected);await checkButtons(true);verified(await state(),true);console.log('Phone original stayed disabled over reconnect');
  await control('recover');await checkButtons(false);verified(await state(),false);await shot('after-phone-recovered');
  await control('corrupt');await checkButtons(true);verified(await state(),true);
  await control('restore');await checkButtons(false);verified(await state(),false);
  await control('partial');await checkButtons(true);verified(await state(),true);
  await control('complete');await checkButtons(false);verified(await state(),false);
  // Phone Tasks / Needs route and copied card, both remain observation-only.
  await control('unavailable');await checkButtons(true);
  await page.getByRole('button',{name:'Tasks',exact:true}).filter({visible:true}).click();
  await page.getByRole('button',{name:/Tasks .*panel scope/}).click();
  await visible('Request not verified');await shot('after-phone-needs-stale');
  await page.getByRole('button',{name:'Chat',exact:true}).filter({visible:true}).click();
  await visible('Decision not verified');await checkButtons(true);await shot('after-phone-copy-stale');
  await control('recover');await checkButtons(false);
  await control('checking');await visible('Checking saved rules');await page.waitForFunction(()=>![...document.querySelectorAll('button')].some(b=>b.textContent?.trim()==='Allow once'&&b.getClientRects().length));
  verified(await state(),false,0);await shot('after-phone-checking');
  await control('unknown');await visible('Approval status unavailable');await checkButtons(false);verified(await state(),false);
  await control('manual');await visible('Waiting for your decision');await checkButtons(false);
  await control('closed');await visible('No longer waiting · outcome not reported');
  const end=(await state()).ends[0];assert.equal(end.how,'No longer waiting');assert.equal((await state()).needs.length,0);
  await control('restart');await visible('No longer waiting · outcome not reported');
  await control('late');await visible('Answered in the terminal');
  const final=await state();assert.equal(final.open.length,0);assert.equal(final.ends.length,1);
  assert.equal(final.ends[0].at,end.at);assert.equal(final.ends[0].endedAt,end.endedAt);
  assert(final.chats.every((c:any)=>c.questions.length===0&&c.ends.filter((x:string)=>x.includes('Answered in the terminal')).length===1));
  await shot('after-phone-late-receipt');assert.equal(final.actions,0);
  console.log(JSON.stringify({browser:'Chromium 1280×800 and 390×844',checks:'original/copied Chat and Tasks Needs you; missing/corrupt/partial; equal recovery; reconnect; checking/manual/unknown; verified closure, restart and late receipt',actions:final.actions,observations:final.observations,connections:final.connections}));
 }
}finally{await browser.close();}
