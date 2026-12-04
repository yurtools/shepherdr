// Pure, resumable preparation of one complete Changes preview. No host handles
// or I/O: the native caller schedules each successive step with cx.sleep(0).
const spaces = ['    ', '   ', '  ', ' '];
export function untab(text) {
  if (!text.includes('\t')) return text;
  // Match the old /[^\t]*\t/g replacement exactly, including UTF-16 widths,
  // consecutive tabs and the final run. Unlike that regex, scan each run once.
  const runs = text.split('\t');
  for (let i = 0; i < runs.length - 1; i++) runs[i] += spaces[runs[i].length % 4];
  return runs.join('');
}

export const EMPTY_DIFF = Object.freeze({ lines: Object.freeze([]), rows: Object.freeze([]), width: 300 });
const MAX_ROWS = 1501, MAX_LINE = 4000;
// Bound both the number of operations and the incoming UTF-16 bytes (64 KiB).
// Check elapsed time between lines; one line is indivisible, but cap-validated.
const STEP_ROWS = 64, STEP_UNITS = 32768, STEP_MS = 2;

export class DiffPreparation {
  constructor(lines, previous) {
    if (!Array.isArray(lines)) throw Error('Malformed diff');
    if (lines.length > MAX_ROWS) throw Error('Incomplete diff · preview limit reached');
    this.lines = lines;
    this.previous = previous;
    this.changed = !previous || previous.lines.length !== lines.length;
    this.comparing = !this.changed;
    this.index = 0;
    this.rows = [];
    this.width = 300;
    this.old = 0;
    this.next = 0;
    this.result = null;
  }

  row(line) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { this.old = +match[1]; this.next = +match[2]; return { kind: '@', text: line }; }
    const kind = line[0];
    if (kind === '-') return { kind, number: this.old++, text: untab(line.slice(1)) || ' ' };
    if (kind === '+') return { kind, number: this.next++, text: untab(line.slice(1)) || ' ' };
    if (kind === ' ') { this.old++; return { kind, number: this.next++, text: untab(line.slice(1)) || ' ' }; }
    return { kind: '', text: line };
  }

  // Compare full validated line strings until the first difference. An equal read
  // reuses the old immutable presentation (including its exact equality key).
  step(now = () => performance.now()) {
    if (this.result) return true;
    const start = now();
    let rows = 0, units = 0;
    for (;;) {
      if (this.index === this.lines.length) {
        this.result = this.comparing ? this.previous : Object.freeze({
          lines: Object.freeze(this.lines), rows: Object.freeze(this.rows), width: this.width,
        });
        return true;
      }
      const line = this.lines[this.index];
      if (typeof line !== 'string') throw Error('Malformed diff');
      if (line.length > MAX_LINE) throw Error('Incomplete diff · preview limit reached');
      if (rows && (rows >= STEP_ROWS || units + line.length > STEP_UNITS || now() - start >= STEP_MS)) return false;
      if (this.comparing) {
        if (line !== this.previous.lines[this.index]) {
          // Retain the old presentation only on full exact equality. A
          // changed read starts building from the first line (hunk state).
          this.changed = true;
          this.comparing = false;
          this.index = 0;
          rows++;
          units += line.length;
          continue;
        }
      } else {
        const row = this.row(line);
        this.rows.push(Object.freeze(row));
        this.width = Math.max(this.width, (row.text.length + 1) * 7 + 50);
      }
      this.index++;
      rows++;
      units += line.length;
    }
  }
}
