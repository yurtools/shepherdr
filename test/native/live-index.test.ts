import {expect,mock,test} from 'bun:test';
import {fakeHerdr} from '../../service/fake-herdr';
let rows:any[]=[],reads=0;
mock.module('herdr',()=>fakeHerdr({panes:()=>{reads++;return [...rows];}}));
const {inRender,panesByTab,panes}=await import('../../lib/live.js');
test('one render shares one ordered index and native inventory, including duplicate rows',()=>{
 const first={pane:'same',tab:'a'},second={pane:'same',tab:'a'},third={pane:'other',tab:'b'};rows=[first,second,third];reads=0;
 inRender(()=>{const index=panesByTab();expect(index.get('a')).toEqual([first,second]);expect(index.get('b')).toEqual([third]);expect(panesByTab()).toBe(index);expect(panes()).toEqual(rows);inRender(()=>expect(panesByTab()).toBe(index));});
 expect(reads).toBe(1);
});
test('events and the next render rebuild from current inventory rather than reusing action state',()=>{
 rows=[{pane:'old',tab:'a'}];const first=inRender(()=>panesByTab());rows=[{pane:'new',tab:'b'}];
 const next=panesByTab();expect(next).not.toBe(first);expect(next.has('a')).toBe(false);expect(next.get('b')[0].pane).toBe('new');
 rows=[{pane:'newer',tab:'c'}];expect(inRender(()=>panesByTab()).get('c')[0].pane).toBe('newer');
});
