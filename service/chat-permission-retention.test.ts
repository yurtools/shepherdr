import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
const method=(name:string)=>{const i=src.indexOf(`  ${name}(`);return src.slice(i,src.indexOf('\n  }',i)+4)};
const C=new Function('howAnswered',`return class {${method('reply')} ${method('replyWorker')}}`)(()=> 'Denied in the chat');

test('an own and copied native permission card remain visible until an authoritative update',()=>{
 for(const worker of [false,true]){
  const ask={id:'fixture.1.1',req:{tool_name:'Read',tool_input:{file_path:'synthetic.txt'}},words:{kind:'permission'}};
  const v:any=new C();let scheduled=0;
  Object.assign(v,{asks:[ask],wasks:[ask],shownAsks:new Map([[ask.id,ask]]),answeredAsks:new Set(),
    // A hanging, inert transport. Old and new method names are stubs so the
    // same test can reproduce the removal on the accepted base.
    askDecisionCurrent:()=>true,replyPermission:()=>{},submitPermission:()=>{scheduled++;return true;}});
  const cx={notify(){},spawn(){scheduled++;}};
  if(worker)v.replyWorker(ask,'deny',cx);else v.reply(ask,'deny',cx);
  expect(v.asks).toEqual([ask]);expect(v.wasks).toEqual([ask]);
  expect(v.answeredAsks.has(ask.id)).toBe(false);expect((ask as any).answered).not.toBe(true);
  expect(scheduled).toBe(1);
 }
});
