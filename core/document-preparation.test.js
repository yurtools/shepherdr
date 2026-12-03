import { expect, test } from 'bun:test';
import { PREVIEW, EDIT_LIMIT, csvIndexSteps, csvIndexPageSteps, stepPreview, finishPreview, visitCSV, textExcerpt, textExcerptSteps } from './documents.js';
import { highlightSteps, highlightedLines, syntaxTokens, HIGHLIGHT_LANGUAGES } from './syntax.js';

// Force a suspension at every checkpoint, not just at convenient line breaks.
function suspended(work) {
  let steps=0, next;
  do { next=stepPreview(work, Infinity, 1); steps++; } while (!next.done);
  return { data:next.value, steps };
}
const indexOf = (text, delimiter = null, path = 'example.csv') => suspended(csvIndexSteps(text,delimiter,path)).data;
const page = (index, row=0,col=0) => suspended(csvIndexPageSteps(index,row,col)).data;

test('flat snapshot is exact, serializable and reusable across pages and full-cell search', () => {
  // At 256/512-unit checkpoints: CRLF, astral pair, doubled quote and
  // embedded delimiter/newline. Auto uses the first *logical* record.
  const long = 'x'.repeat(253)+'🦀'+'"'+'\r\n;inside';
  const text = '\uFEFF"'+long.replaceAll('"','""')+'";header\r\n'+
    Array.from({length:100},(_,i)=>`${i};"a;${i}";`+'\r\n').join('')+'last;""\r\n\r\n';
  const {data:index,steps}=suspended(csvIndexSteps(text,null,'example.csv'));
  expect(steps).toBeGreaterThan(5);
  expect(index.delimiter).toBe(';');expect(index.total).toBe(103);expect(index.cols).toBe(3);
  expect(index.cells[0]).toBe(long);expect(index.offsets.slice(0,3)).toEqual([0,2,5]);
  const copy=JSON.parse(JSON.stringify(index));
  expect(page(copy).rows[0]).toEqual(['x'.repeat(160)+'…','header']);
  expect(page(copy).clipped).toBe(true);expect(page(copy,40).rows[0]).toEqual(['39','a;39','']);
  expect(page(copy,100).rows).toEqual([['99','a;99',''],['last',''],['']]);
  expect(page(copy,99,1).rows[0]).toEqual(['a;98','']);
  expect(page(copy)).toEqual(page(index));
  expect(indexOf('a,b\tc\n','\t').cells).toEqual(['a,b','c']);
  expect(indexOf('a,b\tc\n',null,'example.tsv').delimiter).toBe('\t');
  expect(indexOf('\uFEFF').total).toBe(0);
  expect(indexOf('""\r\n\n').cells).toEqual(['','']);
  const crab=indexOf('🦀'.repeat(161));expect(page(crab).rows[0][0]).toBe('🦀'.repeat(160)+'…');
});

test('short-record runs and general parser agree across mixed record boundaries', () => {
  for (const delimiter of [',',';','\t']) {
    const text='\uFEFF'+'x'.repeat(255)+'\r\n'+ '\r\n'.repeat(150)+
      Array.from({length:120},(_,i)=>`${i}${delimiter}🦀${delimiter}end${i%3===0?'\r':i%3===1?'\n':'\r\n'}`).join('')+
      ['"a,b"','"two\r\nlines"','""'].join(delimiter)+'\r\n'+`${delimiter}x${delimiter}\n`.repeat(80)+`tail${delimiter}cell`;
    const expected=[];visitCSV(text,delimiter,row=>{expected.push(row);});
    const actual=indexOf(text,delimiter);
    expect(actual.total).toBe(expected.length);
    expect(actual.cells).toEqual(expected.flat());
    expect(actual.offsets.at(-1)).toBe(actual.cells.length);
    for (const row of [0,40,150,300,actual.total-1]) expect(page(actual,row).rows).toEqual(expected.slice(row,row+40).map(cells=>cells.map(cell=>[...cell].length>PREVIEW.cellChars?[...cell].slice(0,PREVIEW.cellChars).join('')+'…':cell)));
  }
});

test('CSV record and edit bounds remain exact across suspended parser steps', () => {
  const cap = PREVIEW.recordBytes;
  expect(indexOf('\uFEFF'+'x'.repeat(cap-5)+'\r\n',',').error).toBeNull();
  expect(indexOf('\uFEFF'+'x'.repeat(cap-4)+'\r\n',',').error).toContain('record exceeds');
  expect(indexOf('🦀'.repeat(cap/4-1)+'\n',',').error).toBeNull();
  expect(indexOf('🦀'.repeat(cap/4)+'\n',',').error).toContain('record exceeds');
  expect(indexOf('a,b\r\n"unterminated',',').error).toBe('Unclosed quoted field');
  expect(indexOf('a,b\r\n"ok"bad',',').error).toBe('Unexpected character after closing quote');
  expect(indexOf('x'.repeat(PREVIEW.editChars+1),',').error).toBe(EDIT_LIMIT);
  expect(indexOf('界\n'.repeat(200000),',').error).toBeNull();
  expect(indexOf('界'.repeat(350000),',').error).toBe(EDIT_LIMIT);
  for(const invalid of ['a\0b','x'.repeat(511)+'\uD800','\uDC00']) expect(indexOf(invalid,',').error).toBe(EDIT_LIMIT);
  const wide=indexOf(','.repeat(cap-1),',');expect(wide.cols).toBe(cap);expect(page(wide,0,cap-2).rows).toEqual([['','']]);
  const escaped='"'+'""'.repeat((cap-2)/2)+'"';
  expect(indexOf(escaped,',').cells).toEqual(['"'.repeat((cap-2)/2)]);
  const many=indexOf('\n'.repeat(PREVIEW.editChars),',');expect(many.total).toBe(PREVIEW.editChars);
  expect(page(many,PREVIEW.editChars-1).rows).toEqual([['']]);
  const dense=indexOf('x\n'.repeat(PREVIEW.editChars/2),',');expect(dense.total).toBe(PREVIEW.editChars/2);expect(page(dense,dense.total-1).rows).toEqual([['x']]);
  let visited=[];visitCSV('ok\n"bad',',',row=>{visited.push(row);return false;});expect(visited).toEqual([['ok']]);
});

