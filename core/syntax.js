import { PREVIEW, textExcerptSteps, finishPreview } from './documents.js';

// Small deterministic lexical highlighter for the source pane. It never evaluates source.
// Native editing remains available; this view guarantees colors without host grammar packages.
const COMMON = 'if else for while do switch case default break continue return try catch finally throw throws new class interface enum extends implements import export from as const let var function async await yield public private protected static final void package synchronized abstract native transient volatile instanceof this super true false null undefined nulls not and or in is def lambda with pass raise except elif None True False self async await nonlocal global assert del print echo fi then esac done local source select insert update delete into values create alter drop table join left right inner outer where group order by having limit offset union all distinct set begin end commit rollback grant revoke primary key references constraint index database schema use desc asc exists case when union view procedure declare language returns select case else cast count sum avg string number boolean type namespace readonly keyof infer typealias constructor get module require const resource data variable output provider terraform locals module dynamic provisioner connection depends_on count for_each lifecycle null sensitive default description validation required_version required_providers backend'.split(/\s+/);
const WORDS = new Set(COMMON), MAX_WORD = Math.max(...COMMON.map(word => word.length));
export const HIGHLIGHT_LANGUAGES = new Set(['html','css','javascript','typescript','tsx','jsx','java','sql','bash','xml','json','yaml','gotmpl','helm','python','hcl','dockerfile']);
// Preserve the lexical grammar's order and word boundaries. Long constructs
// are recognized by their opening marker, then closed against the *original*
// text, rather than tokenizing independent chunks or lines.
function grammar(lang) {
 const sql = lang === 'sql', markup = ['html','xml','jsx','tsx'].includes(lang), hash = ['bash','python','yaml','hcl','dockerfile','helm','gotmpl'].includes(lang);
 const comments = [
  ...(markup ? ['<!--'] : []),
  ...(!['bash','python','yaml','json'].includes(lang) ? ['/\\*','//'] : []),
  ...(sql ? ['--'] : []), ...(hash ? ['#'] : []),
 ];
 const common = /\{\{|"""|'''|["'`]|<\/?[A-Za-z][\w:.-]*|#[0-9a-fA-F]{3,8}\b|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b[A-Za-z_$][\w$-]*\b|[{}()[\];,.<>:=+*/%!&|?~-]/;
 // Long candidates are captured before the ordinary alternatives. The
 // overlap covers every short match and its trailing word boundary.
 const long = /(<\/?[A-Za-z][\w:.-]{127}|\b[0-9][\w.+-]{127}|\b[A-Za-z_$][\w$-]{127})/;
 return { sql, markup, hash, re: new RegExp([...comments,long.source,common.source].join('|'),'g') };
}
const propertyAfter = /^\s*:/, callAfter = /^\s*\(/, typeName = /^[A-Z][A-Za-z0-9_]+$/;
function classify(text, source, end, lang, sql, markup, hash, longType) {
  const c=text.charCodeAt(0); let kind='plain';
  if (c===60 && text.startsWith('<!--') || c===47 && (text.startsWith('/*') || text.startsWith('//') && !['bash','python'].includes(lang)) || c===45 && sql && text.startsWith('--') || c===35 && hash) kind='comment';
  else if (c===123 && text.startsWith('{{')) kind='keyword';
  else if (c===34 || c===39 || c===96) kind='string';
  else if (c===60 && markup && text.length>1) kind='keyword';
  else if (digit(c) || lang==='css' && c===35) kind='number';
  else if (lang==='css' && (alpha(c)||c===95||c===45) && propertyAfter.test(source.slice(end,end+30))) kind='keyword';
  else if (text.length<=MAX_WORD && (WORDS.has(sql || lang==='dockerfile' ? text.toLowerCase() : text) || lang==='dockerfile' && WORDS.has(text))) kind='keyword';
  else if ((alpha(c)||c===95||c===36) && callAfter.test(source.slice(end,end+30))) kind='function';
  else if (c>=65 && c<=90 && (longType ?? typeName.test(text))) kind='type';
  else if (text.length===1 && '{}()[];,.<>:=+*/%!&|?~-'.includes(text)) kind='operator';
  return kind;
}
// Pre-index unescaped closing quotes only when the first ordinary string is
// encountered. The old regex requires a closing quote (unlike triple quotes
// and block comments). A failed opening must stay plain and allow later tokens.
// Indexing avoids repeatedly scanning an unterminated escaped string.
const WINDOW = 512, LONG_TOKEN = 128, OVERLAP = LONG_TOKEN + 3;
function* closingQuotes(source) {
 const positions = {'"': [], "'": [], '`': []}, re = /\\[\s\S]|["'`]/g;
 for (let at=0; at<source.length;) {
  const limit=Math.min(source.length,at+WINDOW), window=source.slice(at,limit+1);
  re.lastIndex=0; let m, next=limit;
  while ((m=re.exec(window)) && at+m.index<limit) {
   if (m[0].length===1) positions[m[0]].push(at+m.index);
   next=Math.max(next,at+re.lastIndex); // keep an escape crossing the window intact
   yield;
  }
  at=next; yield;
 }
 return positions;
}
const digit = c => c>=48 && c<=57;
const alpha = c => c>=65 && c<=90 || c>=97 && c<=122;
const word = c => alpha(c) || digit(c) || c===95;
const hex = c => digit(c) || c>=65 && c<=70 || c>=97 && c<=102;
function* runEnd(source, start, accepts) {
 let i=start;
 while (i<source.length && accepts(source.charCodeAt(i))) {
  i++; if ((i-start)%256===0) yield;
 }
 return i;
}
// Only exceptionally long candidates need this resumable equivalent of the
// short regex. Preserve its greedy alternatives and trailing ASCII word
// boundary (including fallback from an incomplete exponent/fraction).
function* longEnd(source, start) {
 const c=source.charCodeAt(start);
 if (c===60) {
  const name=start+(source[start+1]==='/'?2:1);
  return yield* runEnd(source,name+1,n=>word(n)||n===58||n===46||n===45);
 }
 if (digit(c)) {
  if (source.startsWith('0x',start)) {
   const end=yield* runEnd(source,start+2,hex);
   if (end>start+2 && !word(source.charCodeAt(end))) return end;
  }
  const integer=yield* runEnd(source,start,digit);
  let best=word(source.charCodeAt(integer))?0:integer, at=integer;
  if (source[at]==='.' && digit(source.charCodeAt(at+1))) {
   at=yield* runEnd(source,at+1,digit);
   if (!word(source.charCodeAt(at))) best=at;
  }
  if (source[at]==='e'||source[at]==='E') {
   const begin=at+(['+','-'].includes(source[at+1])?2:1);
   const end=yield* runEnd(source,begin,digit);
   if (end>begin && !word(source.charCodeAt(end))) best=end;
  }
  return best;
 }
 const end=yield* runEnd(source,start+1,n=>word(n)||n===36||n===45);
 let stop=end;
 while (stop>start && !word(source.charCodeAt(stop-1))) { stop--; if ((end-stop)%256===0) yield; }
 return stop>start?stop:0;
}
function* tokenSteps(source, lang) {
 const {sql,markup,hash,re}=grammar(lang);
 // Search a small window with one leading unit of word-boundary context
 // and enough lookahead for every short alternative. Long candidates carry
 // their scanner state across yields instead of running a huge regex.
 let end=0, pos=0, base=0, limit=0, window='', quotes, cursors={'"':0,"'":0,'`':0};
 // The consumer completes this run before advancing the generator. Reuse one
 // transient token; only syntaxTokens' full-token compatibility API copies it.
 const token={text:'',kind:'plain'};
 const emit=(text,kind)=>{token.text=text;token.kind=kind;return token;};
 while (pos<source.length) {
  if (pos>=limit) {
   base=Math.max(0,pos-1);limit=Math.min(source.length,pos+WINDOW);window=source.slice(base,limit+OVERLAP);
  }
  re.lastIndex=pos-base;
  const m=re.exec(window);
  if (!m || base+m.index>=limit) { pos=limit;yield;continue; }
  const start=base+m.index, possibleLong=Boolean(m[1]);
  let stop=base+re.lastIndex, marker=m[0];
  if (possibleLong) {
   stop=yield* longEnd(source,start);
   if (!stop) { pos=start+1;yield;continue; }
   marker=null;
  }
  if (marker==='<!--' || marker==='/*' || marker==='{{' || marker==='"""' || marker==="\x27\x27\x27") {
   const closing=marker==='<!--'?'-->':marker==='/*'?'*/':marker==='{{'?'}}':marker;
   const found=source.indexOf(closing,stop);
   stop=found<0?source.length:found+closing.length;
  } else if (marker==='//' || marker==='--' || marker==='#' && hash) {
   const found=source.indexOf('\n',stop);stop=found<0?source.length:found;
  } else if (marker==='"' || marker==="'" || marker==='`') {
   quotes ??= yield* closingQuotes(source);
   const positions=quotes[marker];let i=cursors[marker];
   while (i<positions.length && positions[i]<=start) { i++;yield; }
   cursors[marker]=i;
   if (i===positions.length) { pos=start+1;yield;continue; }
   stop=positions[i]+1;
  }
  pos=stop;
  if (start>end) yield emit(source.slice(end,start),'plain');
  // A short regex match is already the exact token string. Avoid copying it
  // out of the original buffer a second time.
  const text=marker!==null && stop===start+marker.length ? marker : source.slice(start,stop);
  let longType;
  if (possibleLong && text.length>LONG_TOKEN) {
   longType=/^[A-Z]/.test(text);
   if (longType) for (let i=1;i<text.length;i+=WINDOW) {
    if (!/^[A-Za-z0-9_]+$/.test(text.slice(i,i+WINDOW))) {longType=false;break;}
    yield;
   }
  }
  yield emit(text,classify(text,source,stop,lang,sql,markup,hash,longType));
  end=stop;
 }
 if(end<source.length)yield emit(source.slice(end),'plain');
}
export function syntaxTokens(source, lang) {
 const out=[];
 for (const token of tokenSteps(source,lang)) if (token) out.push({text:token.text,kind:token.kind});
 return out;
}

