import { expect, test } from "bun:test";
import { fit, reqReason, reportReason } from "./needs.js";

// The accepted display semantics: ECMAScript whitespace, UTF-16 width, word
// boundary and punctuation removal only when clipped.
function original(text, n = 40) {
  const s = String(text ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (s.length <= n) return s;
  let cut = s.slice(0, n - 1);
  if (cut.includes(" ") && s[n - 1] !== " ") cut = cut.slice(0, cut.lastIndexOf(" "));
  return cut.replace(/[ ,;:.-]+$/, "") + "…";
}
test("fit agrees with prior display for short text, Unicode, punctuation and arbitrary positive widths", () => {
  const samples = [null, undefined, 0, false, "", "  ", "a", "a  b ;  cd- ef.",
    "  a\t b\n\r c  ", "hello world!", "a-b.c,;: x", "😀😀 😺 café\u00a0日本語\u3000e\u0301",
    "\ufeff\u2028\u2029\u2000\u2003\u1680\u202f\u205f hello\v\f  world", "a\u200bb",
    "a".repeat(190), "word ".repeat(100), "a \ud800 b \udc00"];
  let state = 9217;
  const alphabet = ["a", "B", " ", "\t", "-", ",", ".", "😀", "界", "\u00a0", ";"];
  for (let i = 0; i < 200; i++) {
    let s = "";
    for (let j = 0; j < i; j++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      s += alphabet[state % alphabet.length];
    }
    samples.push(s);
  }
  for (const s of samples) for (const n of [1, 2, 3, 4, 5, 5.5, 11, 39, 40, 41, 73, 100, 1000, Infinity]) {
    expect(fit(s, n)).toBe(original(s, n));
    expect(fit(s, n).length).toBeLessThanOrEqual(n);
  }
  expect(fit("abc", 0)).toBe("");
  expect(fit("abc", -3)).toBe("");
});
test("a huge status only uses its needed normalized prefix; whitespace-only tails still matter", () => {
  const spaces = "\t\u00a0 ".repeat(300_000);
  const words = "a very long status: " + "payload ".repeat(250_000);
  const token = "x".repeat(2_000_000);
  for (const s of [words, token, spaces, spaces + "short", "exact words" + spaces,
    "exact words" + spaces + "x", "before" + spaces + "after" + token]) {
    for (const n of [1, 11, 40, 53]) expect(fit(s, n)).toBe(original(s, n));
  }
  expect(reqReason({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question: words }] } })).toBe(original(words));
  expect(reportReason("approve Bash: " + words)).toBe(original("Run: " + words));
});
test("fit never uses a full-input split or replacement on the unreachable tail", () => {
  const text = "word ".repeat(500_000);
  const split = String.prototype.split, replace = String.prototype.replace;
  try {
    String.prototype.split = function (...args) {
      if (String(this).length > 1024) throw Error("Full-input split in fit");
      return split.apply(this, args);
    };
    String.prototype.replace = function (...args) {
      if (String(this).length > 1024) throw Error("Full-input replace in fit");
      return replace.apply(this, args);
    };
    expect(fit(text, 40)).toBe("word word word word word word word word…");
  } finally { String.prototype.split = split; String.prototype.replace = replace; }
});

test("tool report reason preserves the old parser, including multiline rejection and colon backtracking", () => {
  const old = msg => {
    const m = /^approve\s+(\S+?):\s*(.+)$/i.exec(String(msg ?? "").trim());
    return m ? original(m[1] === "Bash" ? `Run: ${m[2]}` : m[1] === "WebFetch" ? `Fetch ${m[2]}` : `${m[1]} ${m[2]}`) : null;
  };
  const cases = [null, "", "approve", "APPROVE Bash: ls", "approve : x", "approve :: x", "approve Foo:bar:baz",
    "approve Foo:bar:\n X", "approve Foo:bar\n X", "approve Foo:bar:\n X\n Y", "approve Bash: \r\n  go ",
    "approve WebFetch: https://example.invalid", "approve Bash: \u2028x", "approve Bash: x\u2029y", "approve Bash: \u202f",
    "approve " + "Tool".repeat(30_000) + ": x", "approve Bash: " + "cmd ".repeat(200_000),
    "approve Bash: " + "cmd ".repeat(200_000) + "\nsecond line", "\u3000APPROVE\tBash:\n" + " ".repeat(200_000) + "x"];
  for (const tool of ["X", ":", ":X", "X:", "A:B:", "Bash", "WebFetch"]) {
    for (const sep of ["", " ", "\n", "\u00a0", "\r\n"]) {
      for (const body of ["", "x", ":x", "x:y", "x\ny", "x\r\ny", "x\u2028y", "x\t", "   "])
        cases.push(`approve ${tool}:${sep}${body}`);
    }
  }
  for (const msg of cases) expect(reportReason(msg)).toBe(old(msg));
});
