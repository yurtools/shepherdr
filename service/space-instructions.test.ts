import {expect,test,mock} from 'bun:test';
import {fakeHerdr} from './fake-herdr';
import {built,byId,dispatch,fakeGpuiBase,fakeGpuiKit} from './fake-gpui';
import {appendInstructions,spaceInstructions} from '../core/instructions.js';
mock.module('herdr',()=>fakeHerdr({theme:()=>({})}));mock.module('gpui-kit',()=>fakeGpuiKit());mock.module('gpui-base',()=>fakeGpuiBase());
const {flushSpaceInstructions,resetSpaceInstructions,spaceInstructionButton,spaceInstructionEditor}=await import('../mods/shepherdr-settings/space-instructions.js');
test('space instructions append to the latest global prompt and never replace or mutate its configuration',()=>{
 const cfg={everywhere:{coordinator:{agent:'codex',profile:'second'}},spaces:{a:{instructions:{coordinator:'Only A',feature:'Feature A'}},b:{instructions:{coordinator:'Only B'}}}};
 const before=JSON.stringify(cfg);expect(appendInstructions('GLOBAL ONE',spaceInstructions(cfg,'a','coordinator'))).toBe('GLOBAL ONE\n\n## Space-specific instructions\n\nOnly A\n');
 expect(appendInstructions('GLOBAL TWO',spaceInstructions(cfg,'a','coordinator'))).toContain('GLOBAL TWO\n\n');expect(spaceInstructions(cfg,'b','coordinator')).toBe('Only B');expect(spaceInstructions(cfg,'a','worker')).toBe('');expect(JSON.stringify(cfg)).toBe(before);
 expect(appendInstructions('global\n','')).toBe('global\n');
});
function view(){let value='New space instructions';const p={saved:'',box:{value:()=>value}};
 const v:any={scope:'a',promptScope:'a',cfg:{everywhere:{coordinator:{agent:'codex',profile:'account-2'}},spaces:{a:{folder:'/correct/project',instructions:{reviewer:'Keep reviewer'}},b:{instructions:{coordinator:'Other space'}}}},spacePrompts:{coordinator:p},target:(cfg:any,scope:string)=>cfg.spaces[scope]};
 v.apply=async(edit:any)=>{edit(v.cfg);return true};return {v,p,set:(s:string)=>{value=s}};
}
test('autosave and Clear change only the selected space role, preserving global accounts and other role prompts',async()=>{
 const {v,p,set}=view();await flushSpaceInstructions(v);expect(v.cfg.spaces.a.instructions).toEqual({coordinator:'New space instructions',reviewer:'Keep reviewer'});expect(p.saved).toBe('New space instructions');
 set('');await flushSpaceInstructions(v);expect(v.cfg.spaces.a.instructions).toEqual({reviewer:'Keep reviewer'});expect(v.cfg.spaces.b.instructions.coordinator).toBe('Other space');expect(v.cfg.everywhere.coordinator.profile).toBe('account-2');
});
test('a queued save retains the old scope even after the settings scope switches',async()=>{
 const {v}=view();const pending=flushSpaceInstructions(v);v.scope='b';v.promptScope='b';await pending;
 expect(v.cfg.spaces.a.instructions.coordinator).toBe('New space instructions');expect(v.cfg.spaces.b.instructions.coordinator).toBe('Other space');
});
test('failed writes retain the draft and retry without marking it saved',async()=>{
 const {v,p}=view();v.apply=async()=>false;expect(await flushSpaceInstructions(v)).toBe(false);expect(p.saved).toBe('');expect(p.box.value()).toBe('New space instructions');expect(v.promptError).toContain('could not be saved');
 v.apply=async(edit:any)=>{edit(v.cfg);return true};expect(await flushSpaceInstructions(v)).toBe(true);expect(p.saved).toBe('New space instructions');
});
test('Everywhere does not write a space instruction draft',async()=>{
 const {v}=view();v.promptScope=null;v.apply=async()=>{throw Error('must not write')};await expect(flushSpaceInstructions(v)).resolves.toBe(true);
});

test('prompt saves preserve existing space metadata instead of recomputing the project folder',async()=>{
 const {v}=view();v.target=()=>{throw Error('must not replace existing metadata')};await flushSpaceInstructions(v);expect(v.cfg.spaces.a.folder).toBe('/correct/project');
});


