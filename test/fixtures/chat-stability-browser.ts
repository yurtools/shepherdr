// Runs against the loopback stability fixture in the task's existing browser.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
const [cdp, base, shots, mode='observe'] = process.argv.slice(2);
assert(cdp && /^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser=await chromium.connectOverCDP(cdp);
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===base);
assert(page,'Open the fixture in the task browser first');
const ctl=async(kind:string,addr:string,n=1)=>{const r=await page.request.post(base+'/fixture/control',{data:{kind,addr,n}});assert(r.ok());return r.json()};
const state=async()=> (await page.request.get(base+'/fixture/state')).json();
const shot=async(name:string)=>{if(shots)await page.screenshot({path:join(shots,name+'.png')})};
const wait=async(fn:()=>Promise<boolean>)=>{for(let i=0;i<100;i++){if(await fn())return;await Bun.sleep(100)}assert.fail('update/watch timeout')};
const results:any[]=[];
try{
  await page.setViewportSize({width:1280,height:800});
  if(!page.url().includes('place=fixture')) await page.goto(base+'/?place=fixture');
  for(const [role,addr,key] of [['Assistant','assistant','p:fixture'],['Feature','feature','t:feature'],['Worker','worker','DEMO-1/worker']]){
    if(role==='Feature'){
      await page.getByRole('tab',{name:/Feature fixture/}).click();
      // Other terminal tabs default to terminal unless the chat toggle has been kept.
      if(!await page.locator(`[data-chat="${key}"][data-msg="m1"]`).count()) await page.getByRole('button',{name:'Chat',exact:true}).first().click();
    }else if(role==='Worker'){
      await page.getByRole('button',{name:/DEMO-1 Fixture task 1/}).click();
    }
    const row=page.locator(`[data-chat="${key}"][data-msg="m51"]`).first();
    await row.waitFor();await wait(async()=> (await state()).watched.includes(addr));
    for(const [size,width,height] of [['desktop',1280,800],['phone',390,844]] as const){
      await page.setViewportSize({width,height});await row.waitFor();await page.evaluate(()=>document.fonts.ready.then(()=>null));await page.waitForTimeout(500);
      let baseline=await page.evaluate(({key})=>{
        const selector=`[data-chat="${key}"][data-msg]`;
        const row=document.querySelector(`[data-chat="${key}"][data-msg="m51"]`)!;
        let scroll=row.parentElement!;while(scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))scroll=scroll.parentElement!;
        if(!scroll)throw Error('no scroller');
        scroll.scrollTop=Math.max(0,row.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop-100);
        const sel=getSelection()!;const text=row.querySelector('[data-text]')!;sel.selectAllChildren(text);
        const nodes=[...document.querySelectorAll(selector)];
        const oldText=text.querySelector('.prose-reply')!.firstChild;
        const box=[...document.querySelectorAll('textarea')].find(x=>x.closest('[data-chat]')?.getAttribute('data-chat')===key)??document.querySelector('textarea');
        const metrics={removed:0,added:0,markdownReplacements:0,emptyFrames:0,frames:0};
        const observer=new MutationObserver(ms=>{for(const m of ms){for(const x of m.removedNodes)if(x instanceof Element)metrics.removed+=Number(x.matches(selector))+x.querySelectorAll(selector).length;for(const x of m.addedNodes)if(x instanceof Element)metrics.added+=Number(x.matches(selector))+x.querySelectorAll(selector).length;if(m.target instanceof Element&&m.target.closest('.prose-reply')&&m.addedNodes.length)metrics.markdownReplacements++}});
        observer.observe(scroll,{subtree:true,childList:true});
        let raf=0;function frame(){metrics.frames++;if(!scroll.querySelector(selector))metrics.emptyFrames++;raf=requestAnimationFrame(frame)}raf=requestAnimationFrame(frame);
        (window as any).probe={scroll,sel,nodes,oldText,box,metrics,observer,stop:()=>cancelAnimationFrame(raf),startTop:scroll.scrollTop,selected:sel.toString()};
        return {count:nodes.length,top:scroll.scrollTop,sel:sel.toString(),metrics:(window as any).__chatMetrics??null};
      },{key});
      await page.waitForTimeout(350);
      // The initial measurement must be after font/viewport settling and the
      // scroll event, not during the initial hydration/resize.
      baseline={...baseline,...await page.evaluate(()=>({top:(window as any).probe.scroll.scrollTop,sel:getSelection()!.toString(),metrics:(window as any).__chatMetrics??null}))};
      await shot(`${role}-${size}-before`);
      const counts=await state();
      for(let n=1;n<=3;n++){await ctl('progress',addr,n);await ctl('unrelated',addr,n);await ctl('duplicate',addr,n);await page.waitForTimeout(120)}
      await page.waitForTimeout(400);
      const after=await page.evaluate(({key})=>{const p=(window as any).probe;p.observer.disconnect();p.stop();return {...p.metrics,top:p.scroll.scrollTop,sel:p.sel.toString(),retained:p.nodes.filter((x:Node)=>x.isConnected).length,oldText:p.oldText.isConnected,metrics:(window as any).__chatMetrics??null}}, {key});
      await shot(`${role}-${size}-after`);
      const next=await state();results.push({role,size,baseline,after,preparations:(next.preparations[key]??0)-(counts.preparations[key]??0)});
      if(mode==='assert'){assert.equal(after.retained,baseline.count);assert.equal(after.removed,0);assert.equal(after.markdownReplacements,0);assert.equal(after.sel,baseline.sel);assert.ok(Math.abs(after.top-baseline.top)<2);assert.equal(after.emptyFrames,0);assert.equal(after.added,0);assert.equal(after.oldText,true);if(baseline.metrics&&after.metrics){assert.equal(after.metrics.plans-baseline.metrics.plans,0);assert.equal(after.metrics.bubbles-baseline.metrics.bubbles,0)}}
      // On mobile the current chat stays open. Restore desktop before next role.
      await page.setViewportSize({width:1280,height:800});
    }
  }
}catch(e){console.log(JSON.stringify(results,null,2));throw e}finally{await browser.close()}
console.log(JSON.stringify(results,null,2));
