// Native management uses the same machine-local metadata API as role launch.
// Never reads credentials or creates/removes account homes.
import { div } from "gpui-kit";
import { h_flex,v_flex,InputState,Input } from "gpui-base";
import { button } from "./ui.js";
import { catalogCall } from "./agent.js";

const kinds=["codex","claude"];
const capabilityNames={managed:"Managed roles",chat:"Chat",permissionHooks:"Permission hooks",independentReviewer:"Independent review",nativeReview:"Native Auto-review"};
const capabilities=row=>Object.entries(capabilityNames).filter(([k])=>row.capabilities?.[k]===true).map(([,label])=>label).join(" · ")||"No supported capabilities";
const status=row=>!row.enabled?"Disabled":row.available?"Available":"Unavailable";
const line=(t,text)=>div().text_size(11.5).text_color(t.dim).child(text);

function begin(view,target,kind,row,cx){
  if(target.key!==view.roleChoiceTarget().key||target.layout!=="ready")return;
  const fields=Object.fromEntries(["id","name","executable","home"].map(k=>[k,InputState.new({placeholder:k})]));
  for(const [k,field] of Object.entries(fields))if(row?.[k])field.set_value(row[k]);
  view.registryEdit={kind,fields,agent:row?.agent??"codex",installation:row?.installation??null,enabled:row?.enabled??true,existing:row?.id??null,builtin:row?.builtin===true,key:target.key};
  view.registryError=null;cx.notify();
}
function perform(view,target,op,data,cx){
  if(view.registryBusy||target.key!==view.roleChoiceTarget().key||target.layout!=="ready")return;
  const work=view.registryBusy={key:target.key};view.registryError=null;cx.notify();
  cx.spawn(async cx=>{
    try{
      await catalogCall(op,data,target.machine);
      if(view.roleChoiceTarget().key===target.key){view.registryEdit=null;view.refreshRoleChoices(cx,true);}
    }catch(e){if(view.roleChoiceTarget().key===target.key)view.registryError=String(e?.message??e);}
    finally{if(view.registryBusy===work)view.registryBusy=null;cx.notify();}
  });
}
function editForm(view,t,cx,catalog,target){
  const edit=view.registryEdit;
  if(!edit||edit.key!==target.key)return div();
  const field=(k,label)=>v_flex().gap(3).child(line(t,label))
    .child(Input.new(edit.fields[k]).w_full().text_size(12).when(k==="id"&&Boolean(edit.existing),el=>el.opacity(0.5)));
  const action=edit.kind==="installation"?"save-installation":"save-account";
  const read=k=>edit.fields[k].value().trim();
  const save=(_e,cx)=>{
    const data={id:edit.existing??read("id"),name:read("name"),agent:edit.agent,enabled:edit.enabled};
    if(!edit.existing&&[...catalog.installations,...catalog.profiles].some(r=>r.id===data.id)){view.registryError="That registry ID already exists. Edit it explicitly.";cx.notify();return;}
    if(edit.kind==="installation")data.executable=edit.builtin?edit.agent:read("executable");
    else Object.assign(data,{home:read("home"),installation:edit.installation});
    perform(view,target,action,data,cx);
  };
  return v_flex().gap(6).p(8).rounded(6).border_1().border_color(t.input)
    .child(div().font_medium().child(edit.existing?"Edit "+edit.kind:"Add "+edit.kind))
    .child(edit.existing?line(t,"ID: "+edit.existing):field("id","Stable ID"))
    .child(field("name","Display name"))
    .when(edit.kind==="installation",el=>el.child(h_flex().gap(5).children(kinds.map(k=>button("registry-provider-"+k,k,{kind:edit.agent===k?"primary":"secondary",disabled:Boolean(edit.existing)||Boolean(view.registryBusy),onClick:(_e,cx)=>{edit.agent=k;cx.notify();}})))).child(edit.builtin?line(t,"Built-in executable: "+edit.agent):field("executable","Absolute executable path (codex or claude)")))
    .when(edit.kind==="account",el=>el.child(line(t,"Installation")).children(catalog.installations.filter(i=>(i.enabled||i.id===edit.installation)&&(!edit.existing||i.agent===edit.agent)&&(!edit.builtin||i.id===edit.installation)).map(i=>button("registry-install-pick-"+i.id,i.name+" · "+i.agent,{kind:edit.installation===i.id?"primary":"secondary",disabled:Boolean(view.registryBusy),onClick:(_e,cx)=>{edit.installation=i.id;edit.agent=i.agent;cx.notify();}}))).child(edit.builtin?line(t,"Built-in home: "+edit.fields.home.value()):field("home","Existing account/config home (absolute path)")))
    .child(h_flex().gap(6).child(button("registry-enabled",edit.enabled?"Enabled":"Disabled",{disabled:Boolean(view.registryBusy),onClick:(_e,cx)=>{edit.enabled=!edit.enabled;cx.notify();}}))
      .child(button("registry-save","Save",{kind:"primary",disabled:Boolean(view.registryBusy)||edit.kind==="account"&&!edit.installation,onClick:save}))
      .child(button("registry-cancel","Cancel",{disabled:Boolean(view.registryBusy),onClick:(_e,cx)=>{view.registryEdit=null;cx.notify();}})));
}
export function agentRegistrySection(view,t,cx){
  const target=view.roleChoiceTarget(),catalog=view.data?.catalog;
  // Form and errors are scoped to the machine; a late reply never populates another space's UI.
  if(view.registryKey!==target.key){view.registryKey=target.key;view.registryEdit=null;view.registryError=null;}
  const busy=Boolean(view.registryBusy),available=!!catalog&&view.roleCatalog?.key===target.key;
  const row=(kind,r,detail)=>v_flex().gap(3).py(6).border_b_1().border_color(t.input)
    .child(h_flex().gap(6).items_center().child(div().flex_1().font_medium().child(r.name)).child(line(t,status(r))))
    .child(line(t,detail)).child(line(t,capabilities(r)))
    .child(h_flex().gap(5).flex_wrap()
      .when(kind==="installation",el=>el.child(button("registry-probe-"+r.id,"Probe metadata",{disabled:busy||!r.enabled,onClick:(_e,cx)=>perform(view,target,"probe",{id:r.id},cx)})))
      .child(button("registry-edit-"+r.id,"Edit",{disabled:busy,onClick:(_e,cx)=>begin(view,target,kind,r,cx)}))
        .child(button("registry-disable-"+r.id,"Disable",{disabled:busy||!r.enabled,onClick:(_e,cx)=>perform(view,target,"disable-"+kind,{id:r.id},cx)})));
  return v_flex().gap(5).py(10).child(div().font_semibold().text_size(15).child("Agent installations and accounts"))
    .child(line(t,`Machine: ${target.machine??"This computer"}. Manage executable and existing account-home references only. Login is performed outside this dialog. Disabling a referenced agent/account does not delete data or silently choose another.`))
    .when(!available,el=>el.child(line(t,"Registry unavailable. Existing assignments are kept.")))
    .when(available,el=>el
      .child(h_flex().gap(8).child(button("registry-add-install","Add installation…",{disabled:busy,onClick:(_e,cx)=>begin(view,target,"installation",null,cx)}))
        .child(button("registry-add-account","Add account…",{disabled:busy,onClick:(_e,cx)=>begin(view,target,"account",null,cx)})))
      .child(div().font_medium().child("Installations"))
      .children(catalog.installations.map(r=>row("installation",r,r.executable+(r.probe?.version?" · "+r.probe.version:""))))
      .child(div().font_medium().child("Accounts"))
      .children(catalog.profiles.map(r=>row("account",r,`${catalog.installations.find(i=>i.id===r.installation)?.name??r.installation} · ${r.home}`)))
      .child(editForm(view,t,cx,catalog,target)))
    .when(Boolean(view.registryError),el=>el.child(div().text_size(12).text_color(t.foreground).child(view.registryError)));
}
