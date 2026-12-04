// Browser checks use only fixture controls. No message, permission or secret is sent.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { join } from 'node:path';
const [cdp,base,shots,mode='assert']=process.argv.slice(2);
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
const browser=await chromium.connectOverCDP(cdp);
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===base);assert(page);
const ctl=async(kind:string,addr:string,n=1)=>{const r=await page.request.post(base+'/fixture/control',{data:{kind,addr,n}});assert(r.ok());return r.json()};
const state=async()=> (await page.request.get(base+'/fixture/state')).json();
const shot=async(name:string)=>{if(shots)await page.screenshot({path:join(shots,name+'.png')})};
const checks:any[]=[];
const check=(name:string,actual:boolean)=>{checks.push({name,pass:actual});if(mode==='assert')assert(actual,name)};
const sees=async(sel:string,text:string)=>{try{await page.locator(sel).filter({hasText:text}).first().waitFor({timeout:2500});return true}catch{return false}};
try{
  await page.setViewportSize({width:1280,height:800});if(!page.url().includes('place=fixture')) await page.goto(base+'/?place=fixture');
  for(const [role,addr,key] of [['Assistant','assistant','p:fixture'],['Feature','feature','t:feature'],['Worker','worker','DEMO-1/worker']]){
    if(role==='Feature'){await page.getByRole('tab',{name:/Feature fixture/}).click();if(!await page.locator(`[data-chat="${key}"][data-msg="m1"]`).count())await page.getByRole('button',{name:'Chat',exact:true}).first().click()}
    if(role==='Worker')await page.getByRole('button',{name:/DEMO-1 Fixture task 1/}).click();
    const msg=`[data-chat="${key}"][data-msg]`,tail=`[data-chat="${key}"][data-msg="tail"]`,tool=`[data-chat="${key}"][data-msg="tool"]`;
    await page.locator(tail).first().waitFor();
    if(role==='Assistant'){
      await ctl('summary',addr,42);check('Assistant Ready summary without new log',await sees(msg,'Updated synthetic result 42'));
      await ctl('deferred',addr);await page.waitForTimeout(300);check('Assistant Review removed on Deferred',await page.locator(`${msg} [data-news="DEMO-2"] button`).count()===0);
    }
    await page.locator(`${tool} button[aria-expanded]`).click();check(`${role} opened tool`,await sees(tool,'Run fixture check'));
    await ctl('tool',addr,2);check(`${role} open tool shows new command`,await sees(tool,'Run fixture check 2'));
    await ctl('result',addr,82);check(`${role} open tool shows completed result`,await sees(tool,'Synthetic output 82'));
    check(`${role} tool stays expanded`,await page.locator(`${tool} button[aria-expanded]`).getAttribute('aria-expanded')==='true');await shot(`${role}-desktop-activity`);
    await page.setViewportSize({width:390,height:844});await page.locator(tail).waitFor();await page.waitForTimeout(400);
    // The actual composer is focused with a local unsent draft. No action API is called.
    const box=page.locator(`textarea[data-chat="${key}"]`).filter({visible:true}).first();await box.fill(`${role} local draft`);await box.focus();await box.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(2,7));
    const scrollState=async()=>page.evaluate(({tail,msg})=>{
      const row=document.querySelector(tail)!;let el=row.parentElement!;while(el&&!/(auto|scroll)/.test(getComputedStyle(el).overflowY))el=el.parentElement!;
      const a=document.activeElement as HTMLTextAreaElement;
      return {top:el.scrollTop,gap:el.scrollHeight-el.clientHeight-el.scrollTop,rows:el.querySelectorAll(msg).length,focused:a?.tagName==='TEXTAREA'&&a.dataset.chat===row.getAttribute('data-chat'),draft:a?.value,start:a?.selectionStart,end:a?.selectionEnd};
    },{tail,msg});
    await page.evaluate(tail=>{let el=document.querySelector(tail)!.parentElement!;while(el&&!/(auto|scroll)/.test(getComputedStyle(el).overflowY))el=el.parentElement!;el.scrollTop=el.scrollHeight},tail);await page.waitForTimeout(400);
    await ctl('doing',addr,42);check(`${role} working line updates`,await sees('[data-working]','Checking fixture 42'));
    await ctl('stream',addr,42);check(`${role} stream edit`,await sees(tail,'Synthetic reply streaming 42.'));
    await ctl('reply',addr,42);check(`${role} pinned reply`,await sees(msg,'New synthetic reply 42.'));await page.waitForTimeout(400);
    const pinned=await scrollState();check(`${role} pinned bottom + focused draft`,pinned.gap<3&&pinned.focused&&pinned.draft===`${role} local draft`&&pinned.start===2&&pinned.end===7);await shot(`${role}-phone-pinned`);
    await page.evaluate(tail=>{let el=document.querySelector(tail)!.parentElement!;while(el&&!/(auto|scroll)/.test(getComputedStyle(el).overflowY))el=el.parentElement!;el.scrollTop-=1000},tail);await page.waitForTimeout(300);const away=await scrollState();
    await ctl('reply',addr,43);check(`${role} away reply`,await sees(msg,'New synthetic reply 43.'));await page.waitForTimeout(250);
    const got=await scrollState();check(`${role} away viewport/focus`,Math.abs(away.top-got.top)<2&&got.focused&&got.draft===pinned.draft&&got.start===2&&got.end===7);
    check(`${role} Latest indicates unseen reply`,await page.getByRole('button',{name:/new reply.*Latest/i}).count()>0);await shot(`${role}-phone-away`);
    const before=(await state()).connections;await ctl('reconnect',addr);for(let i=0;i<100&&(await state()).connections<=before;i++)await Bun.sleep(100);await page.waitForTimeout(300);
    check(`${role} reconnect retained chat`,(await state()).connections>before&&await sees(msg,'New synthetic reply 43.')&&(await scrollState()).top===got.top);
    if(role==='Worker'){
      await ctl('permission',addr,1);check('Worker permission card appears',await sees(`[data-chat="${key}"][data-whole]`,'Read synthetic-1.txt'));
      await ctl('permission',addr,2);check('Worker changed request appears',await sees(`[data-chat="${key}"][data-whole]`,'Read synthetic-2.txt'));
      await ctl('close-card',addr);await ctl('secret',addr);check('Worker secret card appears',await sees(`[data-chat="${key}"][data-whole]`,'FIXTURE_NAME'));
      await ctl('duplicate',addr);check('Worker secret retained on duplicate',await sees(`[data-chat="${key}"][data-whole]`,'FIXTURE_NAME'));await ctl('close-secret',addr);
    }
    await page.setViewportSize({width:1280,height:800});await box.fill('');
  }
}finally{console.log(JSON.stringify(checks,null,2));await browser.close()}
