// Only the existing loopback fixture and task browser are used. No real action.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
const [cdp,base,shots,mode]=process.argv.slice(2);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser=await chromium.connectOverCDP(cdp);
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===base)!;
assert(page);
const state=async()=> (await page.request.get(base+'/fixture/state')).json();
const control=async(data:object)=> assert((await page.request.post(base+'/fixture/control',{data})).ok());
const button=(name:string)=>page.getByRole('button',{name,exact:true});
const feedback=()=>page.locator('[data-permission-feedback=advice]');
const until=async(fn:()=>Promise<boolean>)=>{const end=Date.now()+20000;while(Date.now()<end){if(await fn())return;await Bun.sleep(50);}assert.fail('Timed out waiting for fixture');};
const visible=async(text:string)=>page.getByText(text,{exact:false}).first().waitFor({state:'visible'});
try {
 await page.setViewportSize({width:1280,height:800});await page.goto(base);await button('Request origin').click();
 await control({replace:true,advice:'pending',cancelDelay:15000,cancelFailed:false});
 const original=await state();await visible(`Read synthetic-${original.generation}.txt`);
 await button('Cancel advice').click();await until(async()=> (await state()).activity.length===original.activity.length+1);
 await button('Copied view').click();await visible(`Read synthetic-${original.generation}.txt`);
 await page.setViewportSize({width:390,height:844});await feedback().scrollIntoViewIfNeeded();
 const label=await feedback().textContent();
 const cancelDisabled=await button('Cancel advice').getAttribute('aria-disabled').catch(()=>null);
 await page.screenshot({path:join(shots,`${mode}-copy-cancel.png`)});
 console.log(JSON.stringify({mode,copyFeedback:label,cancelDisabled,transportCalls:(await state()).activity.length-original.activity.length}));
 if(mode==='before'){
   assert(label?.includes('Cancelling advice'),'Copied view lost cancellation feedback');
 }else{
   assert(label?.includes('Cancelling advice'));assert.equal(cancelDisabled,'true');
   // Force a second physical click; an aria-disabled link is inert.
   const box=await button('Cancel advice').boundingBox();assert(box);await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
   const connected=(await state()).connections;await control({disconnect:true});
   await until(async()=> (await state()).connections>connected);
   await visible('Cancelling advice');
   assert.equal((await state()).activity.length-original.activity.length,1);
   await until(async()=> (await state()).adviceState==='cancelled');await visible('Advice cancelled');
   assert.notEqual(await button('Allow once').getAttribute('aria-disabled'),'true');
   await page.getByText('Advice cancelled',{exact:false}).first().scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,'after-confirmed.png')});
   await page.setViewportSize({width:1280,height:800});await control({replace:true,advice:'pending',cancelDelay:2000,cancelFailed:true,unreachable:true});
   const failed=await state();await visible(`Read synthetic-${failed.generation}.txt`);await button('Cancel advice').click();
   await visible('checking');await until(async()=> (await state()).activity.length===failed.activity.length+1);
   await visible('Cancellation not confirmed; advice may still arrive');await feedback().scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,'after-uncertain.png')});
   assert.notEqual(await button('Allow once').getAttribute('aria-disabled'),'true');
   await control({newAttempt:true,advice:'pending',unreachable:false,cancelFailed:false});
   await until(async()=> (await button('Cancel advice').getAttribute('aria-disabled'))==='false');
   assert(!(await feedback().textContent())?.includes('Cancellation'));
   await control({replace:true,advice:'pending',unreachable:false,cancelFailed:false});
   const next=await state();await visible(`Read synthetic-${next.generation}.txt`);assert.equal(await button('Cancel advice').getAttribute('aria-disabled'),'false');
   assert(!(await feedback().textContent())?.includes('Cancellation'));
   console.log(JSON.stringify({confirmed:true,unavailableNeutral:true,newAttemptClean:true,replacementClean:true,answers:0,transportCalls:(await state()).activity.length-original.activity.length}));
   // Click the real Delegate decision control. Synthetic status publication models
   // the guarded backend receipt/input-read/fallback tests, not provider work.
   await control({replace:true,delay:5000,review:'person',advice:'processing',adviceProgress:{stage:'queued'}});
   const reviewStart=await state();await visible(`Read synthetic-${reviewStart.generation}.txt`);await visible('Advice request admitted');
   const start=performance.now();await button('Delegate decision').click();await visible('Requesting Assistant review');
   const clickToDomMs=performance.now()-start;
   await until(async()=> (await state()).activity.length===reviewStart.activity.length+1);
   await control({review:'assistant',reviewProgress:{reviewer:'feature',delivery:'sent',owner_availability:'busy',reason:'review-pending'},advice:'pending',adviceProgress:{stage:'waiting'}});
   await visible('Waiting for Feature Assistant review');await button('Decide myself').click();
   await visible('acknowledgment not confirmed');await visible('busy or blocked');await visible('Worker start confirmed');
   await until(async()=> (await button('Allow once').getAttribute('aria-disabled'))!=='true');
   await page.getByText('busy or blocked',{exact:false}).first().scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,'after-review-desktop.png')});
   await page.setViewportSize({width:390,height:844});await visible('busy or blocked');await page.getByText('busy or blocked',{exact:false}).first().scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,'after-review-phone.png')});
   await until(async()=> (await button('Allow once').getAttribute('aria-disabled'))!=='true');
   assert.equal(await button('Delegate decision').getAttribute('aria-disabled'),'true');
   await control({reviewProgress:{reviewer:'feature',delivery:'sent',owner_availability:'busy',input_read:true,reason:'review-pending'}});
   await visible('requested the review details');
   await control({review:'person',reviewProgress:{reason:'review-unavailable',delivery:'sent',input_read:true},advice:'failed',adviceProgress:{reason:'worker-blocked'}});
   await visible('requested the review details, but is now unavailable');await visible('Advice worker became blocked');
   await until(async()=> (await button('Delegate decision').getAttribute('aria-disabled'))==='false');
   await page.getByText('requested the review details, but is now unavailable',{exact:false}).first().scrollIntoViewIfNeeded();await page.screenshot({path:join(shots,'after-review-fallback.png')});
   assert.equal((await state()).activity.length-reviewStart.activity.length,1);
   assert((await state()).activity.every((a:any)=>a.type==='permission-info'));
   console.log(JSON.stringify({reviewClickToDomMs:Math.round(clickToDomMs*10)/10,reviewTransportCalls:1,busySent:true,inputAcknowledgment:true,humanFallback:true,answers:0}));
 }
} finally {await browser.close();}
