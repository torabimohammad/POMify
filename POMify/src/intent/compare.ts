// src/intent/compare.ts
// Compares the steps of the original test with the steps of the refactored test.
// Result: a step map (original step -> generated code) and a list of problems.

import { valText, type CheckOp, type IntentEvent, type TestTrace, type Val } from "./evaluate.js";

export type Severity = "violation" | "warning" | "info";

export type StepStatus =
  | "kept" // same step / same check
  | "valueChanged" // same element, different value
  | "locatorChanged" // same value, different element locator
  | "weakened" // check is weaker than before (e.g. equals -> contains / any row)
  | "observationChanged" // check reads a different element or property
  | "expectedChanged" // check expects a different value
  | "missing"; // not found in the refactored test

export interface Issue {
  severity: Severity;
  code: string;
  message: string;
  step?: string; // id of original step (S3, C1)
}

export interface StepMapEntry {
  id: string; // S1.. for actions, C1.. for checks
  kind: "action" | "check";
  status: StepStatus;
  original: { line: number; cls: string; text: string; summary: string };
  generated?: { line: number; cls: string; text: string; summary: string; via: string[] };
  notes: string[];
}

export type Verdict = "preserved" | "review" | "violated" | "unverifiable";

export interface IntentReport {
  verdict: Verdict;
  originalTest: string;
  generatedTest: string;
  counts: { directSteps: number; originalSteps: number; originalChecks: number; kept: number; changed: number; missing: number; extra: number; originalWaits?: number; generatedWaits?: number };
  stepMap: StepMapEntry[];
  extra: Array<{ line: number; cls: string; text: string; summary: string; via: string[] }>;
  issues: Issue[];
}

type Ev = Exclude<IntentEvent, { type: "unresolved" }>;

// Strength of a comparison: a higher number is a stricter check.
const STRENGTH: Record<CheckOp, number> = {
  equals: 6, count: 6, isTrue: 6, equalsIgnoreCase: 5, startsWith: 4, endsWith: 4, contains: 4,
  anyEquals: 3, anyContains: 2, exists: 1, unknown: 0,
};

export function sameValue(a: Val | undefined, b: Val | undefined): boolean {
  if (!a && !b) {return true;}
  if (!a || !b) {return false;}
  if (a.k === "lit" && b.k === "lit") {return a.v === b.v;}
  if (a.k === "sym" && b.k === "lit") {return b.name === a.name;}
  if (a.k === "lit" && b.k === "sym") {return a.name === b.name;}
  if (a.k === "sym" && b.k === "sym") {return a.name === b.name;}
  return valText(a) === valText(b);
}

export function describe(e: IntentEvent): string {
  if (e.type === "action") {
    const v = e.value ? ` "${valText(e.value)}"` : "";
    const where = e.loc ? ` ${e.loc}` : "";
    switch (e.act) {
      case "navigate": return `open${v}`;
      case "type": return `type${v} into${where}`;
      case "select": return `select${v} in${where}`;
      default: return `${e.act}${where}${v}`;
    }
  }
  if (e.type === "check") {
    const c = e.check;
    const not = c.negated ? "NOT " : "";
    const obs = c.obs ? `${c.obs.acc} of ${c.obs.loc}` : "?";
    const exp = c.expected ? ` "${valText(c.expected)}"` : "";
    return `${e.assert}: ${obs} ${not}${c.op}${exp}`;
  }
  return `unresolved call ${e.call}`;
}

interface Match {
  score: number;
  status: StepStatus;
  notes: string[];
}

