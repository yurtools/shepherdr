import { featureRecords, misplacedFeatures, featureRequest, startFeature, workspaceCall, REMOTE_FEATURES_GATED, REMOTE_FEATURES_ENABLED, refreshLinkedFeatures } from "./features.js";
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { theme, shared } from "herdr";
import { spaces, terminals } from "./live.js";
import { spaces as currentSpaces } from "herdr";
import { linkedFeatureListing, queueNativeFeature } from './native-feature-routing.js';
import { runningFeatureAssistant } from './core/spaces.js';
import { featureActivity } from './core/feature-state.js';
import { historyScope, historyKey, historyRowKey, openHistory, requestSession } from "./session-history.js";
import { button, segmented, plainError } from "./ui.js";
import { holdKeys, dropKeys } from "./keyholder.js";
import { featureListStatus, requestFeatureList, featureRowCurrent, verifyFeatureRow, selectedFeatureSpace } from "./feature-list-refresh.js";
import { stamp } from "./stamp.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { refreshButton, refreshDetail } from "./pane-refresh-view.js";
import { sameHistoryScope, sameRenderedScope, readHistoryList, readStatus, refreshKey } from "./history-refresh.js";

// This persistent list only reads history. The tab bar still owns resume/launch operations.
export default class Sidebar {
  init(cx) {
    this.rows = []; this.filter = "closed"; this.section = localStorage.getItem("history-section") ?? "features"; this.lane = null; this.featureActions = new Set();
    this.search = InputState.new({ placeholder: "Search…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.search.on("focus", () => holdKeys("sessions-sidebar"));
    this.sync(cx);
    cx.timer.every(2000, () => this.sync(cx));
  }
  close() { this.lane?.dispose(); this.closed = true; this.search.release(); dropKeys("sessions-sidebar"); }
  sync(cx, force = false) {
    if (this.closed) return;
    const space = currentSpaces().find(s => s.active);
    let scope, error;
    try { scope = historyScope(space); } catch (e) { error = space ? plainError(e) : "Choose a space to see its sessions."; }
    const identity = JSON.stringify([space?.id, scope?.folder, error]);
    const changed = identity !== this.identity;
    const nameChanged = this.space?.name !== space?.name;
    this.space = space; this.scope = scope;
    if (changed) {
      this.lane?.dispose();
      this.identity = identity; this.rows = []; this.scopeError = error;
      this.lane = scope ? new RefreshLane(historyKey(scope)) : null;
      this.selected = null; this.search.set_value(""); cx.notify();
    } else if (nameChanged) cx.notify();
    if (!this.lane || (!force && !changed && Date.now() - this.updated < 30000)) return;
    const lane = this.lane;
    cx.spawn(async cx => {
      await lane.request(ticket => {
        this.updated = Date.now();
        return readHistoryList(lane, ticket, scope);
      }, delta => {
        if (this.closed || this.lane !== lane) return;
        if (delta.content) this.rows = lane.good?.data ?? [];
        if (delta.content || delta.status) cx.notify();
      }, { manual: force });
      // The active place can change before the next 2 s scope check.
      if (!this.closed && this.lane === lane && !sameHistoryScope(scope)) this.sync(cx);
    });
  }
  open(row, scope = this.scope, space = this.space) {
    if (this.closed || !selectedFeatureSpace(space) || scope &&
        (!sameHistoryScope(scope) || historyKey(this.scope) !== historyKey(scope))) return;
    const now = currentSpaces().find(s => s.active && s.id === space.id);
    if (now) openHistory(now, row?.key ?? (scope ? this.selected : null) ?? null);
  }
  resume(row, token, cx) {
    if (this.closed || !this.lane?.permits(token) || !sameHistoryScope(this.scope) ||
        !this.rows.some(r => historyRowKey(r) === historyRowKey(row))) return;
    this.selected = row.key;
    requestSession(this.scope, row);
  }
  chooseSection(section,cx) { this.section=section;localStorage.setItem('history-section',section);cx.notify(); }
  features(cx) {
    const space=spaces().find(s=>s.active),linked=!!space?.machine,listing=linked&&REMOTE_FEATURES_ENABLED?linkedFeatureListing(space):null;
    const status=featureListStatus(),authority=status.phase==="ready"?status.authority:null;
    const t=theme(),rows=linked?(listing?.features??[]).filter(r=>r.creation):status.hasGood?featureRecords().filter(r=>r.space===space?.id):[],q=(this.search.value()??'').trim().toLowerCase();
    const misplaced=status.hasGood?misplacedFeatures().filter(r=>r.space===space?.id):[];
    const pending=status.hasGood?(shared('workspace.features')??[]).filter(r=>r.creation&&r.space===space?.id):[];
    const detail=refreshDetail('features-read',[{key:'features',label:'Feature records',...status}],t);
    const refresh=(_e,cx)=>{
      cx.stop_propagation();
      if(this.closed||!selectedFeatureSpace(space))return;
      if(linked){
        if(REMOTE_FEATURES_ENABLED)cx.spawn(async cx=>{try{await refreshLinkedFeatures(space);this.featureError=null;}catch(e){this.featureError={space:space?.id,text:plainError(e)};}cx.notify();});
      }else requestFeatureList();
    };
    const uncertain=linked&&REMOTE_FEATURES_ENABLED?Object.values(shared('workspace.feature.intents')??{}).filter(a=>JSON.stringify(a.scope)===JSON.stringify(listing?.scope)&&!rows.some(r=>r.id===a.intent.id&&r.launch)):[];
    const list=rows.filter(r=>(this.filter==='all'||r.status!=='completed')&&(!q||r.name.toLowerCase().includes(q))),all=terminals();
    return v_flex().id('features-sidebar').size_full().min_h(0).text_color(t.foreground)
      .child(v_flex().p(10).gap(8).flex_none()
       .child(segmented('workspace-history-tabs',[['features','Features'],['sessions','Sessions']],this.section,(section,_e,cx)=>this.chooseSection(section,cx)))
       .child(h_flex().gap(6).items_center().child(div().flex_1().truncate().text_size(11).text_color(t.dim).child(space?.name??'Choose a space'))
        .child(button('feature-new','+',{kind:'plain',disabled:!space||linked&&(!REMOTE_FEATURES_ENABLED||listing?.status!=='ok'||listing?.stale),onClick:()=>{if(!this.closed&&selectedFeatureSpace(space))startFeature(space);}}))
        .child(linked&&!REMOTE_FEATURES_ENABLED?button('features-refresh','Refresh',{kind:'plain',disabled:true}).accessibility_label('Refresh features'):refreshButton('features-refresh','Refresh features',t,refresh,refreshKey(refresh))))
       .child(Input.new(this.search).w_full().text_size(12))
       .child(segmented('feature-filter',[['closed','Active'],['all','All']],this.filter,(v,_e,cx)=>{this.filter=v;cx.notify();})))
      .when(linked&&!REMOTE_FEATURES_ENABLED,el=>el.child(div().p(8).text_size(11).text_color(t.dim).child(REMOTE_FEATURES_GATED)))
      .when(linked&&REMOTE_FEATURES_ENABLED&&(!listing||listing.status!=='ok'||listing.stale),el=>el.child(div().p(8).text_size(11).text_color(t.blocked).child(listing?.stale?'Saved Features · owner unavailable or stale':listing?.error??'Checking the Feature owner…')))
      .when(!linked&&!!detail,el=>el.child(detail))
      .when(this.featureError?.space===space?.id&&!!this.featureError,el=>el.child(div().p(8).text_size(11).text_color(t.blocked).child(this.featureError.text)))
      .children(uncertain.map(a=>button(`retry-${a.intent.id}`,`Retry ${a.intent.name??'Feature creation'}`,{kind:'plain',onClick:()=>{try{queueNativeFeature(a);}catch(e){this.featureError={space:space?.id,text:plainError(e)};}}})))
      .children(pending.map(row=>div().id(`pending-feature-${row.id}`).p(8).text_size(11).text_color(t.dim)
       .child(`${row.name}: owner record retained; linked Feature lifecycle is not enabled yet.`)))
      .children(misplaced.map(row=>div().id(`misplaced-feature-${row.id}`).p(8).text_size(11).text_color(t.blocked)
       .child(`${row.name}: saved on this controller for a linked space. Not moved or opened.`)))
      .child(v_flex().id('feature-list').flex_1().min_h(0).overflow_y_scroll().px(6).gap(4)
       .children(list.map(row=>{
        const allowed=linked?listing?.status==='ok'&&!listing?.stale:!!authority;
        const activity=linked?{state:row.status==='completed'?'done':'paused',label:listing?.stale?'Saved · unavailable':row.launch?.state==='running'?'Saved conversation · reopen to verify':row.launch?.state??'Not started'}:featureActivity(row,all),status=activity.state,color=status==='blocked'?t.blocked:status==='working'?t.working:status==='done'?t.done:t.dim;
        return h_flex().id(`feature-${row.id}`).p(9).gap(7).items_center().rounded(7)
         .when(allowed,el=>el.cursor_pointer().hover(x=>x.bg(t.hover)).on_click((_e,cx)=>{
          if(this.closed||!selectedFeatureSpace(space))return;
          if(linked)featureRequest(row.id,space.id);
          else if(featureRowCurrent(row,authority))featureRequest(row.id,row.space,{row,authority});
         }))
         .child(svg('mods/coordinator/network.svg').size(15).flex_none().text_color(color))
         .child(v_flex().flex_1().min_w(0).gap(4).child(div().truncate().text_size(12).font_medium().child(row.name))
          .child(div().text_size(11).text_color(color).child(activity.label)))
         .when(!linked&&!all.some(k=>runningFeatureAssistant(k,row))&&(!row.started||!!row.session),el=>el.child(button(`feature-start-${row.id}`,row.session?'Resume':'Start',{
          kind:'plain',disabled:!allowed,onClick:(_e,cx)=>{
           cx.stop_propagation();if(!this.closed&&featureRowCurrent(row,authority))featureRequest(row.id,row.space,{row,authority},row.session?'resume':'start');
          }})))
         .child(button(`feature-complete-${row.id}`,row.status==='completed'?'↶':'✓',{
          kind:'plain',disabled:!allowed||this.featureActions.has(row.id),onClick:(_e,cx)=>{
           cx.stop_propagation();this.changeFeatureStatus(space,row,authority,listing,cx);
          }}));
       }))
       .when((linked?listing?.status==='ok'&&!listing.stale:status.phase==='ready')&&!list.length,el=>el.child(div().p(10).text_size(12).text_color(t.dim).child(q?'No matching features.':'Start a feature from + or a conversation.'))));
  }
  changeFeatureStatus(space,row,authority,listing,cx) {
    if(this.closed||!selectedFeatureSpace(space)||this.featureActions.has(row.id))return;
    if(!space.machine&&!featureRowCurrent(row,authority))return;
    this.featureActions.add(row.id);
    cx.spawn(async cx=>{
      try{
        const status=row.status==='completed'?'active':'completed';
        if(space.machine)queueNativeFeature({type:'status',scope:listing?.scope,id:row.id,status});
        else{
          await verifyFeatureRow(row,authority);
          if(this.closed||!featureRowCurrent(row,authority))return;
          await workspaceCall('feature-update',{id:row.id,space:row.space,status});
          requestFeatureList(false);
        }
        this.featureError=null;
      }catch(e){this.featureError={space:space.id,text:plainError(e)};}
      finally{this.featureActions.delete(row.id);if(!this.closed)cx.notify();}
    });
  }
  draw(cx) {
    if (this.section === "features") return this.features(cx);
    const t = theme(), q = (this.search.value() ?? "").trim().toLowerCase();
    const space = spaces().find(s => s.active), scope = this.scope, current = sameRenderedScope(scope, space), token = current ? this.lane?.authority() : null;
    const rows = current ? this.rows : [];
    const status = readStatus(current ? this.lane : null, "Sessions", this.space?.id === space?.id ? this.scopeError : null);
    const detail = refreshDetail("sidebar-sessions-read", [status], t);
    const refresh = (_e, cx) => { cx.stop_propagation(); this.sync(cx, true); };
    const filtered = rows.filter(r => (this.filter === "all" || !r.terminal) && (!q || `${r.title} ${r.tabTitle ?? ""} ${r.account} ${r.cwd}`.toLowerCase().includes(q)));
    const list = filtered.slice(0, 100), muted = text => div().text_size(11).text_color(t.dim).child(text);
    if (this.width < 160) return v_flex().size_full().items_center().pt(8)
      .child(button("sessions-rail", "◷", { kind: "plain", onClick: () => this.open(null, scope, space) }))
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); });
    return v_flex().id("sessions-sidebar").size_full().min_h(0).overflow_hidden().text_color(t.foreground)
      .on_size_change((size, cx) => { if (size.width !== this.width) { this.width = size.width; cx.notify(); } })
      .child(v_flex().flex_none().p(10).gap(8)
        .child(h_flex().items_center().gap(8)
          .child(segmented("workspace-history-tabs", [["features","Features"],["sessions","Sessions"]], this.section, (section,_e,cx)=>this.chooseSection(section,cx)))
          .child(div().flex_1())
          .child(button("sidebar-sessions-open", "Open…", { kind: "plain", onClick: () => this.open(null, scope, space) }))
          .child(refreshButton("sidebar-sessions-refresh", "Refresh sessions", t, refresh, refreshKey(refresh))))
        .child(div().truncate().text_size(11).text_color(t.dim).child(space?.name ?? "This space"))
        .child(Input.new(this.search).w_full().text_size(12))
        .child(segmented("sidebar-sessions-filter", [["closed", "Closed"], ["all", "All"]], this.filter, (id, _e, cx) => { this.filter = id; cx.notify(); })))
      .when(!!detail, el => el.child(detail))
      .child(v_flex().id("sidebar-session-list").flex_1().min_h(0).overflow_y_scroll().px(6).pb(8).gap(3)
        .children(list.map(row => v_flex().id(`sidebar-session-${row.key}`).p(9).gap(5).rounded(7)
          .when(!!token, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.resume(row, token, cx)))
          .child(div().truncate().font_medium().text_size(12).child(row.title))
          .child(h_flex().gap(6).child(muted(row.account)).when(Boolean(row.terminal), el => el.child(muted("Open"))))
          .child(muted(stamp(row.updated)))))
        .when(current && this.lane?.phase === "ready" && !list.length, el => el.child(div().p(8).child(muted(q ? "No matching conversations." : this.filter === "closed" ? "No closed conversations. Try All." : "No saved conversations yet."))))
        .when(filtered.length > list.length, el => el.child(div().p(8).child(muted("Search to narrow the list.")))));
  }
}
