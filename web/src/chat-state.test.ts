import { expect, test } from 'bun:test'
import { retainChat, sameJson, chatInventoryComplete } from './chat-state.ts'
import type { Chat, Message } from '@shared/types.ts'
const msg=(id:string,text=id):Message=>({id,who:'agent',text})
const chat=(messages:Message[]):Chat=>({key:'p:fixture',historyKey:'history',messages,working:true,doing:'Working',cli:'codex',jobs:[{id:'job',kind:'shell',title:'Fixture',at:100}]})
const wire=<T>(x:T):T=>JSON.parse(JSON.stringify(x))
test('equivalent full watch/reconnect retains chat, message array and row references',()=>{
  const a=chat([msg('one'),msg('two')]);expect(retainChat(a,wire(a))).toBe(a)
  expect(sameJson({a:1,b:[2]},{b:[2],a:1})).toBe(true)
  const b=retainChat(a,{...wire(a),doing:'Testing'});expect(b).not.toBe(a);expect(b.messages).toBe(a.messages);expect(b.jobs).toBe(a.jobs)
})
test('stream, earlier page and new reply retain only equal rows',()=>{
  const a=chat([msg('one'),msg('two')]);const b=retainChat(a,chat([msg('earlier'),msg('one'),msg('two','more'),msg('three')]))
  expect(b.messages[1]).toBe(a.messages[0]);expect(b.messages[2]).not.toBe(a.messages[1]);expect(b.messages[2].text).toBe('more');expect(b.messages.length).toBe(4)
  const fresh={...wire(a),historyKey:'other'};expect(retainChat(a,fresh)).toBe(fresh)
})
test('changed card hash, action availability, secret or activity fields are never treated as no-op',()=>{
  const a=chat([msg('one'),{id:'q',who:'agent',question:{id:'q',kind:'Question',title:'Fixture',to:'p:fixture',choices:[{label:'Allow'}],requestHash:'old'}},{id:'s',who:'agent',secret:{id:'s',name:'FIXTURE',levels:[]}},{id:'tool',who:'agent',activity:{id:'tool',at:1,steps:1,rows:[{key:'c',kind:'run',text:'Fixture',steps:['c']}]}}]);
  const next=wire(a);next.messages[1].question!.requestHash='different';next.messages[2].secret!.saved='This space';next.messages[3].activity!.rows[0].result=true
  const b=retainChat(a,next);expect(b.messages[0]).toBe(a.messages[0]);for(let i=1;i<4;i++)expect(b.messages[i]).not.toBe(a.messages[i]);expect(b.messages).toEqual(next.messages)
})

test('an incomplete connected task or space observation cannot authorize missing-chat pruning',()=>{
  const ready={machine:null,hasGood:true}
  const incomplete={machine:null,hasGood:false,pending:true}
  const stale={machine:'peer',hasGood:true,error:'Read failed'}
  expect(chatInventoryComplete({taskReads:[],spaceReads:[]} as any)).toBe(false)
  expect(chatInventoryComplete({taskReads:[incomplete],spaceReads:[ready]} as any)).toBe(false)
  expect(chatInventoryComplete({taskReads:[ready],spaceReads:[stale]} as any)).toBe(false)
  expect(chatInventoryComplete({taskReads:[ready],spaceReads:[ready]} as any)).toBe(true)
  expect(chatInventoryComplete({} as any)).toBe(true)
})
