import {div} from 'gpui-kit';
import {TextareaState,Textarea,v_flex,h_flex} from 'gpui-base';
import {COMMON_INSTRUCTIONS, EDIT_INSTRUCTIONS, ROLES} from './core/settings.js';
import {button} from './ui.js';
const text=p=>String(p.box.value()??'');
export function initSpaceInstructions(view,cx) {
 view.spacePrompts={};
 for(const role of [COMMON_INSTRUCTIONS, ...ROLES]){
  const prompt=view.spacePrompts[role.id]={box:TextareaState.new({placeholder:''}),saved:'',gen:0};
  prompt.box.set_auto_grow(3,10);
  prompt.box.on('change',(_e,cx)=>{const gen=++prompt.gen;cx.notify();cx.timer.after(500,cx=>{if(gen===prompt.gen)saveSpaceInstructions(view,cx);});});
  prompt.box.on('blur',(_e,cx)=>saveSpaceInstructions(view,cx));
 }
}
export function resetSpaceInstructions(view) {
 view.promptScope=view.scope;view.promptOpen=null;view.promptError=null;
 for(const [role,p] of Object.entries(view.spacePrompts??{})){
  p.gen++;
  const layer = view.scope ? view.cfg.spaces?.[view.scope] : view.cfg.everywhere;
  const value = (!view.scope && role !== COMMON_INSTRUCTIONS.id) ? '' : layer?.instructions?.[role];
  const defaults = !view.scope && role === COMMON_INSTRUCTIONS.id ? view.defaultCommonInstructions : '';
  p.saved = typeof value === 'string' ? value : defaults ?? '';
  p.box.set_value(p.saved);
 }
}
export function flushSpaceInstructions(view) {
 const scope=view.promptScope;
 if (scope === undefined) return view.promptWriting ?? Promise.resolve(true);
 const changes = Object.entries(view.spacePrompts ?? {})
  .filter(([role, p]) => (scope || role === COMMON_INSTRUCTIONS.id) && text(p) !== p.saved)
  .map(([role, p]) => ({ role, p, text: text(p) }));
 if (!changes.length) return view.promptWriting ?? Promise.resolve(true);
 const write=async()=>{
  const ok=await view.apply(next=>{
   const own = (scope ? next.spaces?.[scope] : next.everywhere) ?? view.target(next, scope);
   const values = { ...(own.instructions ?? {}) };
   for (const { role, text } of changes) {
    if (text.trim() || (!scope && role === COMMON_INSTRUCTIONS.id)) values[role] = text;
    else delete values[role];
   }
   if(Object.keys(values).length)own.instructions=values;else delete own.instructions;
  });
  if(view.promptScope===scope){
   if(ok){for(const {p,text} of changes)p.saved=text;view.promptError=null;}
   else view.promptError='The instructions could not be saved. Your text is still in the editor.';
  }
  return ok;
 };
 view.promptWriting=(view.promptWriting??Promise.resolve()).then(write);return view.promptWriting;
}
function saveSpaceInstructions(view,cx){cx.spawn(async cx=>{await flushSpaceInstructions(view);cx.notify();});}
export function spaceInstructionButton(view,role,t) {
 const p = view.spacePrompts?.[role.id], common = role.id === COMMON_INSTRUCTIONS.id;
 if ((!view.scope && !common) || !p) return div();
 const label = common ? EDIT_INSTRUCTIONS : text(p).trim() ? 'Space instructions · Added' : 'Space instructions';
 const disabled = view.promptScope !== view.scope;
 const toggle = (_e, cx) => {
  view.promptOpen = view.promptOpen === role.id ? null : role.id;
  if (view.promptOpen) p.box.focus();
  cx.notify();
 };
 return button(`space-instructions-${role.id}`, label, { kind: 'plain', disabled, onClick: toggle })
  .when(common, el => el.accessibility_label('Edit common instructions'))
  .when(common && !disabled, el => el.tab_stop(true).on_key_down((event, cx) => {
    if (['enter', 'space', ' '].includes(event.key)) {
      cx.stop_propagation();
      toggle(event, cx);
    }
  }));
}
export function spaceInstructionEditor(view,role,t) {
 const p = view.spacePrompts[role.id], common = role.id === COMMON_INSTRUCTIONS.id;
 const title = common ? COMMON_INSTRUCTIONS.title : `${role.title}: additional instructions for this space`;
 const help = common ? COMMON_INSTRUCTIONS.editor : 'These additions follow the role and common instructions on the next fresh launch.';
 return v_flex().id(`space-instructions-editor-${role.id}`).w_full().px(16).py(12).gap(8).bg(t.raised)
  .child(h_flex().items_center().gap(8).child(div().flex_1().text_size(13).font_medium().child(title))
   .child(button(`space-instructions-clear-${role.id}`,'Clear',{kind:'plain',disabled:!text(p),onClick:(_e,cx)=>{p.box.set_value('');saveSpaceInstructions(view,cx);cx.notify();}})))
  .child(div().text_size(12).text_color(t.dim).child(help))
  .child(div().p(8).rounded(6).border_1().border_color(t.border).bg(t.background).child(Textarea.new(p.box).w_full().text_size(13)))
  .when(Boolean(view.promptError),el=>el.child(div().text_size(12).text_color(t.blocked).child(view.promptError)));
}
