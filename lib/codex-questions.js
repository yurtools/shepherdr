// Native transport for the local service's Codex async question registry.
// The service owns discovery, session checks and the single delivery claim.
import { localService, localToken } from './local.js';

export class CodexQuestions {
  constructor() {this.value={ready:false,revision:0,rows:[]};this.reading=null;this.epoch=0;this.address=null;}
  snapshot(){return this.value;}
  async call(method,body,cx) {
    const service=await localService(cx),token=await localToken();
    if(!service||!token)throw new Error('The question service is unavailable. Use the original terminal.');
    const request=fetch(`${service.base}/api/codex-questions${method==='GET'&&this.address?'?address='+encodeURIComponent(this.address):''}`,{method,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),...(typeof AbortSignal!=="undefined"&&AbortSignal.timeout?{signal:AbortSignal.timeout(method==='GET'?5000:20000)}:{})});
    const response=await (cx?Promise.race([request,cx.sleep(method==='GET'?5000:20000).then(()=>{throw new Error('The question service did not answer in time. Refresh to check delivery.');})]):request);
    const data=await response.json();
    if(!response.ok||data.error)throw new Error(data.error??'The question service could not complete the request.');
    if(typeof data.ready!=='boolean'||!Number.isInteger(data.revision)||!Array.isArray(data.rows)||data.rows.length>500)
      throw new Error('The question service returned an invalid inventory.');
    return data;
  }
  accept(value) {
    if(value.generation===this.value.generation&&value.revision<this.value.revision)return this.value;
    this.value=value;return this.value;
  }
  refresh(cx,address=this.address) {
    if(address!==this.address){this.address=address;this.value={ready:false,revision:0,rows:[]};this.epoch++;this.reading=null;}
    if(this.reading)return this.reading;
    const epoch=++this.epoch;
    const work=this.call('GET',null,cx).then(value=>{if(epoch===this.epoch)this.accept(value);return this.value;}).catch(()=>{if(epoch===this.epoch)this.value={...this.value,ready:false};return this.value;});
    this.reading=work;work.finally(()=>{if(this.reading===work)this.reading=null;});return work;
  }
  async act(body,cx) {
    const epoch=++this.epoch;
    try {const value=await this.call('POST',{...body,viewAddress:this.address},cx);if(epoch===this.epoch)this.accept(value);return value;}
    catch(error){if(epoch===this.epoch)this.value={...this.value,ready:false};throw error;}
  }
  answer(id,answer,cx,revision){return this.act({op:'answer',id,answer,revision},cx);}
  dismiss(id,cx,revision){return this.act({op:'dismiss',id,revision},cx);}
}
