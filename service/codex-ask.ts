// Codex's own questions (request_user_input) answered from a chat card (SHEP-91): Codex gives no hook for its question
// tool, so the card's answer is pressed on its screen (core/asks.js codexSteps). hc: service/actions.ts's.
import * as AS from "../core/asks.js";
import { sessionOf } from "../core/agents.js";
import { foregroundKind, terminalStamp } from "../core/remote-session.js";
import { projectedCodexRows, legacyQuestionCompatible, normalizeQuestionRequest, legacyQuestionAnswer } from "../core/questions.js";

type Hc = (args: string[]) => Promise<{ code: number; stdout: string }>;
type Request = NonNullable<ReturnType<typeof normalizeQuestionRequest>>;
// This is only a guard for the current service's modal dispatches. The PTY
// itself still owns the picker and its final answer; no uncertain dispatch
// may replay the original sequence of numbered keys.
const claims=new Map<string,string>(),MAX_CLAIMS=512;

export function codexModalRequest(address:string,reader:any,terminal:any,item:any):Request|null {
  const rows=projectedCodexRows(item?.questions);
  const session=sessionOf("codex",reader?.path);
  if(!legacyQuestionCompatible(rows,"codex")||!session||!reader?.historyKey||reader.state!=="ready"||reader.logUnverified||
     reader.kind!=="codex"||reader.pid!==terminal?.foreground?.pid||terminal?.address!==address||
     foregroundKind(terminal)!=="codex"||!terminal.pid||!terminal.created_ms||item?.closed||item?.async||
     typeof item?.id!=="string"||!item.id)return null;
  const requestId="cq:"+item.id;
  const revision=AS.requestHash({requestId,session,address,stamp:terminalStamp(terminal),path:reader.path,history:reader.historyKey,rows});
  return normalizeQuestionRequest({owner:address,session,requestId,revision,mode:"blocking",rows});
}

/** A Codex question card's answer (core/asks.js codexSteps) pressed on its screen, only while that shows the questions
 *  the card was drawn from. "Answer in terminal" presses nothing; "Dismiss" and "Chat about this" are Esc, as in its
 *  own picker. Resolves with what went wrong, or null. */
export async function answerCodex(hc: Hc, addr: string, questions: any[], b: any,
  request?:Request|null,current:()=>boolean|Promise<boolean>=()=>true): Promise<string | null> {
  if(request===null||request&&b.revision!==request.revision||!await current())return "The question changed. Refresh before answering.";
  if (b.terminal === true) return null;
  const exact=request??normalizeQuestionRequest({owner:addr,session:"legacy-screen",requestId:"legacy-modal",revision:"legacy",
    mode:"blocking",rows:projectedCodexRows(questions)});
  if(!exact||!legacyQuestionCompatible(exact.rows,"codex"))return "Answer this question in Terminal.";
  const claim=request?JSON.stringify([request.owner,request.session,request.requestId,request.revision]):null;
  if(claim&&(claims.get(addr)===claim||!claims.has(addr)&&claims.size>=MAX_CLAIMS))return "A reply may already have been delivered. Answer in Terminal.";
  if(claim)claims.set(addr,claim);
  let attempted=false;
  try{
  const screen = await hc(["read", addr]);
  if (screen.code !== 0) return "Its terminal can't be read: answer it there.";
  if (!await current()||!AS.codexOnScreen(screen.stdout, questions)) return "Its screen shows something else now: answer it in the terminal.";
  if (b.dismiss === true || b.talk === true) {
    attempted=true;return (await hc(["keys", addr, "esc"])).code === 0 ? null : "It didn't go through.";
  }
  const checked=legacyQuestionAnswer(exact,b);
  const steps = checked&&AS.codexStepsFor(exact,checked);
  if (!steps) throw new Error(questions.length > 1 ? "Answer every question first." : "Pick an answer first.");
  if(addr.includes("/")&&steps.some(step=>step.paste!==undefined))return "Free text cannot be safely pasted into a blocked remote agent. Answer it in Terminal.";
  for (const step of steps) {
    if(!await current())return "The question changed during delivery. Check the original terminal.";
    attempted=true;
    const r = step.paste !== undefined ? await hc(["send", "--force", addr, step.paste]) : await hc(["keys", addr, ...(step.keys??[])]);
    if (r.code !== 0) return "It didn't go through: answer it in the terminal.";
    await Bun.sleep(150);
  }
  return null;
  }finally{if(claim&&!attempted&&claims.get(addr)===claim)claims.delete(addr);}
}
