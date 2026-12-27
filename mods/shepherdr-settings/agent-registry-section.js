// One user-facing profile list. Native-provider legacy installation IDs are
// only owner-side compatibility details; selecting an adapter is explicit.
import { div } from "gpui-kit";
import { h_flex,v_flex,InputState,Input,TextareaState,Textarea } from "gpui-base";
import { button } from "./ui.js";
import { catalogCall } from "./agent.js";
import { PROFILE_ADAPTERS,adapterName,profileManifest,profileStatus,suggestedProfileDraft } from "./core/agent-catalog.js";

const capabilityNames={managed:"Managed roles",chat:"Chat",questions:"Questions",permissionHooks:"Permission requests",independentReviewer:"Independent review",nativeReview:"Native Auto-review",resume:"Resume",fork:"Fork",models:"Models"};
const capabilities=row=>Object.entries(capabilityNames).filter(([k])=>row.capabilities?.[k]===true).map(([,label])=>label).join(" · ")||"No verified managed features";
const line=(t,text)=>div().text_size(11.5).text_color(t.dim).child(text);
const stock={id:"",name:"",adapter:"codex-native",executable:"codex",home:"",args:[],enabled:true};

function begin(view,target,mode,row,cx){
  if(view.registryBusy||target.key!==view.roleChoiceTarget().key||target.layout!=="ready")return;
  if(mode==="remove"){view.registryEdit={mode,row,key:target.key};view.registryError=null;cx.notify();return;}
  const draft=row?profileManifest(row):{...stock};
  if(mode==="copy"){draft.id="";draft.name+=" copy";draft.enabled=true;}
  const fields=Object.fromEntries(["id","name","executable","home","args"].map(k=>{
    const box=InputState.new({placeholder:k});box.set_value(k==="args"?JSON.stringify(draft.args):String(draft[k]??""));return [k,box];
  }));
  const manifest=TextareaState.new({placeholder:"Agent profile JSON"});
  manifest.set_value(JSON.stringify(mode==="import"?{id:"",name:"",adapter:"acp",executable:"",home:null,args:["acp"],enabled:true}:draft,null,2));manifest.set_auto_grow(8,14);
  const edit=view.registryEdit={mode,fields,manifest,adapter:draft.adapter,features:draft.features,enabled:draft.enabled,existing:mode==="edit"?row.id:null,builtin:mode==="edit"&&row.builtin===true,key:target.key,dropdown:false,row,suggestions:[],discovering:mode==="add"};
  view.registryError=null;cx.notify();
  // Discovery never auto-selects or registers anything, nor overwrites an
  // existing draft if it finishes while the person is typing.
  if(mode==="add")cx.spawn(async cx=>{
    try{
      const result=await catalogCall("profile-discover",null,target.machine);
      if(view.registryEdit===edit&&view.roleChoiceTarget().key===target.key)edit.suggestions=result.suggestions;
    }catch{
      if(view.registryEdit===edit)edit.discoveryError=true;
    }finally{
      if(view.registryEdit===edit){edit.discovering=false;cx.notify();}
    }
  });
}
export function beginProfileArgs(view,row,cx){
  begin(view,view.roleChoiceTarget(),"args",row,cx);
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
function editForm(view,t,cx,target){
  const edit=view.registryEdit;
  const cancel=(_e,cx)=>{if(!view.registryBusy){view.registryEdit=null;view.registryError=null;cx.notify();}};
  const disabled=Boolean(view.registryBusy);
  if(edit.mode==="args"){
    const save=(_e,cx)=>{
      try{
        const args=JSON.parse(edit.fields.args.value());
        if(!Array.isArray(args)||args.some(x=>typeof x!=="string"))throw Error("Arguments must be a JSON array of strings.");
        perform(view,target,"profile-args",{id:edit.row.id,expected:profileManifest(edit.row),args},cx);
      }catch(e){view.registryError=String(e.message??e);cx.notify();}
    };
    return v_flex().gap(8)
      .child(div().font_semibold().text_size(16).child("Arguments for "+edit.row.name))
      .child(line(t,`Machine: ${target.machine??"This computer"} · Account: ${edit.row.home??"Unavailable"}`))
      .child(line(t,"These arguments apply wherever this registered profile is used. Saving them is separate from saving the role profile."))
      .child(line(t,"Literal arguments (JSON array)"))
      .child(Input.new(edit.fields.args).w_full().text_size(12))
      .child(h_flex().gap(8).child(button("registry-args-save","Save arguments",{kind:"primary",disabled,onClick:save})).child(button("registry-cancel","Cancel",{disabled,onClick:cancel})));
  }
  if(edit.mode==="remove")return v_flex().gap(12)
    .child(div().font_semibold().text_size(16).child("Remove "+edit.row.name+"?"))
    .child(line(t,"Only this profile is removed. Existing conversations, binaries and credentials stay on disk. Assigned roles become unavailable; this ID cannot be reused."))
    .child(h_flex().gap(8).child(button("registry-remove-confirm","Remove",{kind:"primary",disabled,onClick:(_e,cx)=>perform(view,target,"profile-remove",{id:edit.row.id},cx)})).child(button("registry-cancel","Cancel",{disabled,onClick:cancel})));
  const read=k=>edit.fields[k].value().trim();
  const draft=()=>{
    const args=JSON.parse(read("args")||"[]");
    if(!Array.isArray(args)||args.some(x=>typeof x!=="string"))throw Error("Arguments must be a JSON array of strings.");
    return {id:edit.existing??read("id"),name:read("name"),adapter:edit.adapter,executable:read("executable"),home:read("home")||null,args,enabled:edit.enabled,...(edit.features?{features:edit.features}:{})};
  };
  const save=(_e,cx)=>{
    try{
      let data=edit.mode==="import"?JSON.parse(edit.manifest.value()):draft();
      if(edit.existing&&data.id!==edit.existing)throw Error("An existing ID cannot change.");
      perform(view,target,edit.mode==="edit"?"profile-edit":"profile-add",data,cx);
    }catch(e){view.registryError=String(e.message??e);cx.notify();}
  };
  const field=(k,label)=>v_flex().gap(3).child(line(t,label)).child(Input.new(edit.fields[k]).w_full().text_size(12));
  const title=edit.mode==="import"?"Import profile JSON":edit.mode==="copy"?"Copy agent profile":edit.mode==="edit"?"Edit agent profile":"Add agent profile";
  return v_flex().gap(8)
    .child(div().font_semibold().text_size(16).child(title))
    .when(edit.mode==="import",el=>el.child(Textarea.new(edit.manifest).w_full().text_size(12)).child(line(t,"Choose a registered adapter ID. Declared capabilities are not automatically trusted. Do not include credentials.")))
    .when(edit.mode!=="import",el=>el
      .when(edit.mode==="add",e=>e.child(line(t,edit.discovering?"Looking for familiar executables…":edit.discoveryError?"Executable suggestions unavailable. Enter your own values.":"Detected executables (optional) — choose one to fill editable fields."))
        .when(!edit.discovering&&!edit.discoveryError&&edit.suggestions.length===0,x=>x.child(line(t,"None detected. Enter any executable manually.")))
        .children(edit.suggestions.map(s=>button("registry-suggestion-"+s.key,s.name+" · "+s.executable,{disabled,onClick:(_e,cx)=>{
          if(view.registryEdit!==edit||view.roleChoiceTarget().key!==target.key)return;
          const d=suggestedProfileDraft(s,view.data?.catalog?.profiles??[]);
          edit.adapter=d.adapter;edit.features=undefined;edit.enabled=true;edit.dropdown=false;
          for(const k of ["id","name","executable","home","args"])edit.fields[k].set_value(k==="args"?JSON.stringify(d.args):String(d[k]??""));
          cx.notify();
        }}))))
      .child(edit.existing?line(t,"ID: "+edit.existing):field("id","Stable ID"))
      .child(field("name","Display name"))
      .child(line(t,"Adapter"))
      .child(button("profile-adapter-dropdown",adapterName(edit.adapter)+"  ⌄",{disabled:disabled||Boolean(edit.existing),onClick:(_e,cx)=>{edit.dropdown=!edit.dropdown;cx.notify();}}))
      .when(edit.dropdown,e=>e.children(PROFILE_ADAPTERS.map(a=>button("profile-adapter-"+a.id,a.name,{kind:edit.adapter===a.id?"primary":"secondary",onClick:(_e,cx)=>{
        const previous=edit.adapter,exe=read("executable");
        edit.adapter=a.id;edit.dropdown=false;edit.features=undefined;
        if(!exe||exe==="codex"&&previous==="codex-native"||exe==="claude"&&previous==="claude-native")
          edit.fields.executable.set_value(a.id==="codex-native"?"codex":a.id==="claude-native"?"claude":"");
        edit.fields.args.set_value(a.id==="acp"?'["acp"]':'[]');
        if(a.id==="terminal")edit.fields.home.set_value("");cx.notify();
      }}))))
      .child(edit.builtin?line(t,"Executable: "+read("executable")):field("executable","Executable (absolute path or supported command)"))
      .when(edit.adapter!=="terminal",e=>e.child(edit.builtin?line(t,"Configuration home: "+read("home")):field("home","Existing configuration folder (absolute path)")))
      .when(edit.adapter==="terminal"||edit.adapter==="acp",e=>e.child(field("args","Literal arguments (JSON array)")))
      .child(button("registry-enabled",edit.enabled?"Enabled":"Disabled",{disabled,onClick:(_e,cx)=>{edit.enabled=!edit.enabled;cx.notify();}}))
      .child(line(t,edit.adapter==="acp"?"ACP capability discovery and managed session support are separate. An unverified profile cannot launch as a managed agent.":"Feature support is determined by the selected adapter and verified executable. No credentials are stored here.")))
    .child(h_flex().gap(8).child(button("registry-save","Save",{kind:"primary",disabled,onClick:save})).child(button("registry-cancel","Cancel",{disabled,onClick:cancel})));
}
export function agentRegistrySection(view,t,cx){
  const target=view.roleChoiceTarget(),catalog=view.data?.catalog;
  if(view.registryKey!==target.key){view.registryKey=target.key;view.registryEdit=null;view.registryError=null;}
  const busy=Boolean(view.registryBusy),available=catalog?.version===3&&view.roleCatalog?.key===target.key;
  const row=r=>v_flex().gap(4).py(8).border_b_1().border_color(t.input)
    .child(h_flex().gap(6).items_center().child(div().flex_1().font_medium().child(r.name)).child(line(t,profileStatus(r))))
    .child(line(t,adapterName(r.adapter)+" · "+r.executable+(r.probe?.version?" · "+r.probe.version:"")))
    .when(Boolean(r.home),el=>el.child(line(t,r.home)))
    .child(line(t,capabilities(r)))
    .when(Boolean(r.reason),el=>el.child(line(t,r.reason)))
    .child(h_flex().gap(5).flex_wrap()
      .child(button("registry-probe-"+r.id,"Verify",{disabled:busy||!r.enabled,onClick:(_e,cx)=>perform(view,target,"profile-verify",{id:r.id},cx)}))
      .child(button("registry-edit-"+r.id,"Edit",{disabled:busy,onClick:(_e,cx)=>begin(view,target,"edit",r,cx)}))
      .child(button("registry-copy-"+r.id,"Copy…",{disabled:busy,onClick:(_e,cx)=>begin(view,target,"copy",r,cx)}))
      .child(button("registry-export-"+r.id,"Export JSON (copy)",{disabled:busy,onClick:(_e,cx)=>cx.write_to_clipboard(JSON.stringify(profileManifest(r),null,2))}))
      .child(button("registry-disable-"+r.id,"Disable",{disabled:busy||!r.enabled,onClick:(_e,cx)=>perform(view,target,"profile-disable",{id:r.id},cx)}))
      .when(!r.builtin,el=>el.child(button("registry-remove-"+r.id,"Remove",{disabled:busy,onClick:(_e,cx)=>begin(view,target,"remove",r,cx)}))));
  return v_flex().gap(8).py(8)
    .child(line(t,`Machine: ${target.machine??"This computer"}. Each profile combines executable, configuration folder and adapter. Space roles choose profiles with managed capabilities. Verify checks local executable and capability metadata, not account login. Stock profiles can start while optional capabilities are unverified.`))
    .child(h_flex().gap(8).child(button("registry-refresh","Refresh",{disabled:busy,onClick:(_e,cx)=>view.refreshRoleChoices(cx,true)}))
      .child(button("registry-add","Add agent…",{kind:"primary",disabled:busy||!available,onClick:(_e,cx)=>begin(view,target,"add",null,cx)}))
      .child(button("registry-import","Import JSON…",{disabled:busy||!available,onClick:(_e,cx)=>begin(view,target,"import",null,cx)})))
    .when(!available,el=>el.child(line(t,"Profile manager unavailable on this machine. Existing role assignments are unchanged.")))
    .when(available,el=>el.children(catalog.profiles.map(row)))
    .when(Boolean(view.registryError)&&!view.registryEdit,el=>el.child(line(t,view.registryError)));
}
export function agentRegistryDialog(view,t,cx){
  const target=view.roleChoiceTarget(),catalog=view.registryEdit?.mode==='args'?view.data?.flatCatalog:view.data?.catalog;
  if(!view.registryEdit||catalog?.version!==3||view.registryEdit.key!==target.key)return div();
  return div().id("registry-modal").absolute().inset_0().bg("#00000080").flex().items_center().justify_center()
    .on_click((_e,cx)=>cx.stop_propagation()).child(v_flex().id("registry-popup").w(510).max_w(600).max_h(700).overflow_y_scrollbar()
      .p(20).gap(10).rounded(12).bg(t.popover).border_1().border_color(t.border).shadow_lg()
      .on_click((_e,cx)=>cx.stop_propagation()).child(editForm(view,t,cx,target))
      .when(Boolean(view.registryError),el=>el.child(line(t,view.registryError))));
}
