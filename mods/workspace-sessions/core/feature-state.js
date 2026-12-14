import { runningFeatureAssistant } from './spaces.js';

// Native Herdr exposes status as a word; hc get exposes { app, state }.
export function terminalState(terminal) {
  return typeof terminal?.status === 'string' ? terminal.status
    : terminal?.status?.state ?? terminal?.report?.state ?? null;
}
export function featureActivity(record, terminals) {
  if(record.status==='completed')return {state:'done',label:'Completed',workers:0};
  // Local legacy activity stays local. Scoped linked activity and worker
  // ownership are added only with the next stage's verified owner contract.
  const members=terminals.filter(k=>k.state==='live'&&!String(k.address??'').includes('/')&&
    k.labels?.['herdr.feature']===record.id&&
    (!record.space||!(k.labels['herdr.coordinator.space']||k.labels['herdr.task.space']||k.labels['herdr.space'])||
      (k.labels['herdr.coordinator.space']||k.labels['herdr.task.space']||k.labels['herdr.space'])===record.space));
  const owner=members.find(k=>k.labels?.['herdr.role']==='feature');
  const workers=members.filter(k=>k!==owner&&k.labels?.['herdr.task']);
  const blocked=members.some(k=>terminalState(k)==='blocked');
  const working=members.some(k=>terminalState(k)==='working');
  const active=workers.filter(k=>['working','blocked'].includes(terminalState(k))).length;
  const present=runningFeatureAssistant(owner,record);
  const state=blocked?'blocked':working?'working':terminalState(owner)??(present?'idle':record.session?'paused':'new');
  const label={blocked:'Needs you',working:'Working',done:'Idle',idle:'Idle',paused:'Paused',new:'New'}[state]??state;
  return {state,label:label+(active?` · ${active} worker${active===1?'':'s'}`:''),workers:active};
}