test('the native common instruction entry edits Everywhere and the selected space independently', async () => {
 const {v} = view();
 const box = { draft: '', set_value(value: string) { this.draft = value }, value() { return this.draft }, focus() {} };
 const role = { id: 'common', title: 'Common instructions' };
 v.spacePrompts = { common: { box, saved: '', gen: 0 } };
 v.defaultCommonInstructions = 'Shipped common rules';
 v.scope = null;
 resetSpaceInstructions(v);
 built.length = 0;
 spaceInstructionButton(v, role, {});
 const button = byId('space-instructions-common');
 expect(button).toBeDefined();
 dispatch(button, 'on_click');
 expect(v.promptOpen).toBe('common');
 expect(box.value()).toBe('Shipped common rules');
 spaceInstructionEditor(v, role, {});
 expect(byId('space-instructions-editor-common')).toBeDefined();
 box.set_value('Shared rules');
 await flushSpaceInstructions(v);
 expect(v.cfg.everywhere.instructions).toEqual({ common: 'Shared rules' });

 v.scope = 'a';
 resetSpaceInstructions(v);
 expect(box.value()).toBe('');
 box.set_value('$persistent-context project-a');
 await flushSpaceInstructions(v);
 expect(v.cfg.spaces.a.instructions).toEqual({ common: '$persistent-context project-a', reviewer: 'Keep reviewer' });
 expect(v.cfg.everywhere.instructions).toEqual({ common: 'Shared rules' });
 expect(v.cfg.spaces.b.instructions).toEqual({ coordinator: 'Other space' });
 v.scope = null;
 resetSpaceInstructions(v);
 box.set_value('');
 await flushSpaceInstructions(v);
 resetSpaceInstructions(v);
 expect(v.cfg.everywhere.instructions).toEqual({ common: '' });
 expect(box.value()).toBe('');
});

function commonEditor() {
 const { v } = view();
 const draft = { value: '', focus() {} };
 const box = { set_value(value: string) { draft.value = value }, value: () => draft.value, focus: draft.focus };
 const role = { id: 'common', title: 'Common instructions' };
 v.spacePrompts = { common: { box, saved: '', gen: 0 } };
 v.defaultCommonInstructions = 'Shipped common rules';
 v.scope = null;
 resetSpaceInstructions(v);
 v.promptOpen = role.id;
 const render = () => {
  built.length = 0;
  spaceInstructionEditor(v, role, {});
 };
 const click = (action: string) => {
  render();
  const button = byId(`space-instructions-${action}-common`);
  expect(button).toBeDefined();
  let work: Promise<unknown> | undefined;
  dispatch(button, 'on_click', { spawn: (fn: any) => { work = fn({ notify() {} }); } });
  expect(work).toBeDefined();
  return work!;
 };
 return { v, box, render, click };
}

test('Undo restores the cleared common instructions after autosave', async () => {
 const { v, box, click, render } = commonEditor();
 await click('clear');
 expect(v.cfg.everywhere.instructions).toEqual({ common: '' });
 await click('undo');
 expect(box.value()).toBe('Shipped common rules');
 expect(v.cfg.everywhere.instructions).toBeUndefined();
 render();
 expect(byId('space-instructions-undo-common')).toBeUndefined();
});

test('Undo queues the original text even when the Clear write is still in flight', async () => {
 const { v, box, click } = commonEditor();
 box.set_value('A custom common prompt');
 await flushSpaceInstructions(v);
 let release!: () => void, saving!: () => void;
 const blocked = new Promise<void>(done => { release = done; });
 const began = new Promise<void>(done => { saving = done; });
 const apply = v.apply;
 v.apply = async (edit: any) => { saving(); await blocked; return apply(edit); };
 const clear = click('clear');
 await began;
 const undo = click('undo');
 expect(box.value()).toBe('A custom common prompt');
 release();
 await Promise.all([clear, undo]);
 expect(v.cfg.everywhere.instructions).toEqual({ common: 'A custom common prompt' });
});

test('switching scopes discards the previous Common instructions Undo', async () => {
 const { v, click, render } = commonEditor();
 await click('clear');
 v.scope = 'a';
 resetSpaceInstructions(v);
 v.promptOpen = 'common';
 render();
 expect(byId('space-instructions-undo-common')).toBeUndefined();
 expect(v.cfg.everywhere.instructions).toEqual({ common: '' });
});
