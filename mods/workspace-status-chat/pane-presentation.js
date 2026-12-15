// Native ephemeral alternate content. Base pane identity remains unchanged.
// Unknown hosts keep the structural-switch behavior; malformed receipts do not
// grant visibility or action authority.
export function panePresentation(pane) {
  const p = pane?.presentation;
  const text=v=>typeof v==='string'&&v.length>0;
  if(p?.version!==1||!Number.isSafeInteger(p.epoch)||p.epoch<0||
    !(p.source===null||text(p.source))||!(p.key===null||text(p.key))||typeof p.visible!=='boolean')return null;
  if(p.key===null)return !p.visible&&p.terminal===null&&p.mod===null?p:null;
  return (text(p.terminal)&&p.mod===null)||(text(p.mod)&&p.terminal===null)?p:null;
}
export function paneMode(pane) {
  const p = panePresentation(pane);
  if (p?.visible && p.key) return p.mod === 'chat' ? 'chat' : p.terminal ? 'terminal' : null;
  return pane?.mod === 'chat' ? 'chat' : pane?.terminal ? 'terminal' : null;
}
export function paneTerminal(pane) {
  const p = panePresentation(pane);
  return p?.visible && p.key ? p.terminal ?? null : pane?.terminal ?? null;
}
// Addresses are verified separately by callers against current terminal owner
// records. An alternate Chat over a native terminal belongs to that base.
export function chatForTerminal(panes, address, labelledPane = null, visibleOnly = true, companions = {}) {
  return panes.filter(p => (!visibleOnly || paneMode(p) === 'chat') &&
    ((p.mod === 'chat' && p.pane === labelledPane) ||
      (panePresentation(p)?.key && panePresentation(p)?.mod === 'chat' &&
        (p.terminal === address || Object.values(companions).some(r=>r.pane===p.pane&&r.tab===p.tab&&r.mode==='terminal'&&r.terminal===address)))));
}
