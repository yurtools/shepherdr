import {expect,test} from 'bun:test'
import {act} from './actions.ts'
test('human hook card requires exact current conversation and explicit revision without sharing permission broker',async()=>{
 const requests:any[]=[]
 const ask={id:'human-1',terminal:'t1',words:{kind:'questions'}}
 const hub:any={terminals:new Map()}
 let allowed=true
 const compat:any={addrOf:(key:string)=>key==='p:space'?'t1':'t2',
   canAnswerQuestion:(key:string,address:string)=>allowed&&key==='p:space'&&address==='t1',
   asks:{open:new Map([[ask.id,ask]]),answer:async(id:string,body:any)=>requests.push([id,body])}}
 const b={type:'answer',chat:'p:space',question:'human-1',revision:'exact-rev',choice:0}
 await expect(act(hub,{...b,chat:'p:other'},compat)).rejects.toThrow('current conversation')
 allowed=false;await expect(act(hub,b,compat)).rejects.toThrow('current conversation')
 allowed=true;await expect(act(hub,{...b,revision:undefined},compat)).rejects.toThrow('Refresh the question')
 await expect(act(hub,{...b,choices:[0,'invalid']},compat)).rejects.toThrow('Invalid question answer')
 expect(requests).toEqual([])
 expect(await act(hub,b,compat)).toEqual({ok:true})
 expect(requests[0][0]).toBe('human-1')
 expect(requests[0][1]).toMatchObject({revision:'exact-rev',choice:0})
})
test('background question route sends only the current question identity and explicit response',async()=>{
 const rows=[{id:'ca:fixture',address:'t1',owner:'assistant',question:{choices:[{label:'Blue'}]}}],received:any[]=[]
 const hub:any={terminals:new Map()}
 const compat:any={addrOf:(key:string)=>key==='p:space'?'assistant':'other',
   codexQuestions:{snapshot:()=>({rows}),answerChoice:async(...args:any[])=>received.push(args),dismiss:async(...args:any[])=>received.push(args)}}
 const b={type:'answer',chat:'p:space',question:'ca:fixture',revision:'rev',choice:0}
 await expect(act(hub,{...b,chat:'p:other'},compat)).rejects.toThrow('current conversation')
 expect(received).toEqual([])
 await act(hub,b,compat)
 expect(received[0]).toEqual(['ca:fixture',b,'rev'])
})