// Accepted 091e9feb lexical alternatives, deliberately kept independent of
// the new window scanner. Compare *token boundaries*, not just concatenation.
function referenceSpans(source, lang) {
  const comments = [
    ...(['html','xml','jsx','tsx'].includes(lang)?['<!--[\\s\\S]*?(?:-->|$)']:[]),
    ...(!['bash','python','yaml','json'].includes(lang)?['/\\*[\\s\\S]*?(?:\\*/|$)','//[^\\n]*']:[]),
    ...(lang==='sql'?['--[^\\n]*']:[]),
    ...(['bash','python','yaml','hcl','dockerfile','helm','gotmpl'].includes(lang)?['#[^\\n]*']:[]),
  ];
  const common = /\{\{[\s\S]*?(?:\}\}|$)|(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`)|<\/?[A-Za-z][\w:.-]*|#[0-9a-fA-F]{3,8}\b|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b[A-Za-z_$][\w$-]*\b|[{}()[\];,.<>:=+*/%!&|?~-]/;
  const re=new RegExp([...comments,common.source].join('|'),'g'), out=[];let end=0,m;
  while((m=re.exec(source))) {if(m.index>end)out.push(source.slice(end,m.index));out.push(m[0]);end=re.lastIndex;}
  if(end<source.length)out.push(source.slice(end));return out;
}

test('syntax windows preserve the accepted grammar across multiline and malformed boundaries', () => {
  const pieces=['a','1',' ','\t','\n','\r','"',"'",'`','\\','/','/*','//','*/','--','<!--','-->','{{','}}','<name','-','$','🦀','#fff','1.2e-4'];
  let seed=0x127;const rnd=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const texts=[
    ' '.repeat(511)+'/* across\nline */ const Value = "a\\\"b";\n',
    ' '.repeat(510)+'<!-- across\nline -->',' '.repeat(511)+'{{ across\nline }}',
    '"""first\nsecond"""\n'+"'''unterminated\nbody",'"unterminated // comment\nconst n = 42',
    ' '.repeat(510)+'"\\" escaped\nclosing"; '+ 'A'.repeat(1000)+'-tail',
    '0x'+'a'.repeat(700)+'G; 1.'+'7'.repeat(700)+'e-box; '+ 'A'.repeat(600)+'$---',
    '<'+ 'a'.repeat(800)+':name-4> '+ '1e+'+'2'.repeat(750)+'; '+ '1'.repeat(750)+'a',
  ];
  for(let j=0;j<25;j++){let text='';for(let i=0;i<400;i++)text+=pieces[(rnd()>>>8)%pieces.length];texts.push(text);}
  for(const lang of HIGHLIGHT_LANGUAGES) for(const text of texts)
    expect(syntaxTokens(text,lang).map(x=>x.text)).toEqual(referenceSpans(text,lang));
  for(const [text,lang,kind] of [
    ['/* first\nsecond */','typescript','comment'],['<!-- first\nsecond -->','xml','comment'],
    ['"""first\nsecond"""','python','string'],['{{ first\nsecond }}','helm','keyword'],['`first\nsecond`','typescript','string'],
    ['# first\n# second','bash','comment'],['-- first\n-- second','sql','comment'],
  ]) expect(highlightedLines(text,lang).lines.map(l=>l[0].kind)).toEqual([kind,kind]);
});

test('prepared highlights retain clipping, colors, line numbers and surrogate boundaries', () => {
  const text='/*\tstart\r\n'+ 'a'.repeat(PREVIEW.highlightLineChars-1)+'🦀end\r\nlast */\nconst Value = 42;';
  const {data,steps}=suspended(highlightSteps(text,'typescript'));
  expect(steps).toBeGreaterThan(5);expect(data.limited).toBe(true);expect(data.lines.length).toBe(4);
  expect(data.lines[0]).toEqual([{text:'/*    start',kind:'comment'}]);
  expect(data.lines[1]).toEqual([{text:'a'.repeat(PREVIEW.highlightLineChars-1)+'…',kind:'comment'}]);
  expect(data.lines[2]).toEqual([{text:'last */',kind:'comment'}]);
  expect(data.lines[3].filter(t=>t.kind!=='plain').map(t=>t.kind)).toEqual(['keyword','type','operator','number','operator']);
  expect(data.columns).toBe(PREVIEW.highlightLineChars);
  for(const text of ['a'.repeat(511)+'\r\nrest', 'x\n'.repeat(12001),'x'.repeat(65535)+'🦀','\t'.repeat(65536)]) {
    expect(finishPreview(textExcerptSteps(text,PREVIEW.highlightChars,PREVIEW.highlightLines))).toEqual(textExcerpt(text,PREVIEW.highlightChars,PREVIEW.highlightLines));
    const prepared=finishPreview(highlightSteps(text,'typescript'));expect(prepared.lines.length).toBeLessThanOrEqual(PREVIEW.highlightLines);
    expect(prepared.lines.every(l=>l.reduce((n,t)=>n+t.text.length,0)<=PREVIEW.highlightLineChars+1)).toBe(true);
  }
});