// Build and clip individual displayed runs before publication. Even a single
// multiline token can be very large; emit a checkpoint for every line, and
// never expand tabs on the invisible tail of a minified line.
function* lineSteps(text, lang, limit, lineChars = Infinity, packed = false) {
 const lines=[[]]; let limited=false, columns=80, width=0, clipped=false, offset=0;
 const lastNewline=text.lastIndexOf('\n');
 for (const token of tokenSteps(text,lang)) {
  if (!token) { yield; continue; }
  let start=0;
  for (;;) {
   const nl=token.text.indexOf('\n',start), end=nl<0?token.text.length:nl;
   if (end>start && !clipped) {
    const remaining=lineChars-width;
    // A prefix of remaining+1 units is enough to tell whether tab-expanded
    // text will overflow. Include a possible trailing CR when trimming.
    const cap=Math.min(end,start+remaining+1);
    let part=start===0 && cap===token.text.length ? token.text : token.text.slice(start,cap);
    if (part.includes('\t')) part=part.replace(/\t/g,'    ');
    if (cap===end && part.endsWith('\r')) part=part.slice(0,-1);
    if (part.length>remaining || cap<end) {
     let cut=remaining;
     if(cut>0 && /[\uD800-\uDBFF]/.test(part[cut-1]))cut--;
     part=part.slice(0,cut)+'…';clipped=true;limited=true;
    }
    // Retain pairs of strings for the native view instead of one JS object
    // per token. A full excerpt may have tens of thousands of runs, and a
    // foreground GC cycle over that object graph can exceed the slice budget.
    const line=lines[lines.length-1];
    if (packed) line.push(token.kind,part);
    else line.push({kind:token.kind,text:part});
    width+=part.length;
   }
   if(nl<0) {
    if (clipped && offset+end>lastNewline) return {lines,limited:true,columns:Math.max(columns,width)};
    break;
   }
   columns=Math.max(columns,width);
   if(lines.length>=limit)return {lines,limited:true,columns};
   lines.push([]);width=0;clipped=false;start=nl+1;yield;
  }
  offset+=token.text.length;yield;
 }
 return {lines,limited,columns:Math.max(columns,width)};
}
export function highlightedLines(text, lang, limit=12000) {
 const {lines,limited}=finishPreview(lineSteps(text,lang,limit));
 return {lines,limited};
}
export function* highlightSteps(text, lang) {
 const excerpt=yield* textExcerptSteps(text,PREVIEW.highlightChars,PREVIEW.highlightLines);
 const data=yield* lineSteps(excerpt.text,lang,PREVIEW.highlightLines,PREVIEW.highlightLineChars,true);
 data.limited ||= excerpt.limited;
 return data;
}