function matchEvents(o: Ev, g: Ev): Match {
  const none: Match = { score: 0, status: "missing", notes: [] };
  if (o.type !== g.type) {return none;}
  if (o.type === "action" && g.type === "action") {
    if (o.act !== g.act) {return none;}
    const sameLoc = (o.loc ?? "") === (g.loc ?? "");
    const sameVal = sameValue(o.value, g.value);
    if (sameLoc && sameVal) {return { score: 10, status: "kept", notes: [] };}
    if (o.act === "navigate") {return { score: 2, status: "valueChanged", notes: [`URL "${valText(o.value)}" became "${valText(g.value)}"`] };}
    if (sameLoc) {return { score: 4, status: "valueChanged", notes: [`value "${valText(o.value)}" became "${valText(g.value)}"`] };}
    if (sameVal && o.value !== undefined) {return { score: 3, status: "locatorChanged", notes: [`locator ${o.loc} became ${g.loc}`] };}
    // A click on another locator may be the same button: only running the app can tell.
    if (o.act === "click" || o.act === "submit") {return { score: 1, status: "locatorChanged", notes: [`locator ${o.loc} became ${g.loc}`] };}
    return none;
  }
  if (o.type === "check" && g.type === "check") {
    const oc = o.check;
    const gc = g.check;
    const sameExp = sameValue(oc.expected, gc.expected);
    const sameObs = (oc.obs?.loc ?? "") === (gc.obs?.loc ?? "") && (oc.obs?.acc ?? "") === (gc.obs?.acc ?? "");
    const sameObsLoc = (oc.obs?.loc ?? "") === (gc.obs?.loc ?? "");
    const notes: string[] = [];
    if (oc.negated !== gc.negated) {
      return sameExp && sameObsLoc ? { score: 2, status: "weakened", notes: ["the check now tests the opposite"] } : none;
    }
    // for "NOT ..." checks a weaker comparison gives a stronger check, so flip the direction
    const so = STRENGTH[oc.op];
    const sg = STRENGTH[gc.op];
    const weaker = oc.negated ? sg > so : sg < so;
    const opChanged = oc.op !== gc.op;
    if (sameExp && sameObs && !opChanged) {return { score: 10, status: "kept", notes };}
    if (sameExp && (sameObs || sameObsLoc || oc.op !== "unknown")) {
      if (opChanged) {notes.push(`comparison "${oc.op}" became "${gc.op}"`);}
      if (!sameObs) {notes.push(`reads ${gc.obs ? `${gc.obs.acc} of ${gc.obs.loc}` : "?"} instead of ${oc.obs ? `${oc.obs.acc} of ${oc.obs.loc}` : "?"}`);}
      if (opChanged && weaker) {return { score: 6, status: "weakened", notes };}
      return { score: sameObs ? 7 : 5, status: "observationChanged", notes };
    }
    if (sameObs && !sameExp) {
      return { score: 4, status: "expectedChanged", notes: [`expected "${valText(oc.expected)}" became "${valText(gc.expected)}"`] };
    }
    return none;
  }
  return none;
}

// Global alignment (like a "diff") that keeps the order of steps.
function align(orig: Ev[], gen: Ev[]): Array<{ o?: number; g?: number; m?: Match }> {
  const n = orig.length;
  const m = gen.length;
  const score: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const cache = new Map<string, Match>();
  const mt = (i: number, j: number) => {
    const key = `${i},${j}`;
    let r = cache.get(key);
    if (!r) {
      r = matchEvents(orig[i], gen[j]);
      cache.set(key, r);
    }
    return r;
  };
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = mt(i, j).score;
      score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], s > 0 ? s + score[i + 1][j + 1] : 0);
    }
  }
  const out: Array<{ o?: number; g?: number; m?: Match }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const s = mt(i, j).score;
    if (s > 0 && score[i][j] === s + score[i + 1][j + 1]) {
      out.push({ o: i, g: j, m: mt(i, j) });
      i++;
      j++;
    } else if (score[i + 1][j] >= score[i][j + 1]) {
      out.push({ o: i });
      i++;
    } else {
      out.push({ g: j });
      j++;
    }
  }
  while (i < n) {out.push({ o: i++ });}
  while (j < m) {out.push({ g: j++ });}
  return out;
}

const STATUS_SEVERITY: Record<StepStatus, Severity | undefined> = {
  kept: undefined,
  valueChanged: "violation",
  expectedChanged: "violation",
  weakened: "violation",
  missing: "violation",
  observationChanged: "warning",
  locatorChanged: "warning",
};

const STATUS_TEXT: Record<StepStatus, string> = {
  kept: "kept",
  valueChanged: "test data changed",
  expectedChanged: "expected value changed",
  weakened: "check is weaker",
  missing: "missing in the refactored test",
  observationChanged: "check reads something different",
  locatorChanged: "element locator changed",
};

function info(e: Ev) {
  return { line: e.where.line, cls: e.where.cls, text: e.where.text, summary: describe(e) };
}

