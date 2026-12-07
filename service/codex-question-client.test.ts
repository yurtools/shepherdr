import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../lib/codex-questions.js',import.meta.url),'utf8').replace(/^import .*\n/gm,'').replace('export class','class');
const make=(fetcher:any)=>{const C=new Function('localService','localToken','fetch','AbortSignal',source+';return CodexQuestions;')(async()=>({base:'http://fixture'}),async()=>'fixture-token',fetcher,undefined);return new C();};
const value=(revision:number,rows:any[]=[])=>({ready:true,generation:'one',revision,rows});
test('client scopes inventory and does not reopen a sent question from a late older read',async()=>{
 const urls:string[]=[];let finish!:(value:any)=>void;
 const client=make(async(url:string)=>{urls.push(url);return new Promise(resolve=>{finish=resolve;});});
 const read=client.refresh(undefined,'t1');await Promise.resolve();await Promise.resolve();
 client.accept(value(2,[{id:'one',state:'sent'}]));finish({ok:true,json:async()=>value(1,[{id:'one',state:'open'}])});
 await read;expect(urls[0]).toEndWith('?address=t1');expect(client.snapshot().rows[0].state).toBe('sent');
});
test('a timed-out inventory disables retained cards without dropping their drafts',async()=>{
 const client=make(async()=>new Promise(()=>{}));client.accept(value(2,[{id:'one',state:'open'}]));
 await client.refresh({sleep:async()=>{}},null);
 expect(client.snapshot()).toMatchObject({ready:false,rows:[{id:'one',state:'open'}]});
});
