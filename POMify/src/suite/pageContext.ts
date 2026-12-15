// src/suite/pageContext.ts
// Direction 2: tell the model what already exists in the suite, in a short and useful form.
//
// The original POMify sends the whole PO index as JSON: every class twice (simple name + full name), test classes,
// absolute paths and hash values, but NOT what a method does. In a growing suite this gets too big for the model
// and still does not say enough to reuse methods safely.
//
// Here we send, once per Page Object: its locators and, for every public method, the UI steps it really does
// (found by "walking" the method with the Direction 1 evaluator), e.g.
//   login(String username, String password) -> type {username} into id:jsusername; type {password} into ...; click name:save

import * as path from "path";
import { Evaluator, Project, valText, type Val } from "../intent/evaluate.js";
import { describe } from "../intent/compare.js";
import type { JavaClass, JavaMethod } from "../intent/javaText.js";

export interface MethodSummary {
  name: string;
  signature: string; // e.g. "String getTitle(int row)"
  does: string[]; // UI steps, e.g. ["click id:save"]
  returns?: string; // what it returns from the page, e.g. "text of id:title"
}

export interface PageSummary {
  className: string;
  packageName: string;
  file: string; // path relative to the workspace, with "/"
  superName?: string; // "extends X" (its methods can be called too)
  locators: { name: string; loc: string }[];
  methods: MethodSummary[];
}

const MAX_STEPS = 10;

