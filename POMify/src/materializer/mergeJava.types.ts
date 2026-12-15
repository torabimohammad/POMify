// src/materializer/mergeJava.types.ts
// Classes inside a Java file: the main class, and the other types in the file (inner classes, helper classes).
// The merge reads methods and fields with regular expressions over the whole text. Without this, the constructor and the
// methods of an inner class were copied into the outer class, which does not compile (run 09: NewContentPage.ContentRow).
import { blankComments, matchBracket } from "../intent/javaText.js";

export interface TypeBlock {
  name: string;
  start: number; // first character of the declaration (with annotations and modifiers)
  open: number; // the "{"
  end: number; // after the closing "}"
  depth: number; // 0 = top level, 1 = directly inside a top-level class, 2+ = deeper (e.g. inside a method)
  isPublic: boolean;
}

// Same length as the source: comments and string contents are blanked.
function codeOnly(src: string): string {
  return blankComments(src).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (s) => `${s[0]}${" ".repeat(Math.max(0, s.length - 2))}${s[0]}`);
}

export function readTypes(src: string): TypeBlock[] {
  const code = codeOnly(src);
  const out: TypeBlock[] = [];
  let depth = 0;
  let at = 0;
  for (const m of code.matchAll(/(?<![.\w])(?:class|interface|enum|record)\s+([A-Za-z_]\w*)[^{};=]*\{/g)) {
    const open = m.index! + m[0].length - 1;
    for (; at < open; at++) {
      if (code[at] === "{") {depth++;}
      else if (code[at] === "}") {depth--;}
    }
    const close = matchBracket(code, open);
    if (close < 0) {continue;}
    let start = m.index!;
    while (start > 0 && !";{}".includes(code[start - 1])) {start--;}
    while (/\s/.test(code[start])) {start++;}
    out.push({ name: m[1], start, open, end: close + 1, depth, isPublic: /\bpublic\b/.test(code.slice(start, m.index!)) });
  }
  return out;
}

// The main class of the file: the one with this name, else the public one, else the first one.
export function mainType(types: TypeBlock[], name?: string | null): TypeBlock | undefined {
  const top = types.filter((t) => t.depth === 0);
  return top.find((t) => t.name === name) ?? top.find((t) => t.isPublic) ?? top[0];
}

// The other types next to or directly inside the main class.
export function sideTypes(types: TypeBlock[], main: TypeBlock | undefined): TypeBlock[] {
  return types.filter((t) => t !== main && (t.depth === 0 || (t.depth === 1 && !!main && t.start > main.open && t.end < main.end)));
}

// The source with all types except the main class blanked (same length, same lines).
export function onlyMainClass(src: string, name?: string | null): string {
  const types = readTypes(src);
  const main = mainType(types, name);
  let out = src;
  for (const t of types) {
    if (t === main) {continue;}
    out = out.slice(0, t.start) + src.slice(t.start, t.end).replace(/[^\r\n]/g, " ") + out.slice(t.end);
  }
  return out;
}
