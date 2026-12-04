// Same built frontend, same fictional payload/updates, separate browser timing.
// Use the task browser's existing CDP connection, never launch a new browser.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { join } from "node:path";
const [cdp,base,shots]=process.argv.slice(2);
assert(cdp && /^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser=await chromium.connectOverCDP(cdp);
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===base);
assert(page,"Open the fixture in the task browser first");
const results:any[]=[];
try{
  for(const [size,width,height] of [["desktop",1280,800],["phone",390,844]] as const){
    await page.setViewportSize({width,height});await page.goto(base+"/?place=fixture");
    const selector='[data-chat="p:fixture"][data-msg="m51"]';
    await page.locator(selector).waitFor({state:"attached"});
    await page.evaluate(()=>document.fonts.ready.then(()=>null));
    await page.waitForTimeout(350);
    const box=page.locator("textarea").first();
    if(await box.isVisible())await box.fill("Fictional draft — do not send");
    const result=await page.evaluate(async ({selector})=>{
      const row=document.querySelector(selector)!;
      let scroll=row.parentElement!;
      while(scroll&&!/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))scroll=scroll.parentElement!;
      if(!scroll)throw Error("No fixture scroller");
      scroll.scrollTop=Math.max(0,row.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop-80);
      const selection=getSelection()!;
      const body=row.querySelector("[data-text]")!;selection.selectAllChildren(body);
      const draft=document.querySelector("textarea");
      const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
      await sleep(250);
      const top=scroll.scrollTop, selected=selection.toString(), value=draft?.value;
      const stats=(v:number[])=>{
        const a=[...v].sort((x,y)=>x-y),r=(x:number)=>Math.round(x*100)/100;
        return {n:a.length,p50:r(a[Math.floor((a.length-1)/2)]??0),p95:r(a[Math.ceil(a.length*.95)-1]??0),max:r(a.at(-1)??0)};
      };
      async function observe(work:()=>Promise<number[]>) {
        const frames:number[]=[],gaps:number[]=[],long:number[]=[];
        let prior=performance.now(),tick=prior;
        let raf=requestAnimationFrame(function frame(now){frames.push(now-prior);prior=now;raf=requestAnimationFrame(frame);});
        const timer=setInterval(()=>{const now=performance.now();gaps.push(Math.max(0,now-tick-16));tick=now;},16);
        const supported=PerformanceObserver.supportedEntryTypes.includes("longtask");
        const observer=supported?new PerformanceObserver(list=>long.push(...list.getEntries().map(e=>e.duration))):null;
        observer?.observe({entryTypes:["longtask"]});
        try {
          const jobs=await work();
          await sleep(100);
          if(observer)long.push(...observer.takeRecords().map(e=>e.duration));
          return {frame:stats(frames),timerOvershoot:stats(gaps),dom:stats(jobs),longTasks:supported?long.length:null,longTaskMs:long.reduce((a,b)=>a+b,0),blockingMs:long.reduce((a,b)=>a+Math.max(0,b-50),0)};
        } finally {cancelAnimationFrame(raf);clearInterval(timer);observer?.disconnect();}
      }
      const idle=await observe(async()=>{await sleep(1250);return[]});
      const busy=await observe(async()=>{
        const dom:number[]=[];
        const control=async(kind:string,n:number)=>{
          const r=await fetch("/fixture/control",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({kind,addr:"assistant",n})});
          if(!r.ok)throw Error("Fixture update failed");
          await r.json();
        };
        for(let n=1;n<=25;n++){
          const t=performance.now(),marker="Synthetic reply streaming "+n+".";
          await control("stream",n);
          // Check the actual DOM, not merely the fixture's publication counter.
          while(document.querySelector('[data-chat="p:fixture"][data-msg="tail"]')?.textContent?.includes(marker)!==true){
            if(performance.now()-t>8000)throw Error("Missing synthetic DOM tail "+n);
            await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
          }
          dom.push(performance.now()-t);
          if(n%2===0)await control("progress",n);
          await sleep(30);
        }
        return dom;
      });
      return {idle,busy,rowRetained:document.querySelector(selector)===row,
        scrollDelta:Math.abs(scroll.scrollTop-top),selectionRetained:selection.toString()===selected,
        draftRetained:draft?.value===value,draftConnected:draft?.isConnected??false,
        messageCount:document.querySelectorAll('[data-chat="p:fixture"][data-msg]').length};
    },{selector});
    results.push({size,...result});
    assert.equal(result.rowRetained,true);assert.equal(result.selectionRetained,true);
    assert.ok(result.scrollDelta<2,"Scroll shifted");assert.equal(result.draftRetained,true);
    if(shots)await page.screenshot({path:join(shots,size+".png")});
  }
}finally{console.log(JSON.stringify(results,null,2));await browser.close();}
