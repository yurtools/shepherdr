import {expect,test} from 'bun:test';
import {DiffPreparation, untab} from './changes-diff.js';

// Original accepted algorithm, retained only as an equivalence oracle.
const legacyUntab = (text:string) => text.replace(/[^\t]*\t/g,s=>s.slice(0,-1).padEnd((s.length-1)-(s.length-1)%4+4));
function legacy(lines:string[]) {
 let old=0,next=0;
 const rows=lines.map(line=>{
  const match=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
  if(match){old=+match[1];next=+match[2];return {kind:'@',text:line}}
  const kind=line[0];
  if(kind==='-')return {kind,number:old++,text:legacyUntab(line.slice(1))||' '};
  if(kind==='+')return {kind,number:next++,text:legacyUntab(line.slice(1))||' '};
  if(kind===' '){old++;return {kind,number:next++,text:legacyUntab(line.slice(1))||' '}}
  return {kind:'',text:line};
 });
 return {rows,width:rows.reduce((width,r)=>Math.max(width,(r.text.length+1)*7+50),300)};
}
function prepare(lines:any[],previous?:any,clock?:()=>number){
 const p=new DiffPreparation(lines,previous);let steps=1;
 while(!p.step(clock)){expect(++steps).toBeLessThan(10000)}
 return {prepared:p.result!,steps};
}
test('tab expansion exactly preserves four-column UTF-16 stops, including no-tab, trailing runs and Unicode',()=>{
 const cases=['','\t','\t\t','abc\t','abcd\t','a\tb\t','x\tend','😀\t','e\u0301\t','\n\r\t','\u0000\t','\ud800\t','\t'.repeat(3999),'x'.repeat(4000)];
 let seed=19;
 const alphabet=['a','b','\t','\t','😀','é','\u0301','\n',' ','\r'];
 for(let n=0;n<128;n++){
  let text='';
  for(let k=0;k<n;k++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;text+=alphabet[seed%alphabet.length]}
  cases.push(text);
 }
 for(const text of cases)expect(untab(text)).toBe(legacyUntab(text));
});
test('line descriptors, width, hunk counts and numbering equal the original across slice boundaries',()=>{
 const lines=['','@@ -0,0 +1,3 @@','+','+a\t','+😀\t','@@ -11,9 +19,8 @@','-','-\t\t',' ',' x\t','+d',
  '\\ No newline at end of file','@@ malformed','@@ -42 +90 @@','-a',' b','+é\t','Binary file'];
 for(let i=0;i<150;i++)lines.push(i%3===0?'@@ -50,3 +70,2 @@':i%3===1?'+'+'\t'.repeat(1000):' ');
 const {prepared,steps}=prepare(lines,undefined,(()=>{let t=0;return ()=>t+=.51})());
 expect(steps).toBeGreaterThan(30);
 expect(prepared).toEqual({lines,...legacy(lines)});
 expect(Object.isFrozen(prepared)).toBe(true);expect(Object.isFrozen(prepared.lines)).toBe(true);
 expect(Object.isFrozen(prepared.rows)).toBe(true);expect(prepared.rows.every(Object.isFrozen)).toBe(true);
});
test('valid empty, exact full equality and receipt-independent presentation reuse; no partial on invalid tail',()=>{
 const empty=prepare([]).prepared;expect(empty).toEqual({lines:[],rows:[],width:300});expect(prepare([],empty).prepared).toBe(empty);
 const lines=Array.from({length:1501},(_,i)=>'+'+String(i).padEnd(3999,'x'));
 const {prepared,steps}=prepare(lines);expect(steps).toBeGreaterThan(100);
 expect(prepared.rows).toHaveLength(1501);expect(prepared.rows[1500].text).toBe(lines[1500].slice(1));expect(prepared.width).toBe(28050);
 const equal=prepare([...lines],prepared);expect(equal.prepared).toBe(prepared);expect(equal.steps).toBeGreaterThan(100);
 const changed=[...lines];changed[1500]='+'+'y'.repeat(3999);expect(prepare(changed,prepared).prepared).not.toBe(prepared);
 for(const bad of [[...lines,'+over'],['+'+'x'.repeat(4000)],[...lines.slice(0,-1),null]]){
  expect(()=>prepare(bad,prepared)).toThrow();
 }
 expect(prepared.rows[1500].text).toBe(lines[1500].slice(1));
});
test('row, byte and elapsed time guards bound each step even with a frozen clock',()=>{
 const many=new DiffPreparation(Array(1501).fill('+'));
 expect(many.step(()=>0)).toBe(false);expect(many.index).toBe(64);expect(many.result).toBeNull();
 const wide=new DiffPreparation(Array(1501).fill('+'+'x'.repeat(3999)));
 expect(wide.step(()=>0)).toBe(false);expect(wide.index).toBe(8);
 const timed=new DiffPreparation(Array(1501).fill('+'));
 let now=0;expect(timed.step(()=>now+=1)).toBe(false);expect(timed.index).toBe(2);
});
