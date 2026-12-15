// src/suite/screenSplit.ts
// Direction 2, page boundaries: split Page Objects by screen AFTER the model answer (no model call).
//
// Run 08 showed that the model does not follow "one Page Object per screen" from the prompt: it kept 7 big classes
// (the human Bludit suite has 22), closeness to the human design only F1 0.38. So POMify moves the methods itself:
//   1. every Page Object method gets the screen of the elements (locators) it uses (SUITE_MAP screens, made from
//      the original tests; menu links count only when the method uses nothing else);
//   2. each screen has ONE target class: a class with the screen's name, else the class where this screen has the
//      most methods (if it is that class's main screen), else a NEW class with the screen's name;
//   3. a method in another class moves to the target class, with the locator fields it uses (a locator the target
//      already has is reused, not copied); the same method already in the target is merged (no copy);
//   4. calls in the tests (and other Page Objects) are rewritten: `contentPage.addCategory(..)` becomes
//      `categoriesPage.addCategory(..)` with `CategoriesPage categoriesPage = new CategoriesPage(driver);` added
//      after the declaration of `contentPage`;
//   5. a class without methods is deleted when no test needs it any more.
// Safety: methods that call (or are called by) other methods of their class stay, also methods that use an inner class;
// a move that changes the steps of a test is left out, the other moves stay (splitSafely; verifySplit compares the
// Direction 1 traces before and after).

import * as path from "path";
import { blankComments, matchBracket, readClasses, splitTopLevel } from "../intent/javaText.js";
import { normLocator, Project, traceTestClass, valText, type TestTrace } from "../intent/evaluate.js";
import { extractMethodBlocksRobust } from "../materializer/mergeJava.methods.js";
import { mainType, onlyMainClass, readTypes, sideTypes } from "../materializer/mergeJava.types.js";
import { MENU } from "./suiteMap.js";
import { addMissingPageImports } from "./suiteCheck.js";

export interface SrcFile {
  file: string;
  source: string;
}

export interface SplitMove {
  method: string; // name/argc
  from: string;
  to: string;
  screen: string;
  merged: boolean; // the same method was already in the target class (the copy is removed)
}

export interface SplitSkip {
  method: string;
  from: string;
  to: string;
  reason: string;
}

export interface SplitResult {
  files: SrcFile[]; // changed and new files (full text)
  created: string[]; // new class names
  deleted: string[]; // files to delete
  moves: SplitMove[];
  skipped: SplitSkip[];
}

export interface ScreenInfo {
  screenOf: Map<string, string>; // element -> screen key
  names: Map<string, string>; // screen key -> class name
  multi?: Set<string>; // elements used on several screens: they do not decide where a method belongs
  only?: (move: { from: string; method: string; to: string }) => boolean; // allow only these moves (default: all)
}