// Text of the method header ("public String getTitle(int row)"), without annotations.
function methodHeader(cls: JavaClass, m: JavaMethod): string {
  const end = cls.source.lastIndexOf("{", m.bodyOffset);
  let start = end;
  while (start > 0 && !";{}".includes(cls.source[start - 1])) {start--;}
  return cls.source
    .slice(start, end)
    .replace(/@\w+(\s*\([^)]*\))?/g, " ")
    .replace(/\bthrows\b[\s\S]*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function describeReturn(v: Val | undefined): string | undefined {
  if (!v) {return undefined;}
  switch (v.k) {
    case "obs": return `${v.acc} of ${v.loc}`;
    case "cmp": {
      const c = v.check;
      const obs = c.obs ? `${c.obs.acc} of ${c.obs.loc}` : "page data";
      const exp = c.expected ? ` "${valText(c.expected)}"` : "";
      return `true when ${obs} ${c.negated ? "NOT " : ""}${c.op}${exp}`;
    }
    case "el": return `element ${v.loc}`;
    case "els": return `elements ${v.loc}`;
    case "lit": return `"${v.v}"`;
    case "sym": return `{${v.name}}`;
    default: return undefined;
  }
}

// Summary of one Page Object class: locators + what each public method does.
export function summarizePage(project: Project, className: string, wsRoot: string): PageSummary | undefined {
  const cls = project.get(className);
  if (!cls) {return undefined;}
  const ev = new Evaluator(project, false);
  ev.testClassName = "\u0000"; // nothing is "the test" here
  const ctor = cls.methods.find((m) => m.isConstructor);
  const args: Val[] = (ctor?.params ?? []).map((p) => (/driver/i.test(p) ? { k: "driver" } : { k: "sym", name: p }));
  let self: Val;
  try {
    self = ev.construct(className, args);
  } catch {
    self = { k: "obj", cls: className, fields: new Map() };
  }
  const locators: { name: string; loc: string }[] = [];
  if (self.k === "obj") {
    for (const [name, v] of self.fields) {
      if (v.k === "by" || v.k === "el" || v.k === "els") {locators.push({ name, loc: v.loc });}
    }
  }
  const methods: MethodSummary[] = [];
  for (const m of cls.methods) {
    if (m.isConstructor) {continue;}
    const header = methodHeader(cls, m);
    if (/\b(private|protected)\b/.test(header)) {continue;}
    ev.events = [];
    let ret: Val | undefined;
    try {
      ret = ev.runMethod(cls, m, self);
    } catch {
      ret = undefined;
    }
    const does = ev.events
      .filter((e) => e.type !== "unresolved")
      .map((e) => (e.conditional ? "(maybe) " : "") + describe(e));
    if (does.length > MAX_STEPS) {does.splice(MAX_STEPS, does.length - MAX_STEPS, "…");}
    const signature = header.replace(/\b(public|static|final|synchronized)\s+/g, "").trim();
    methods.push({ name: m.name, signature, does, returns: describeReturn(ret) });
  }
  const pkg = (cls.source.match(/^\s*package\s+([\w.]+)\s*;/m) ?? [])[1] ?? "";
  return {
    className,
    packageName: pkg,
    file: path.relative(wsRoot, cls.file).replace(/\\/g, "/"),
    superName: cls.superName,
    locators,
    methods,
  };
}

// True when a class lives in the Page Object folder.
export function isPageObjectFile(file: string, pagesDirAbs: string): boolean {
  const rel = path.relative(pagesDirAbs, file);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// The PO_INDEX text for the prompt. testClassName = the input test: its base classes are listed too (the generated
// test must extend the same base class).
export function buildPageContext(project: Project, wsRoot: string, pagesDirAbs: string, testClassName?: string): { text: string; pages: PageSummary[] } {
  const pages: PageSummary[] = [];
  const names = [...project.classes.values()]
    .filter((c) => isPageObjectFile(c.file, pagesDirAbs))
    .map((c) => c.name)
    .sort();
  for (const n of names) {
    const s = summarizePage(project, n, wsRoot);
    if (s) {pages.push(s);}
  }
  const lines: string[] = [];
  // base classes of the input test (e.g. tests.BaseTest)
  const chain = testClassName ? project.chain(testClassName).slice(1) : [];
  for (const b of chain) {
    const pkg = (b.source.match(/^\s*package\s+([\w.]+)\s*;/m) ?? [])[1];
    const fields = b.fields.map((f) => f.name).join(", ");
    const life = b.methods.filter((m) => /@(BeforeEach|Before|AfterEach|After|BeforeAll|AfterAll)\b/.test(m.annotations)).map((m) => `${m.name}()`);
    lines.push(`Test base class: ${pkg ? pkg + "." : ""}${b.name} (${path.relative(wsRoot, b.file).replace(/\\/g, "/")}) — fields: ${fields || "-"}; lifecycle: ${life.join(", ") || "-"}`);
  }
  if (!pages.length) {
    lines.push("Page Objects: none yet.");
  }
  for (const p of pages) {
    lines.push("");
    lines.push(...formatPage(p));
  }
  return { text: lines.join("\n"), pages };
}

// Lines for one Page Object: name, locators, and what each method does.
export function formatPage(p: PageSummary): string[] {
  const lines = [`${p.packageName ? p.packageName + "." : ""}${p.className}${p.superName ? ` extends ${p.superName}` : ""} (${p.file})`];
  if (p.locators.length) {lines.push(`  locators: ${p.locators.map((l) => `${l.name}=${l.loc}`).join(", ")}`);}
  for (const m of p.methods) {
    const parts = [...m.does];
    if (m.returns) {parts.push(`returns ${m.returns}`);}
    lines.push(`  ${m.signature} -> ${parts.join("; ") || "(no UI step found)"}`);
  }
  return lines;
}

// Rules that go with the context (reuse safely, never silently change an existing method).
export const PAGE_CONTEXT_RULES = [
  "How to use EXISTING_PAGE_OBJECTS:",
  "  - Each method is shown with the UI steps it really does (after '->'). Reuse a method ONLY if these steps are",
  "    exactly the steps you need. The method name alone is not enough.",
  "  - Never write a new version of an existing method (same name and parameters). If you need other steps, add a",
  "    method with a NEW name. Existing methods are kept as they are.",
  "  - Before adding a locator, look at the existing locators: if the same locator already exists in that class, use",
  "    that field. Do not add a second field for the same element.",
  "  - Put a new method in the existing Page Object of that page. Create a new Page Object only for a page/region",
  "    that has no Page Object yet.",
  "  - Every step and check of the original test must be done in the new test. If no existing method does a step,",
  "    you MUST write a new method for it AND output that Page Object file with the new method in your answer.",
  "    Never call a method that is neither in EXISTING_PAGE_OBJECTS nor written in your answer.",
  "  - If an existing Page Object needs no change, do not output its file.",
  "  - The test must import every Page Object class it uses (also the existing ones, e.g. import pages.LoginPage;),",
  "    and extend the test base class.",
].join("\n");
