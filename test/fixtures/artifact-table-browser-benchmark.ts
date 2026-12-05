// SHEP-134: actual Chromium frame intervals and LongTask observations.
// Only the existing task browser on the synthetic loopback fixture.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from "node:fs";
const [cdp, url, mode, output, samplesArg, resume] = process.argv.slice(2), samples = Number(samplesArg || 20);
assert(Number.isInteger(samples) && samples > 0 && samples <= 20);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(url) && ["before", "after"].includes(mode));
const browser = await chromium.connectOverCDP(cdp);
try {
  const page = browser.contexts().flatMap(c=>c.pages()).find(p => new URL(p.url()).origin === url);
  if (!page) throw Error("Open the exact loopback fixture in the task browser first");
  await page.addInitScript(() => {
    const b:any = (window as any).__tableMeasure = { armed:null, dom:null, settled:null, frames:[], longTasks:[], busyOps:0, busyMs:0 };
    const busy = new URLSearchParams(location.search).get("busy")==="1";
    let lastFrame:number|null=null, end=false;
    const observe = new PerformanceObserver(list=>list.getEntries().forEach(e=>b.longTasks.push([e.startTime,e.duration])));
    observe.observe({type:"longtask",buffered:true});
    const frame = (now:number) => {
      if(lastFrame!=null) b.frames.push([lastFrame,now]);
      lastFrame=now;
      if (!end) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const fetch0=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      const r=await fetch0(...args);
      if(String(args[0]).includes("/recipe?")) {
        const json0=r.json.bind(r);
        r.json=async()=>{
          const data=await json0();
          b.armed=performance.now();
          if(busy) {
            // Finite adjacent callback, loaded in both revisions; no CPU throttling or host stress.
            let checksum=0, t=performance.now();
            for(let i=0;i<2000000;i++) checksum=(checksum+(i^(i>>>3)))|0;
            b.busyOps=checksum; b.busyMs=performance.now()-t;
          }
          return data;
        }
      }
      return r;
    };
    const mo=new MutationObserver(()=>{
      const body=document.querySelector('[data-block="results"] tbody');
      if(b.armed!==null && b.dom===null && body?.children.length) {
        b.dom=performance.now();
        b.rows=body.children.length;
        mo.disconnect();
        requestAnimationFrame(()=>requestAnimationFrame(()=>{b.settled=performance.now(); end=true;}));
      }
    });
    mo.observe(document,{subtree:true,childList:true});
  });
  function stats(a:number[]) {
   if(!a.length) return null;
   a.sort((x,y)=>x-y);const half=a.length>>1;
   return {n:a.length,p50:a.length%2?a[half]:(a[half-1]+a[half])/2,p95:a[Math.ceil(a.length*.95)-1],max:a.at(-1)};
  }
  // Resume only after verifying the built viewer, inputs and fixture are
  // unchanged. A completed condition has all its exact validated samples.
  const results:any[]=resume === '--resume' ? JSON.parse(readFileSync(output, 'utf8')) : [];
  for (const r of results) {
    assert(r.raw?.length === samples && (!r.mode || r.mode === mode));
    assert(r.raw.every((s: any) => s.rows === (mode === 'before' ? r.n : Math.min(r.n, 40)) && s.cells === s.rows * 8));
  }
  for(const [width,height] of [[1280,800],[390,844]]) {
   await page.setViewportSize({width,height});
   for(const n of [20,100,250,1000]) {
    for(const busy of [false,true]) {
        if (results.some(r => r.width === width && r.height === height && r.n === n && r.busy === busy)) continue;
      const raw=[];
      for(let i=0;i<samples;i++) {
        await page.goto(url+"/"+mode+"?artifact=fixture-"+n+"&v=1&busy="+(busy?1:0),{waitUntil:"domcontentloaded"});
        await page.waitForFunction(()=> (window as any).__tableMeasure?.settled!=null, undefined, {timeout:5000});
        await page.waitForTimeout(80);
        const s=await page.evaluate(()=>{
          const b=(window as any).__tableMeasure;
          const frames=b.frames.filter(([a,z]:number[])=>z>=b.armed&&a<=b.settled).map(([a,z]:number[])=>z-a);
          const longTasks=b.longTasks.filter(([a,d]:number[])=>a+d>=b.armed&&a<=b.settled).map(([,d]:number[])=>d);
          return {dom:b.dom-b.armed, settled:b.settled-b.armed, rows:b.rows, frames, longTasks, busyMs:b.busyMs, cells:document.querySelectorAll('[data-block="results"] tbody td').length};
        });
        const expected = mode==="before"?n:Math.min(n,40);
        if(s.rows!==expected||s.cells!==expected*8) throw Error("Incorrect table rows or cells");
        raw.push(s);
      }
      const result={width,height,n,busy,rows:[...new Set(raw.map(x=>x.rows))],dom:stats(raw.map(x=>x.dom)),settled:stats(raw.map(x=>x.settled)),frame:stats(raw.flatMap(x=>x.frames)),longTasks:stats(raw.flatMap(x=>x.longTasks)),longTaskCount:raw.flatMap(x=>x.longTasks).length,blockingMs:raw.flatMap(x=>x.longTasks).reduce((a,x)=>a+Math.max(0,x-50),0),busyMs:stats(raw.map(x=>x.busyMs)),raw};
      results.push(result); console.log(JSON.stringify({...result,raw:undefined}));writeFileSync(output,JSON.stringify(results,null,2));
    }
   }
  }
} finally { await browser.close(); }