// Compare the original trace with the trace of the refactored test.
export function compareTraces(original: TestTrace, generated: TestTrace): IntentReport {
  const issues: Issue[] = [];
  const oEv = original.events.filter((e): e is Ev => e.type !== "unresolved");
  const gEv = generated.events.filter((e): e is Ev => e.type !== "unresolved");

  for (const u of generated.events) {
    if (u.type === "unresolved") {
      issues.push({ severity: "warning", code: "unresolved-call", message: `Line ${u.where.line}: calls ${u.call}, but this method does not exist. Steps inside it cannot be checked.` });
    }
  }

  if (!generated.testMethods.length) {
    issues.push({ severity: "violation", code: "no-test-method", message: "The refactored test has no @Test method." });
  }

  const pairs = align(oEv, gEv);
  const stepMap: StepMapEntry[] = [];
  const extra: IntentReport["extra"] = [];
  let s = 0;
  let c = 0;
  const ids = new Map<number, string>();
  oEv.forEach((e, i) => ids.set(i, e.type === "action" ? `S${++s}` : `C${++c}`));

  for (const p of pairs) {
    if (p.o === undefined && p.g !== undefined) {
      const g = gEv[p.g];
      extra.push({ ...info(g), via: g.via });
      continue;
    }
    if (p.o === undefined) {continue;}
    const o = oEv[p.o];
    const id = ids.get(p.o)!;
    const g = p.g !== undefined ? gEv[p.g] : undefined;
    const status: StepStatus = p.m?.status ?? "missing";
    const notes = [...(p.m?.notes ?? [])];

    // test data that moved from the test into a Page Object
    if (g?.type === "action" && o.type === "action" && g.value?.k === "lit" && o.value?.k === "lit"
      && o.value.origin === original.testClass && g.value.origin && g.value.origin !== generated.testClass
      && generated.inheritsFrom.indexOf(g.value.origin) === -1) {
      notes.push(`value "${g.value.v}" is now fixed inside ${g.value.origin}`);
      issues.push({ severity: "info", code: "data-in-page-object", step: id, message: `${id}: test value "${g.value.v}" is now written inside ${g.value.origin}. The behaviour is the same, but the test no longer shows this value.` });
    }

    stepMap.push({
      id,
      kind: o.type,
      status,
      original: info(o),
      generated: g ? { ...info(g), via: g.via } : undefined,
      notes,
    });
    let sev = STATUS_SEVERITY[status];
    // a missing clear() is often harmless (the field may already be empty)
    if (status === "missing" && o.type === "action" && o.act === "clear") {sev = "warning";}
    if (sev) {
      const inherited = o.where.cls !== original.testClass ? ` (comes from ${o.where.cls}.${o.where.method})` : "";
      issues.push({
        severity: sev,
        code: status,
        step: id,
        message: `${id} ${STATUS_TEXT[status]}: ${describe(o)}${inherited}${notes.length ? ` — ${notes.join("; ")}` : ""}`,
      });
    }
  }

  // extra actions are a warning (they may change the test); an extra clear() is only info; extra checks are fine
  for (const x of extra) {
    if (x.summary.startsWith("assert")) {continue;}
    const severity: Severity = x.summary.startsWith("clear ") ? "info" : "warning";
    issues.push({ severity, code: "extra-step", message: `Extra step not in the original test (line ${x.line}): ${x.summary}` });
  }

  // Steps of the test itself that still use Selenium directly (not moved into a Page Object).
  // Without this, an output that is just the original test would look "kept".
  const ownSteps = gEv.filter((e) => e.type === "action" && e.where.cls === generated.testClass);
  const direct = ownSteps.filter((e) => e.via.length === 0);
  if (direct.length) {
    const all = direct.length === ownSteps.length;
    issues.push({
      severity: "warning",
      code: all ? "not-refactored" : "selenium-in-test",
      message: all
        ? `The refactored test does not use Page Objects: all ${direct.length} steps still call Selenium directly in the test.`
        : `${direct.length} of ${ownSteps.length} steps still call Selenium directly in the test (lines ${[...new Set(direct.map((d) => d.where.line))].join(", ")}).`,
    });
  }

  // Waits (Thread.sleep) of the original test must stay: the app needs them (experiment 06). An explicit
  // WebDriverWait in the new code counts as a wait too. Only the number is compared, not the place.
  const oWaits = (original.waits ?? []).filter((w) => w.where.cls === original.testClass && w.kind === "sleep");
  const gWaits = (generated.waits ?? []).filter((w) => w.where.cls === generated.testClass);
  if (gWaits.length < oWaits.length) {
    const at = oWaits.map((w) => `line ${w.where.line}${w.ms !== undefined ? ` (${w.ms} ms)` : ""}`).join(", ");
    issues.push({
      severity: "warning",
      code: "lost-wait",
      message: `The original test waits ${oWaits.length} time${oWaits.length === 1 ? "" : "s"} (Thread.sleep at ${at}), the refactored test only ${gWaits.length}. Keep every wait at the same place.`,
    });
  }

  const counts = {
    originalWaits: oWaits.length,
    generatedWaits: gWaits.length,
    directSteps: direct.length,
    originalSteps: oEv.filter((e) => e.type === "action").length,
    originalChecks: oEv.filter((e) => e.type === "check").length,
    kept: stepMap.filter((x) => x.status === "kept").length,
    changed: stepMap.filter((x) => x.status !== "kept" && x.status !== "missing").length,
    missing: stepMap.filter((x) => x.status === "missing").length,
    extra: extra.length,
  };

  let verdict: Verdict = "preserved";
  if (!oEv.length) {verdict = "unverifiable";}
  else if (issues.some((x) => x.severity === "violation")) {verdict = "violated";}
  else if (issues.some((x) => x.severity === "warning")) {verdict = "review";}

  return { verdict, originalTest: original.testClass, generatedTest: generated.testClass, counts, stepMap, extra, issues };
}