const BY_KIND: Record<string, string> = {
  id: "id", name: "name", xpath: "xpath", cssSelector: "css", linkText: "linkText",
  partialLinkText: "partialLinkText", className: "className", tagName: "tagName",
};
const RE_BY_CALL = /\bBy\s*\.\s*(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
// a By field, also over several lines: private final By name = By.xpath("...");
const RE_BY_FIELD = /^[ \t]*(?:(?:private|protected|public|static|final)\s+)*By\s+(\w+)\s*=\s*By\s*\.\s*(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*;[ \t]*\r?\n?/gm;

const locOf = (kind: string, raw: string) => (BY_KIND[kind] ? normLocator(BY_KIND[kind], raw.replace(/\\(.)/g, "$1")) : undefined);
const sigOf = (name: string, argc: number) => `${name}/${argc}`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lowerFirst = (s: string) => s[0].toLowerCase() + s.slice(1);

interface LocField {
  name: string;
  loc: string;
  text: string; // raw declaration (with its line end)
}

interface MethodInfo {
  name: string;
  argc: number;
  text: string; // raw text, from the start of its first line to the closing brace
  start: number;
  end: number;
  body: string;
  locs: string[];
  key?: string; // screen key
}

interface PageInfo {
  file: string;
  raw: string;
  name: string;
  pkg: string;
  fields: Map<string, LocField>;
  otherFields: string[]; // names of non-locator fields (driver, wait, ...)
  methods: MethodInfo[];
  innerTypes: string[]; // inner and helper classes in the same file
}

function readPage(f: SrcFile): PageInfo | undefined {
  const code = blankComments(f.source);
  if (/@(Test|ParameterizedTest|RepeatedTest)\b/.test(code)) {return undefined;}
  const cls = readClasses(f.source, f.file)[0];
  if (!cls) {return undefined;}
  const pkg = code.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? "";
  const fields = new Map<string, LocField>();
  for (const m of onlyMainClass(f.source, cls.name).matchAll(RE_BY_FIELD)) {
    const loc = locOf(m[2], m[3]);
    if (loc) {fields.set(m[1], { name: m[1], loc, text: m[0] });}
  }
  const otherFields = cls.fields.filter((x) => !fields.has(x.name) && !x.isStatic).map((x) => x.name);
  const methods: MethodInfo[] = [];
  let from = 0;
  for (const b of extractMethodBlocksRobust(f.source, cls.name)) {
    if (!b.sig) {continue;}
    const start = f.source.indexOf(b.text, from);
    if (start < 0) {continue;}
    const end = start + b.text.length;
    from = end;
    const body = b.text.slice(b.text.indexOf("{"));
    if (/\bstatic\b/.test(b.text.slice(0, b.text.indexOf("{")))) {continue;}
    const locs: string[] = [];
    const found: { at: number; loc: string }[] = [];
    for (const fl of fields.values()) {
      const at = body.search(new RegExp(`\\b${escapeRe(fl.name)}\\b`));
      if (at >= 0) {found.push({ at, loc: fl.loc });}
    }
    for (const m of body.matchAll(RE_BY_CALL)) {
      const loc = locOf(m[1], m[2]);
      if (loc) {found.push({ at: m.index!, loc });}
    }
    for (const x of found.sort((a, b) => a.at - b.at)) {if (!locs.includes(x.loc)) {locs.push(x.loc);}}
    methods.push({ name: b.sig.name, argc: b.sig.paramCount, text: b.text, start, end, body, locs });
  }
  const types = readTypes(f.source);
  const innerTypes = sideTypes(types, mainType(types, cls.name)).map((t) => t.name);
  return { file: f.file, raw: f.source, name: cls.name, pkg, fields, otherFields, methods, innerTypes };
}

// Screen of a method: the screen of most of its elements; menu links count only when there is nothing else.
// Elements that are on several screens (the same Save button id on two forms) do not count.
export function methodScreen(locs: string[], screenOf: Map<string, string>, multi: Set<string> = new Set()): string | undefined {
  const count = new Map<string, number>();
  for (const l of locs) {
    const k = multi.has(l) ? undefined : screenOf.get(l);
    if (k) {count.set(k, (count.get(k) ?? 0) + 1);}
  }
  if (count.size > 1) {count.delete(MENU);}
  let best: string | undefined;
  let n = 0;
  for (const [k, c] of count) {
    if (c > n) {
      best = k;
      n = c;
    }
  }
  return best;
}

// Bare calls (not obj.call) of other methods inside a body.
function callsIn(body: string, names: Set<string>): Set<string> {
  const out = new Set<string>();
  const code = blankComments(body);
  for (const m of code.matchAll(/(^|[^.\w])(?:this\s*\.\s*)?(\w+)\s*\(/g)) {if (names.has(m[2])) {out.add(m[2]);}}
  return out;
}

const normBody = (s: string) => blankComments(s).replace(/\s+/g, "");

// Plan and apply the split. `pages`: the Page Object files; `others`: tests (and other files) that may call them.
export function splitByScreens(pagesIn: SrcFile[], others: SrcFile[], screens: ScreenInfo): SplitResult {
  const result: SplitResult = { files: [], created: [], deleted: [], moves: [], skipped: [] };
  const pages = pagesIn.map(readPage).filter((p): p is PageInfo => !!p);
  if (!pages.length || !screens.screenOf.size) {return result;}
  const byName = new Map(pages.map((p) => [p.name, p]));
  for (const p of pages) {for (const m of p.methods) {m.key = methodScreen(m.locs, screens.screenOf, screens.multi);}}

  // main screen of every class
  const mainScreen = new Map<string, string>();
  for (const p of pages) {
    const count = new Map<string, number>();
    for (const m of p.methods) {if (m.key) {count.set(m.key, (count.get(m.key) ?? 0) + 1);}}
    const named = [...count.keys()].find((k) => screens.names.get(k) === p.name);
    const best = named ?? [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best) {mainScreen.set(p.name, best);}
  }
  // target class of every screen
  const target = new Map<string, string>();
  const keys = new Set(pages.flatMap((p) => p.methods.map((m) => m.key).filter((k): k is string => !!k)));
  for (const key of keys) {
    const wanted = screens.names.get(key) ?? "ScreenPage";
    if (byName.has(wanted) && (!mainScreen.get(wanted) || mainScreen.get(wanted) === key)) {
      target.set(key, wanted);
      continue;
    }
    const owners = pages
      .filter((p) => mainScreen.get(p.name) === key)
      .map((p) => ({ p, n: p.methods.filter((m) => m.key === key).length }))
      .sort((a, b) => b.n - a.n);
    if (owners.length) {target.set(key, owners[0].p.name);}
    else {
      let n = wanted;
      for (let i = 2; byName.has(n); i++) {n = `${wanted.replace(/Page$/, "")}${i}Page`;}
      target.set(key, n);
    }
  }

  // candidate moves, then drop the unsafe ones until nothing changes
  type Cand = { page: PageInfo; m: MethodInfo; to: string; key: string };
  let cands: Cand[] = [];
  for (const p of pages) {
    for (const m of p.methods) {
      if (!m.key) {continue;}
      const to = target.get(m.key)!;
      if (to !== p.name && (screens.only?.({ from: p.name, method: sigOf(m.name, m.argc), to }) ?? true)) {cands.push({ page: p, m, to, key: m.key });}
    }
  }
  const skip = (c: Cand, reason: string) => result.skipped.push({ method: sigOf(c.m.name, c.m.argc), from: c.page.name, to: c.to, reason });
  // the target class may not have the non-locator fields a method uses
  const skeletonOf = new Map<string, PageInfo>();
  cands = cands.filter((c) => {
    const t = byName.get(c.to);
    const inner = c.page.innerTypes.find((n) => new RegExp(`\\b${escapeRe(n)}\\b`).test(blankComments(c.m.text)));
    if (inner) {
      skip(c, `uses the inner class ${inner} of ${c.page.name}`);
      return false;
    }
    const needs = c.page.otherFields.filter((f) => f !== "driver" && new RegExp(`\\b${escapeRe(f)}\\b`).test(c.m.body));
    if (t && needs.some((f) => !t.otherFields.includes(f))) {
      skip(c, `uses field ${needs.join(", ")} that ${c.to} does not have`);
      return false;
    }
    if (!t && c.page.otherFields.length && !c.page.otherFields.includes("driver") && !/super\s*\(/.test(c.page.raw)) {
      skip(c, "class has no driver field");
      return false;
    }
    // a new class is made from the first class that sends a method to it; others may only need "driver"
    if (!t) {
      const first = skeletonOf.get(c.to) ?? skeletonOf.set(c.to, c.page).get(c.to)!;
      if (first !== c.page && needs.some((f) => !first.otherFields.includes(f))) {
        skip(c, `uses field ${needs.join(", ")} that the new ${c.to} does not have`);
        return false;
      }
    }
    return true;
  });
  for (let round = 0; round < 10; round++) {
    const moving = new Map<string, string>(); // page.method -> target
    for (const c of cands) {moving.set(`${c.page.name}.${c.m.name}`, c.to);}
    const before = cands.length;
    cands = cands.filter((c) => {
      const names = new Set(c.page.methods.map((x) => x.name).filter((n) => n !== c.m.name));
      // it calls a method of its class that does not move with it
      for (const n of callsIn(c.m.body, names)) {
        if (moving.get(`${c.page.name}.${n}`) !== c.to) {
          skip(c, `calls ${n}() of ${c.page.name}`);
          return false;
        }
      }
      // another method of its class that stays (or goes elsewhere) calls it
      for (const o of c.page.methods) {
        if (o === c.m || moving.get(`${c.page.name}.${o.name}`) === c.to) {continue;}
        if (callsIn(o.body, new Set([c.m.name])).size) {
          skip(c, `called by ${o.name}() of ${c.page.name}`);
          return false;
        }
      }
      // same name in the target: merge only when it is the same method
      const t = byName.get(c.to);
      const same = t?.methods.find((x) => x.name === c.m.name && x.argc === c.m.argc);
      if (same && normBody(renameFields(c, t!).body) !== normBody(same.body)) {
        skip(c, `${c.to} already has a different ${c.m.name}()`);
        return false;
      }
      const twice = cands.filter((x) => x.to === c.to && x.m.name === c.m.name && x.m.argc === c.m.argc);
      if (!same && twice.length > 1 && twice[0] !== c && normBody(twice[0].m.body) !== normBody(c.m.body)) {
        skip(c, `two different ${c.m.name}() would go to ${c.to}`);
        return false;
      }
      return true;
    });
    if (cands.length === before) {break;}
  }
  if (!cands.length) {return result;}

  // ---- apply to the Page Objects ----
  const newText = new Map<string, string>(pages.map((p) => [p.name, p.raw]));
  const created = new Map<string, { from: PageInfo; fields: string[]; methods: string[] }>();
  const addedTo = new Map<string, { fields: string[]; methods: string[] }>();
  const addedLocs = new Map<string, Map<string, string>>(); // target -> locator -> field added by this split
  const sources = new Map<string, Set<PageInfo>>(); // target -> classes that send methods to it (for the imports)
  const movedSig = new Map<string, Map<string, string>>(); // from class -> name/argc -> target
  const done = new Set<string>(); // to + sig, so a method merged from 2 classes is added once
  for (const c of cands) {
    const t = byName.get(c.to);
    const sig = sigOf(c.m.name, c.m.argc);
    (movedSig.get(c.page.name) ?? movedSig.set(c.page.name, new Map()).get(c.page.name)!).set(sig, c.to);
    const already = !!t?.methods.some((x) => x.name === c.m.name && x.argc === c.m.argc) || done.has(`${c.to}.${sig}`);
    result.moves.push({ method: sig, from: c.page.name, to: c.to, screen: c.key, merged: already });
    if (already) {continue;}
    done.add(`${c.to}.${sig}`);
    const locs = addedLocs.get(c.to) ?? addedLocs.set(c.to, new Map()).get(c.to)!;
    (sources.get(c.to) ?? sources.set(c.to, new Set()).get(c.to)!).add(c.page);
    const r = renameFields(c, t, locs);
    for (const [l, name] of r.fieldLocs) {locs.set(l, name);}
    let text = r.text;
    // fluent methods: "public ContentPage doX() { ...; return this; }"
    if (/\breturn\s+this\s*;/.test(text)) {text = text.replace(new RegExp(`^(\\s*(?:@[\\w.]+\\s*)*(?:public|protected|private)?\\s*)${c.page.name}\\b`), `$1${c.to}`);}
    if (t) {
      const a = addedTo.get(c.to) ?? addedTo.set(c.to, { fields: [], methods: [] }).get(c.to)!;
      a.fields.push(...r.newFields);
      a.methods.push(text);
    } else {
      const n = created.get(c.to) ?? created.set(c.to, { from: c.page, fields: [], methods: [] }).get(c.to)!;
      n.fields.push(...r.newFields);
      n.methods.push(text);
    }
  }
  // remove moved methods and unused locator fields from their classes
  for (const p of pages) {
    const out = movedSig.get(p.name);
    if (!out) {continue;}
    let text = p.raw;
    const gone = p.methods.filter((m) => out.has(sigOf(m.name, m.argc))).sort((a, b) => b.start - a.start);
    for (const m of gone) {text = cutBlock(text, m.start, m.end);}
    for (const f of p.fields.values()) {
      const rest = text.replace(f.text, "");
      if (text.includes(f.text) && !new RegExp(`\\b${escapeRe(f.name)}\\b`).test(blankComments(rest))) {text = rest;}
    }
    newText.set(p.name, text);
  }
  // add to existing targets
  for (const [to, a] of addedTo) {
    let text = newText.get(to)!;
    const t = byName.get(to)!;
    if (a.fields.length) {text = insertFields(text, t, a.fields.join(""));}
    text = addImports(insertMethods(text, to, a.methods), sources.get(to)!);
    newText.set(to, text);
  }
  // new classes
  for (const [name, n] of created) {
    const file = path.join(path.dirname(n.from.file), `${name}.java`);
    const text = addImports(newClass(n.from, name, n.fields.join(""), n.methods), sources.get(name)!);
    result.files.push({ file, source: text });
    result.created.push(name);
  }

  // ---- rewrite the callers ----
  const callers = [...others, ...pages.map((p) => ({ file: p.file, source: newText.get(p.name)! })), ...result.files];
  const rewritten = new Map<string, string>();
  for (const f of callers) {
    const src = rewriteCalls(f.source, movedSig);
    if (src !== f.source) {rewritten.set(f.file, src);}
  }
  const finalText = (file: string, src: string) => rewritten.get(file) ?? src;

  // classes without methods: delete them when nobody needs them any more
  const deletedNames = new Set<string>();
  for (const p of pages) {
    if (!movedSig.has(p.name)) {continue;}
    const left = readPage({ file: p.file, source: newText.get(p.name)! });
    if (left && left.methods.length === 0) {deletedNames.add(p.name);}
  }
  if (deletedNames.size) {
    for (const f of callers) {
      const src = finalText(f.file, f.source);
      if (pages.some((p) => p.file === f.file && deletedNames.has(p.name))) {continue;}
      const res = dropUnusedDeclarations(src, deletedNames);
      if (res.stillUsed.length) {for (const n of res.stillUsed) {deletedNames.delete(n);}}
      else if (res.source !== src) {rewritten.set(f.file, res.source);}
    }
  }

  for (const p of pages) {
    if (deletedNames.has(p.name)) {
      result.deleted.push(p.file);
      continue;
    }
    const text = finalText(p.file, newText.get(p.name)!);
    if (text !== p.raw) {result.files.push({ file: p.file, source: text });}
  }
  result.files = result.files.map((f) => ({ file: f.file, source: finalText(f.file, f.source) }));
  // the tests import Page Objects one by one: add the new classes
  const pkgOf = new Map<string, string>(pages.map((p) => [p.name, p.pkg]));
  for (const [name, n] of created) {pkgOf.set(name, n.from.pkg);}
  for (const o of others) {
    let text = rewritten.get(o.file);
    if (text === undefined || text === o.source) {continue;}
    text = addMissingPageImports(text, pkgOf).source;
    result.files.push({ file: o.file, source: text });
  }
  return result;
}

// The moved method uses the target's own field when the target already has the same locator.
function renameFields(
  c: { page: PageInfo; m: MethodInfo },
  t: PageInfo | undefined,
  createdLocs?: Map<string, string>
): { text: string; body: string; newFields: string[]; fieldLocs: Map<string, string> } {
  let text = c.m.text;
  const newFields: string[] = [];
  const fieldLocs = new Map<string, string>();
  const targetLocs = new Map<string, string>(); // loc -> field
  const targetNames = new Set<string>();
  if (t) {
    for (const f of t.fields.values()) {
      targetLocs.set(f.loc, f.name);
      targetNames.add(f.name);
    }
    for (const n of t.otherFields) {targetNames.add(n);}
  }
  for (const [l, f] of createdLocs ?? []) {
    targetLocs.set(l, f);
    targetNames.add(f);
  }
  for (const f of c.page.fields.values()) {
    if (!new RegExp(`\\b${escapeRe(f.name)}\\b`).test(c.m.body)) {continue;}
    const own = targetLocs.get(f.loc);
    if (own) {
      if (own !== f.name) {text = text.replace(new RegExp(`\\b${escapeRe(f.name)}\\b`, "g"), own);}
      continue;
    }
    let name = f.name;
    for (let i = 2; targetNames.has(name); i++) {name = `${f.name}${i}`;}
    if (name !== f.name) {text = text.replace(new RegExp(`\\b${escapeRe(f.name)}\\b`, "g"), name);}
    newFields.push(name === f.name ? f.text : f.text.replace(new RegExp(`\\b${escapeRe(f.name)}\\b`), name));
    targetNames.add(name);
    targetLocs.set(f.loc, name);
    fieldLocs.set(f.loc, name);
  }
  return { text, body: text.slice(text.indexOf("{")), newFields, fieldLocs };
}

// Remove a block and the empty line before it.
function cutBlock(text: string, start: number, end: number): string {
  let s = start;
  let e = end;
  while (e < text.length && (text[e] === " " || text[e] === "\t")) {e++;}
  if (text[e] === "\r") {e++;}
  if (text[e] === "\n") {e++;}
  // one blank line before the block
  const prev = text.lastIndexOf("\n", s - 1);
  const prev2 = prev > 0 ? text.lastIndexOf("\n", prev - 1) : -1;
  if (prev > 0 && text.slice(prev2 + 1, prev).trim() === "") {s = prev2 + 1;}
  return text.slice(0, s) + text.slice(e);
}

function classBodyRange(text: string, name: string): { open: number; close: number } | undefined {
  const code = blankComments(text);
  const m = new RegExp(`\\bclass\\s+${escapeRe(name)}\\b[^{]*\\{`).exec(code);
  if (!m) {return undefined;}
  const open = m.index + m[0].length - 1;
  const close = matchBracket(code, open);
  return close > open ? { open, close } : undefined;
}

function insertFields(text: string, t: PageInfo, fields: string): string {
  const last = [...t.fields.values()].map((f) => ({ f, at: text.indexOf(f.text) })).filter((x) => x.at >= 0).sort((a, b) => b.at - a.at)[0];
  const at = last ? last.at + last.f.text.length : (classBodyRange(text, t.name)?.open ?? -1) + 1;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const add = fields.endsWith("\n") ? fields : fields + eol;
  if (last) {return text.slice(0, at) + add + text.slice(at);}
  return text.slice(0, at) + eol + add + text.slice(at);
}

function insertMethods(text: string, cls: string, methods: string[]): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const close = classBodyRange(text, cls)?.close ?? text.lastIndexOf("}");
  let before = text.slice(0, close).replace(/\s*$/, "");
  for (const m of methods) {before += eol + eol + m;}
  return before + eol + text.slice(close);
}

// The moved methods need the imports of the class they come from (e.g. Select).
function addImports(text: string, from: Iterable<PageInfo>): string {
  const re = /^[ \t]*import\s+[^;]+;/gm;
  const key = (l: string) => l.trim().replace(/\s+/g, " ");
  const have = new Set([...text.matchAll(re)].map((m) => key(m[0])));
  const add: string[] = [];
  for (const p of from) {
    for (const m of p.raw.matchAll(re)) {
      const k = key(m[0]);
      if (!have.has(k)) {
        have.add(k);
        add.push(k);
      }
    }
  }
  if (!add.length) {return text;}
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const last = [...text.matchAll(re)].pop() ?? /^[ \t]*package\s+[^;]+;/m.exec(text);
  const at = last ? last.index! + last[0].length : 0;
  return text.slice(0, at) + (at ? eol : "") + add.join(eol) + (at ? "" : eol) + text.slice(at);
}

function newClass(from: PageInfo, name: string, fields: string, methods: string[]): string {
  const eol = from.raw.includes("\r\n") ? "\r\n" : "\n";
  const r = classBodyRange(from.raw, from.name);
  if (!r) {return "";}
  // skeleton = the source class without its methods and locator fields (keeps package, imports, driver, constructor)
  let skel = from.raw;
  const types = readTypes(from.raw);
  const cuts = [...from.methods, ...sideTypes(types, mainType(types, from.name))];
  for (const m of cuts.sort((a, b) => b.start - a.start)) {skel = cutBlock(skel, m.start, m.end);}
  for (const f of from.fields.values()) {skel = skel.replace(f.text, "");}
  skel = skel
    .replace(new RegExp(`\\bclass\\s+${escapeRe(from.name)}\\b`), `class ${name}`)
    .replace(new RegExp(`(\\b(?:public|protected|private)\\s+)${escapeRe(from.name)}(\\s*\\()`, "g"), `$1${name}$2`)
    .replace(/\n([ \t]*\r?\n){2,}/g, `${eol}${eol}`);
  const rr = classBodyRange(skel, name);
  if (!rr) {return "";}
  const head = skel.slice(0, rr.open + 1);
  const bodyText = skel.slice(rr.open + 1, rr.close).replace(/^\s*\n/, "").replace(/\s*$/, "");
  let out = head + eol + (fields ? fields.replace(/\s*$/, "") + eol + eol : "") + (bodyText ? bodyText + eol : "");
  for (const m of methods) {out += eol + m + eol;}
  return out + "}" + eol;
}

// Rewrite calls of moved methods: `x.m(...)` where x is declared as `From x = new From(args);`.
export function rewriteCalls(source: string, moved: Map<string, Map<string, string>>): string {
  if (!moved.size) {return source;}
  let src = source;
  // 1) chained: new From(args).m(...)
  for (const [from, sigs] of moved) {
    src = src.replace(new RegExp(`\\bnew\\s+${escapeRe(from)}\\s*\\(([^()]*)\\)\\s*\\.\\s*(\\w+)\\s*\\(`, "g"), (all, _args, m, off) => {
      const open = off + all.length - 1;
      const argc = countArgs(src, open);
      const to = sigs.get(sigOf(m, argc));
      return to ? all.replace(new RegExp(`\\bnew\\s+${escapeRe(from)}\\b`), `new ${to}`) : all;
    });
  }
  // 2) variables, one method body at a time (from the end, so offsets stay valid)
  const cls = readClasses(src, "X.java");
  const all = cls.flatMap((c) => c.methods.map((m) => ({ start: m.bodyOffset, end: m.bodyOffset + m.body.length })));
  all.sort((a, b) => a.start - b.start);
  const bodies: { start: number; end: number }[] = [];
  for (const x of all) {if (!bodies.length || x.start >= bodies[bodies.length - 1].end) {bodies.push(x);}} // no nested ones
  bodies.reverse();
  for (const b of bodies) {
    let body = src.slice(b.start, b.end);
    const changed = rewriteBody(body, moved);
    if (changed !== body) {
      body = changed;
      src = src.slice(0, b.start) + body + src.slice(b.end);
    }
  }
  return src;
}

function countArgs(src: string, open: number): number {
  const close = matchBracket(src, open);
  if (close < 0) {return -1;}
  return splitTopLevel(src.slice(open + 1, close), ",").length;
}

function rewriteBody(body: string, moved: Map<string, Map<string, string>>): string {
  const code = blankComments(body);
  type Decl = { type: string; v: string; args: string; end: number; indent: string };
  const decls: Decl[] = [];
  for (const m of code.matchAll(/(^|\n)([ \t]*)(?:final\s+)?(\w+)\s+(\w+)\s*=\s*new\s+(\w+)\s*\(([^()]*)\)\s*;/g)) {
    if (m[3] !== m[5]) {continue;}
    decls.push({ type: m[3], v: m[4], args: m[6], end: m.index! + m[0].length, indent: m[2] });
  }
  const varType = new Map(decls.map((d) => [d.v, d]));
  const edits: { at: number; len: number; text: string }[] = [];
  const inserts = new Map<string, { after: number; text: string; v: string }>(); // target class -> declaration
  const taken = new Set([...code.matchAll(/\b[a-z_]\w*\b/g)].map((m) => m[0]));
  const varFor = (to: string, d: Decl, at: number): string => {
    const have = decls.find((x) => x.type === to && x.end <= at);
    if (have) {return have.v;}
    const ins = inserts.get(to);
    if (ins) {return ins.v;}
    let v = lowerFirst(to);
    for (let i = 2; taken.has(v); i++) {v = `${lowerFirst(to)}${i}`;}
    taken.add(v);
    const eol = body.includes("\r\n") ? "\r\n" : "\n";
    inserts.set(to, { after: d.end, text: `${eol}${d.indent}${to} ${v} = new ${to}(${d.args});`, v });
    return v;
  };
  for (const m of code.matchAll(/\b(\w+)\s*\.\s*(\w+)\s*\(/g)) {
    const d = varType.get(m[1]);
    if (!d || d.end > m.index!) {continue;}
    const to = moved.get(d.type)?.get(sigOf(m[2], countArgs(code, m.index! + m[0].length - 1)));
    if (!to) {continue;}
    edits.push({ at: m.index!, len: m[1].length, text: varFor(to, d, m.index!) });
  }
  if (!edits.length) {return body;}
  for (const ins of inserts.values()) {edits.push({ at: ins.after, len: 0, text: ins.text });}
  edits.sort((a, b) => b.at - a.at || a.len - b.len);
  let out = body;
  for (const e of edits) {out = out.slice(0, e.at) + e.text + out.slice(e.at + e.len);}
  return out;
}

// Remove `Gone g = new Gone(..);` when g is not used any more. Reports classes that are still used.
function dropUnusedDeclarations(source: string, gone: Set<string>): { source: string; stillUsed: string[] } {
  let src = source;
  const stillUsed: string[] = [];
  for (const name of gone) {
    if (!new RegExp(`\\b${escapeRe(name)}\\b`).test(blankComments(src))) {continue;}
    const re = new RegExp(`^[ \\t]*(?:final\\s+)?${escapeRe(name)}\\s+(\\w+)\\s*=\\s*new\\s+${escapeRe(name)}\\s*\\([^()]*\\)\\s*;[ \\t]*\\r?\\n?`, "gm");
    let next = src;
    for (const m of src.matchAll(re)) {
      const rest = next.replace(m[0], "");
      if (new RegExp(`\\b${escapeRe(m[1])}\\b`).test(blankComments(rest))) {continue;}
      next = rest;
    }
    next = next.replace(new RegExp(`^[ \\t]*import\\s+[\\w.]*\\b${escapeRe(name)}\\s*;[ \\t]*\\r?\\n`, "m"), "");
    if (new RegExp(`\\b${escapeRe(name)}\\b`).test(blankComments(next))) {stillUsed.push(name);}
    else {src = next;}
  }
  return { source: src, stillUsed };
}

// ---- safety: the tests must do the same steps before and after ----

function traceKey(t: TestTrace): string[] {
  const out: string[] = [];
  for (const e of t.events) {
    if (e.type === "action") {out.push(`A ${e.act} ${e.loc ?? ""} ${valText(e.value)}`);}
    else if (e.type === "check") {out.push(`C ${e.assert} ${e.check.op} ${e.check.negated} ${e.check.obs?.loc ?? ""} ${e.check.obs?.acc ?? ""} ${valText(e.check.expected)}`);}
    else {out.push(`U ${e.call.replace(/\b\w+\s*\./g, "")}`);}
  }
  for (const w of t.waits) {out.push(`W ${w.kind} ${w.ms ?? ""}`);}
  return out;
}

const keyOfFile = (f: string) => path.resolve(f).toLowerCase();

// Project after the split: the same classes, with the changed files replaced and the deleted ones removed.
export function projectAfter(before: Project, res: SplitResult): Project {
  const replaced = new Set([...res.files.map((f) => keyOfFile(f.file)), ...res.deleted.map(keyOfFile)]);
  const p = new Project();
  for (const f of res.files) {p.add(readClasses(f.source, f.file));}
  for (const c of before.classes.values()) {if (!replaced.has(keyOfFile(c.file))) {p.add([c]);}}
  return p;
}

// Test classes whose steps change because of the split (should be none).
export function verifySplit(before: Project, res: SplitResult, tests: SrcFile[]): string[] {
  const after = projectAfter(before, res);
  const changed: string[] = [];
  for (const t of tests) {
    const code = blankComments(t.source);
    if (!/@(Test|ParameterizedTest|RepeatedTest)\b/.test(code)) {continue;}
    const cls = readClasses(t.source, t.file).find((c) => c.methods.some((m) => /@(Test|ParameterizedTest|RepeatedTest)\b/.test(m.annotations)));
    if (!cls) {continue;}
    const newSrc = res.files.find((f) => keyOfFile(f.file) === keyOfFile(t.file))?.source ?? t.source;
    let a: string[];
    let b: string[];
    try {
      a = traceKey(traceTestClass(before, cls.name, t.source));
      b = traceKey(traceTestClass(after, cls.name, newSrc));
    } catch (e) {
      changed.push(`${cls.name} (${String(e)})`);
      continue;
    }
    if (a.join("\n") !== b.join("\n")) {changed.push(cls.name);}
  }
  return changed;
}

export interface SafeSplit {
  res: SplitResult;
  undone: SplitMove[]; // moves left out because a test would do other steps
  changedTests: string[]; // the tests that those moves would change
}

// Split, but leave out the moves that change a test. Run 09: one broken test undid ALL moves at 14 steps.
// Normally the first check is fine. If not: add the moves step by step (all moves to one class together, and one by one
// when such a group changes a test) and keep every move that changes nothing.
export function splitSafely(before: Project, pages: SrcFile[], others: SrcFile[], screens: ScreenInfo): SafeSplit {
  const full = splitByScreens(pages, others, screens);
  const changedTests = full.moves.length ? verifySplit(before, full, others) : [];
  if (!changedTests.length) {return { res: full, undone: [], changedTests };}
  const id = (m: { from: string; method: string }) => `${m.from}.${m.method}`;
  const attempt = (ids: Set<string>) => {
    const res = splitByScreens(pages, others, { ...screens, only: (m) => ids.has(id(m)) });
    return !res.moves.length || !verifySplit(before, res, others).length ? res : undefined;
  };
  const groups = new Map<string, string[]>();
  for (const m of full.moves) {(groups.get(m.to) ?? groups.set(m.to, []).get(m.to)!).push(id(m));}
  let kept = new Set<string>();
  let best = attempt(kept)!; // no moves
  const tryAdd = (ids: string[]) => {
    const next = new Set([...kept, ...ids]);
    const res = attempt(next);
    if (!res) {return false;}
    kept = next;
    best = res;
    return true;
  };
  for (const ids of groups.values()) {
    if (!tryAdd(ids) && ids.length > 1) {for (const one of ids) {tryAdd([one]);}}
  }
  const done = new Set(best.moves.map(id));
  return { res: best, undone: full.moves.filter((m) => !done.has(id(m))), changedTests };
}
