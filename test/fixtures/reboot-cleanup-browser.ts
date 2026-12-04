// Built web UI on the existing task browser, only loopback synthetic owners.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
const [cdp,before,after,shots,phase]=process.argv.slice(2)
assert(['baseline','candidate'].includes(phase),'Open the corresponding origin in the task browser and select baseline or candidate')
assert(cdp&&[before,after].every(url=>/^http:\/\/127\.0\.0\.1:\d+$/.test(url)))
const browser=await chromium.connectOverCDP(cdp)
const page=browser.contexts().flatMap(c=>c.pages()).find(p=>new URL(p.url()).origin===(phase==='baseline'?before:after))
assert(page,'Open the loopback reboot fixture in the task browser first')
const nav=page.getByRole('navigation',{name:'Spaces'})
const button=(name:string)=>page.getByRole('button',{name,exact:true})
const header=(name:string)=>page.locator(`button[aria-label^="Release reboot hold for ${name} ·"]`)
const check=async(name:string,enabled:boolean,description:string)=>{
  await page.waitForFunction(({name,enabled,description})=>{
    const el=[...document.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.getAttribute('aria-label')?.startsWith('Release reboot hold for '+name+' ·'))
    return !!el&&el.disabled!==enabled&&el.getAttribute('aria-label')?.includes(description)
  },{name,enabled,description})
}
const fixture=async(base:string,kind?:string)=>{
  const response=kind?await page.request.post(base+'/fixture/control',{data:{kind}}):await page.request.get(base+'/fixture/state')
  assert(response.ok());return response.json()
}
const showNav=async()=>{
  if(!await nav.isVisible()){await button('Spaces').click()}
  await nav.waitFor({state:'visible'})
}
const shot=async(name:string,desktop=false)=>{
  await page.waitForTimeout(450) // allow existing drawer/dialog motion to settle before recording pixels
  if(shots){if(desktop)await nav.screenshot({path:join(shots,name+'.png')});else await page.screenshot({path:join(shots,name+'.png')})}
}
const reset=async(base:string,kind:string,width:number,height:number)=>{
  await fixture(base,kind);await page.setViewportSize({width,height});
  await page.waitForTimeout(150)
  if(new URL(page.url()).origin===base)await page.reload({waitUntil:'domcontentloaded'})
  else await page.goto(base+'/?place=all',{waitUntil:'domcontentloaded'})
  await showNav()
  await page.getByRole('button',{name:/Managed agent controls for Spaces/}).waitFor()
}
const confirmation=page.getByRole('alertdialog',{name:'Release reboot hold'})
try{
  if(phase==='baseline'){
  await reset(before,'released',1280,800)
  assert.equal(await header('Spaces').count(),0)
  await shot('before-desktop',true)
  await reset(before,'released',390,844)
  await shot('before-phone')
  console.log('Baseline: same released/disarmed fixture, no shortcut at either viewport.')
  }
  if(phase==='candidate'){
  await reset(after,'released',1280,800)
  await check('Spaces',true,'some owners unknown')
  await check('This computer',true,'cleanup available')
  await check('Workshop',false,'No reboot hold or disarms')
  await check('Offline desk',false,'status unknown')
  await shot('after-desktop',true)
  await header('This computer').click()
  await confirmation.getByText(/Released preparation fixture-same-core/).waitFor()
  assert(await confirmation.getByText(/Restore scheduler, native, first-send/).isVisible())
  await confirmation.getByRole('button',{name:'Cancel',exact:true}).click()
  assert.equal((await fixture(after)).calls.filter((c:any)=>c.op==='cleanup').length,0)
  await header('This computer').click()
  await confirmation.getByText(/Released preparation fixture-same-core/).waitFor()
  const confirm=confirmation.getByRole('button',{name:'Release reboot hold',exact:true})
  const box=await confirm.boundingBox();assert(box)
  await confirm.click()
  // An immediate extra press cannot dispatch another owner mutation.
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
  await confirmation.getByText('Cleanup receipt received. Fresh status below.').waitFor()
  assert.equal((await fixture(after)).calls.filter((c:any)=>c.op==='cleanup').length,1)
  await confirmation.getByRole('button',{name:'Close',exact:true}).click()
  await confirmation.waitFor({state:'hidden'})
  await check('This computer',false,'No reboot hold or disarms')
  await check('Spaces',false,'status unknown')
  await shot('clean-desktop',true)
  await reset(after,'released',390,844)
  await check('Spaces',true,'some owners unknown')
  await shot('after-phone')
  await header('Spaces').click()
  await confirmation.getByText(/Released preparation fixture-same-core/).waitFor()
  await confirmation.getByText(/Unknown — not included/).first().waitFor()
  await shot('confirm-phone')
  await confirmation.getByRole('button',{name:'Release reboot hold',exact:true}).click()
  await confirmation.getByText('Cleanup receipt received. Fresh status below.').waitFor()
  await confirmation.getByRole('button',{name:'Close',exact:true}).click()
  await confirmation.waitFor({state:'hidden'})
  await check('Spaces',false,'status unknown')
  assert.equal((await fixture(after)).calls.filter((c:any)=>c.op==='cleanup').length,1)
  await shot('clean-phone')
  await reset(after,'blocked',390,844)
  await check('This computer',true,'cleanup available')
  await header('This computer').click()
  await confirmation.getByText(/Outstanding reboot-stop claim/).waitFor()
  assert(await confirmation.getByRole('button',{name:'Release reboot hold',exact:true}).isDisabled())
  await shot('blocked-phone')
  await confirmation.getByRole('button',{name:'Cancel',exact:true}).click()
  assert.equal((await fixture(after)).calls.filter((c:any)=>c.op==='cleanup').length,0)
  // Disconnect and regain a fresh authoritative snapshot (not a cached hold).
  const n=(await fixture(after)).connections
  await fixture(after,'disconnect')
  const until=Date.now()+20000
  while((await fixture(after)).connections<=n&&Date.now()<until)await Bun.sleep(100)
  assert((await fixture(after)).connections>n)
  await check('This computer',true,'cleanup available')
  assert.equal((await fixture(after)).calls.filter((c:any)=>c.op==='cleanup').length,0)
  console.log('Chromium 1280×800 and 390×844: baseline absent; scoped clean/held/disarmed/mixed captions; Cancel = 0 mutations; confirm + extra click = 1; fresh disabled; unresolved claim refused; reconnect observed without mutation.')
  }
} finally {await browser.close()}
