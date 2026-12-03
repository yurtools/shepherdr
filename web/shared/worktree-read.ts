// Web read boundary: intentional size limits are valid; an incomplete/error
// reply is not an empty directory, document, diff or PR.
import { VIEW_WORDS } from '../../core/worktree.js'
export const record = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const str = (x: unknown) => typeof x === 'string'
const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0
const flag = (x: unknown) => x === undefined || typeof x === 'boolean'
const optional = (x: unknown) => x === undefined || str(x)
const url = (x: unknown) => typeof x === 'string' && /^https?:\/\/[^\s]+$/i.test(x)
const pathName = (x: unknown) => typeof x === 'string' && !!x && !x.includes('\0')
const unique = (a: any[], key: string) => new Set(a.map(x => x[key])).size === a.length

export function validWorktree(what: string, x: unknown, path?: string): boolean {
  if (!record(x) || x.error != null || (x.partial !== undefined && x.partial !== false) || (x.complete !== undefined && x.complete !== true) || (x.readSource !== undefined && (typeof x.readSource !== "string" || !x.readSource))) return false
  switch (what) {
    case 'dir': return str(x.root) && !!x.root && Array.isArray(x.entries) && x.entries.length <= 500 && flag(x.limited) &&
      x.entries.every((e: unknown) => record(e) && pathName(e.name) && !e.name.includes('/') && !['.', '..', '.git'].includes(e.name) && typeof e.dir === 'boolean') && unique(x.entries, 'name')
    case 'marks': return record(x.marks) && Object.entries(x.marks).every(([p, m]) => pathName(p) && ['A', 'M', 'D', 'U'].includes(m as string))
    case 'file': return x.path === path && count(x.size) && flag(x.binary) && flag(x.tooBig) && (x.binary === true || str(x.text) && (x.size===0 ? x.text==='' : x.text.length>0 && x.text.length<=x.size) && (x.tooBig===true)===(x.size>400_000))
    case 'patch': return x.path === path && str(x.text) && flag(x.binary) && flag(x.tooBig)
    case 'diff': return str(x.base) && (x.against == null || str(x.against)) && count(x.add) && count(x.del) &&
      Array.isArray(x.files) && x.files.length <= 1000 && x.files.every((f: unknown) => record(f) && pathName(f.path) &&
        ['added', 'modified', 'deleted', 'renamed'].includes(f.status) && count(f.add) && count(f.del) && flag(f.binary)) &&
      unique(x.files, 'path') && x.add === x.files.reduce((n: number, f: any) => n + f.add, 0) && x.del === x.files.reduce((n: number, f: any) => n + f.del, 0)
    case 'pr': {
      if (!x.pr) return [VIEW_WORDS.noPr,VIEW_WORDS.noBranch].includes(x.why) && x.pr === undefined
      const p = x.pr
      return record(p) && count(p.number) && p.number > 0 && str(p.title) && url(p.url) &&
        ['open', 'draft', 'merged', 'closed'].includes(p.state) && optional(p.head) && optional(p.base) &&
        count(p.add) && count(p.del) && count(p.files) && Array.isArray(p.checks) &&
        p.checks.every((c: unknown) => record(c) && str(c.name) && ['pass', 'fail', 'pending', 'skip'].includes(c.state) &&
          (c.url === undefined || url(c.url)) && optional(c.workflow))
    }
    default: return false
  }
}
