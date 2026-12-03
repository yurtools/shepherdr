// Pure document rules shared by the native file tree, document pane and tests.
// The native host's guarded text API has a 1 MiB read limit. Keep full-buffer
// editing separate from file browsing. The same policy is sent to the Python
// reader on local/remote machines; there is no second set of disk limits.
export const PREVIEW = Object.freeze({
  editChars: 400000, editBytes: 1024 * 1024,
  sourceBytes: 32 * 1024,
  markdownChars: 32 * 1024, markdownLines: 500,
  highlightChars: 64 * 1024, highlightLines: 12000, highlightLineChars: 2048,
  csvBytes: 32 * 1024 * 1024, csvRows: 2000000, indexStride: 1024,
  recordBytes: 256 * 1024, pageRows: 40, pageCols: 16, cellChars: 160,
  timeout: 20000,
});
export const MAX_TEXT = PREVIEW.editChars;
// The native JS runtime need not provide Intl locale grouping.
export const formatCount = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const formatFileSize = bytes => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MiB (${formatCount(bytes)} bytes)` : `${formatCount(bytes)} bytes`;
export const EDIT_LIMIT = `Full-buffer editing is limited to ${formatCount(MAX_TEXT)} characters (UTF-16 units) and 1 MiB of UTF-8. Larger files have read-only previews.`;
export const TABLE_LIMIT = `Table preview supports UTF-8 files up to ${PREVIEW.csvBytes / 1024 / 1024} MiB and ${formatCount(PREVIEW.csvRows)} records. Source remains available.`;
export const SOURCE_CHANGED = 'File changed on disk. Reload preview.';
export function utf8Bytes(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes++;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const n = text.charCodeAt(++i);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return Infinity;
      bytes += 4;
    } else if (c >= 0xdc00 && c <= 0xdfff) return Infinity;
    else bytes += 3;
  }
  return bytes;
}
export function canEdit(text) {
  return typeof text === 'string' && text.length <= PREVIEW.editChars && !text.includes('\0') && utf8Bytes(text) <= PREVIEW.editBytes;
}
export function textExcerpt(text, chars, lines) {
  let end = Math.min(text.length, chars), count = 0;
  const breaks = /\r\n|[\r\n]/g;
  let match;
  const prefix = text.slice(0, end);
  while ((match = breaks.exec(prefix))) {
    if (++count >= lines) { end = match.index; break; }
  }
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]) && end < text.length) end--;
  return { text: text.slice(0, end), limited: end < text.length };
}
// Highlight preparation also bounds the newline search, including a CRLF
// crossing a checkpoint. Keep the Markdown excerpt's existing synchronous path.
export function* textExcerptSteps(text, chars, lines) {
  let end = Math.min(text.length, chars), count = 0;
  const breaks = /\r\n|[\r\n]/g;
  for (let at = 0; at < end;) {
    let limit = Math.min(at + 512, end);
    if (limit < end && text[limit-1] === '\r' && text[limit] === '\n') limit++;
    const part = text.slice(at, limit); breaks.lastIndex = 0;
    let match;
    while ((match = breaks.exec(part))) {
      if (++count >= lines) { end = at + match.index; break; }
      if (count % 128 === 0) yield;
    }
    at = limit; yield;
  }
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end-1]) && end < text.length) end--;
  return { text: text.slice(0,end), limited: end < text.length };
}
export const markdownExcerpt = text => textExcerpt(text, PREVIEW.markdownChars, PREVIEW.markdownLines);
export function language(path) {
  const name = path.split(/[\\/]/).pop().toLowerCase(), ext = name.split('.').pop();
  if (/^(dockerfile|containerfile)(\.|$)/.test(name)) return 'dockerfile';
  if (/^(\.bashrc|\.bash_profile|\.profile)$/.test(name)) return 'bash';
  return ({ sh: 'bash', bash: 'bash', zsh: 'bash', java: 'java', md: 'markdown', markdown: 'markdown',
    yml: 'yaml', yaml: 'yaml', tpl: 'gotmpl', gotmpl: 'gotmpl', ts: 'typescript', tsx: 'tsx', jsx: 'jsx',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', mts: 'typescript', cts: 'typescript', html: 'html', htm: 'html', css: 'css', scss: 'css', xml: 'xml', xsd: 'xml', xsl: 'xml', svg: 'xml', sql: 'sql', tf: 'hcl', tfvars: 'hcl', hcl: 'hcl', json: 'json', py: 'python', rs: 'rust', jsonc: 'json', txt: 'text', csv: 'text', tsv: 'text' })[ext] ?? ext;
}
export function documentKind(path) {
  if (/\.pdf$/i.test(path)) return 'pdf';
  if (/\.(png|jpe?g|gif|webp|bmp|tiff?|ico|heic|avif)$/i.test(path)) return 'image';
  if (/\.(docx|doc)$/i.test(path)) return 'docx';
  if (/\.(xlsx|xlsm|xltx|xls|xlsb)$/i.test(path)) return 'excel';
  return /\.(md|markdown)$/i.test(path) ? 'markdown' : /\.(csv|tsv)$/i.test(path) ? 'csv' : 'text';
}
export function fileLocation(space, roots = {}) {
  return { cwd: roots[space?.id] || space?.folder || null, on: space?.machine ?? null, space: space?.id ?? null };
}
export function saveState(doc, disk) {
  if (disk === doc.saved) return doc.text === doc.saved ? 'clean' : 'dirty';
  return doc.text === doc.saved ? 'reload' : 'conflict';
}
function* delimiterSteps(text, path = '') {
  if (/\.tsv$/i.test(path)) return '\t';
  let quote = false, fieldStart = true; const count = { ',': 0, ';': 0, '\t': 0 };
  // The first *logical* record may itself contain quoted newlines.
  let batch = 0;
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < Math.min(text.length, PREVIEW.recordBytes); i++) {
    if (++batch >= 256) { batch = 0; yield; }
    const c = text[i];
    if (quote) {
      if (c === '"' && text[i + 1] === '"') i++;
      else if (c === '"') quote = false;
    } else if (c === '"' && fieldStart) { quote = true; fieldStart = false; }
    else if (c === '\r' || c === '\n') break;
    else if (c in count) { count[c]++; fieldStart = true; }
    else fieldStart = false;
  }
  return Object.keys(count).sort((a, b) => count[b] - count[a])[0];
}

export function delimiterFor(text, path = '') { return finishPreview(delimiterSteps(text, path)); }

// Cooperative work is still on the native foreground VM. Each iterator does
// bounded work between yields; a caller runs one short slice per host wake.
// A step count also bounds work on hosts with coarse clocks.
export function stepPreview(work, budget = 2, maxSteps = 256) {
  const end = performance.now() + budget;
  let next;
  for (let i = 0; i < maxSteps; i++) {
    next = work.next();
    if (next.done || performance.now() >= end) break;
  }
  return next;
}
export function finishPreview(work) {
  let next;
  do { next = work.next(); } while (!next.done);
  return next.value;
}

function* editableSteps(text) {
  if (typeof text !== 'string' || text.length > PREVIEW.editChars) return false;
  let bytes = 0;
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + 512, text.length);
    // Do not split a UTF-16 pair at the work boundary, nor hide an unpaired one.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end++;
    const part = text.slice(i, end);
    bytes += utf8Bytes(part);
    if (part.includes('\0') || bytes > PREVIEW.editBytes) return false;
    i = end; yield;
  }
  return true;
}

// One resumable parser for both indexed buffers and the compatibility visitor.
// A yield can occur inside a quoted record, never inside an escaped quote,
// CRLF or surrogate pair. Record sizes include BOM and the record terminator.
function* csvRecords(text, delimiter, emitCell, emitRecord, emitSimple) {
  const parts = [], groups = [];
  let from = 0, quote = false, afterQuote = false, started = false;
  let bytes = text.startsWith('\uFEFF') ? 3 : 0, i = bytes ? 1 : 0, batch = 0;
  const lineBreak = /\r\n|[\r\n]/, blank = /^[\r\n]+$/, simple = emitSimple && [',',';','\t'].includes(delimiter);
  from = i;
  const tooLong = () => Error(`CSV record exceeds ${PREVIEW.recordBytes / 1024} KiB. Use Source or open the original.`);
  const append = value => {
    parts.push(value);
    // Lots of doubled quotes must not leave one huge join at field end.
    if (parts.length === 128) { groups.push(parts.join('')); parts.length = 0; }
  };
  const field = end => {
    if (!parts.length && !groups.length) emitCell(text.slice(from, end));
    else {
      if (end > from) append(text.slice(from, end));
      const tail = parts.length === 1 ? parts[0] : parts.join('');
      if (groups.length) { groups.push(tail); emitCell(groups.join('')); }
      else emitCell(tail);
    }
    parts.length = groups.length = 0; afterQuote = false;
  };
  while (i < text.length) {
    if (++batch >= 256) { batch = 0; yield; }
    const c = text[i];
    // A bounded run of complete, short records without quotes can use the
    // native string primitives. This avoids per-character/per-field dispatch
    // for dense tiny records. The buffer was already validated; even with
    // UTF-8 expansion and BOM, these short records fit the record-byte cap.
    if (simple && !started && c !== '"') {
      let limit = Math.min(i + 256, text.length);
      if (limit < text.length && text[limit-1] === '\r' && text[limit] === '\n') limit++;
      const chunk = text.slice(i,limit), quoteAt = chunk.indexOf('"');
      const prefix = quoteAt < 0 ? chunk : chunk.slice(0,quoteAt);
      const last = Math.max(prefix.lastIndexOf('\r'),prefix.lastIndexOf('\n'));
      if (last >= 0) {
        const complete = prefix.slice(0,last+1);
        if (blank.test(complete)) {
          const count = complete.length - (complete.match(/\r\n/g)?.length ?? 0);
          if (emitSimple(count,false) === false) return;
        } else {
          const records = complete.split(lineBreak); records.pop();
          if (emitSimple(records,complete.includes(delimiter)) === false) return;
        }
        i += last+1; from = i; bytes = 0; batch = 0; yield; continue;
      }
    }
    const code = text.charCodeAt(i), astral = code >= 0xd800 && code <= 0xdbff;
    let width = 1;
    if (astral) {
      const low = text.charCodeAt(i + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) throw tooLong();
      width = 2;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw tooLong();
    bytes += width === 2 ? 4 : code < 128 ? 1 : code < 2048 ? 2 : 3;
    started = true;
    if (quote) {
      if (c === '"' && text[i + 1] === '"') {
        // Retain one of the doubled quotes; defer the concatenation to field end.
        append(text.slice(from, i + 1)); from = i + 2; width = 2; bytes++;
      } else if (c === '"') {
        append(text.slice(from, i)); from = i + 1; quote = false; afterQuote = true;
      }
    } else if (c === delimiter) { field(i); from = i + 1; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') { width = 2; bytes++; }
      if (bytes > PREVIEW.recordBytes) throw tooLong();
      field(i); if (emitRecord() === false) return; started = false; bytes = 0; from = i + width;
    } else if (afterQuote) throw Error('Unexpected character after closing quote');
    else if (c === '"' && i === from && !parts.length && !groups.length) { quote = true; from = i + 1; }
    if (bytes > PREVIEW.recordBytes) throw tooLong();
    i += width;
  }
  if (quote) throw Error('Unclosed quoted field');
  if (started) { field(i); emitRecord(); }
}
export function visitCSV(text, delimiter, visit) {
  let row = [];
  finishPreview(csvRecords(text, delimiter, cell => row.push(cell), () => { const more = visit(row); row = []; return more; }));
}

// An exact-buffer snapshot of decoded records (including full, unclipped cell
// values for Find). Flat cells and record offsets avoid hundreds of thousands
// of per-row objects for tiny records. Bounded by editChars/editBytes; no I/O.
// A page or search never needs to parse the original buffer again.
export function* csvIndexSteps(text, override = null, path = '') {
  const delimiter = override ?? (typeof text === 'string' ? yield* delimiterSteps(text, path) : ',');
  const index = { delimiter, cells: [], offsets: [0], total: 0, cols: 0, limited: false, error: null };
  if (!(yield* editableSteps(text))) { index.error = EDIT_LIMIT; return index; }
  try {
    yield* csvRecords(text, delimiter, cell => index.cells.push(cell), () => {
      const from = index.offsets[index.total];
      if (index.total >= PREVIEW.csvRows) { index.limited = true; index.cells.length = from; return false; }
      index.total++; index.cols = Math.max(index.cols, index.cells.length - from);
      index.offsets.push(index.cells.length);
    }, (records, hasDelimiter) => {
      const count = typeof records === 'number' ? records : records.length;
      const room = Math.min(count, PREVIEW.csvRows - index.total);
      let cols = index.cols;
      if (!hasDelimiter) {
        let from = index.cells.length;
        for (let j = 0; j < room; j++) { index.cells.push(typeof records === 'number' ? '' : records[j]); index.offsets.push(++from); }
        cols = Math.max(cols,1);
      } else for (let j = 0; j < room; j++) {
        const cells = records[j].split(delimiter);
        for (const cell of cells) index.cells.push(cell);
        cols = Math.max(cols,cells.length); index.offsets.push(index.cells.length);
      }
      index.total += room; index.cols = cols;
      if (room < count) { index.limited = true; return false; }

    });
  } catch (e) { index.error = String(e.message ?? e); index.cells = []; index.offsets = []; }
  return index;
}
export function* csvIndexPageSteps(index, start = 0, col = 0, pageRows = PREVIEW.pageRows, pageCols = PREVIEW.pageCols) {
  const { delimiter, total, cols, limited, error } = index;
  const data = { delimiter, row: start, col, rows: [], total, cols, clipped: false, limited, error };
  if (error) return data;
  for (let i = start; i < Math.min(total, start + pageRows); i++) {
    const from = index.offsets[i], count = index.offsets[i+1] - from, cells = [];
    for (let j = col; j < Math.min(count, col + pageCols); j++) {
      const cell = index.cells[from+j];
      if (cell.length <= PREVIEW.cellChars) cells.push(cell);
      else {
        // Count Unicode codepoints like the disk helper, without expanding
        // every long cell into an array or cutting a surrogate pair.
        let end = 0, count = 0;
        for (const ch of cell) { if (count++ === PREVIEW.cellChars) break; end += ch.length; }
        if (end < cell.length) { data.clipped = true; cells.push(cell.slice(0, end) + '…'); }
        else cells.push(cell);
      }
      yield;
    }
    data.rows.push(cells);
    yield;
  }
  return data;
}
export function csvPage(text, delimiter, start = 0, col = 0, pageRows = PREVIEW.pageRows, pageCols = PREVIEW.pageCols) {
  return finishPreview(csvIndexPageSteps(finishPreview(csvIndexSteps(text, delimiter)), start, col, pageRows, pageCols));
}
// Compatibility for callers/tests that request a bounded leading table.
export function parseCSV(text, delimiter = ',', maxRows = PREVIEW.pageRows, maxCols = PREVIEW.pageCols) {
  const data = csvPage(text, delimiter, 0, 0, maxRows, maxCols);
  return { rows: data.rows, limited: data.limited || data.total > maxRows || data.cols > maxCols || data.clipped, error: data.error };
}
