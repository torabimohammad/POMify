// src/repair/repairLoop.ts
// Direction 3: limited repair of a model answer, inside a budget.
//
// Two modes, with the SAME budget and the SAME checks, so they can be compared:
//   "resend"    = the simple loop: send all problems back, ask for the complete answer again, keep the best answer.
//                 With 1 call this is exactly the Direction 2 follow-up.
//   "diagnosis" = cause -> evidence -> action for each problem (see diagnose.ts): local fixes first (no model call),
//                 then a focused request with only the evidence; the model sends only the files it changes;
//                 a repair is kept only if it makes the answer better (never worse); a problem that is still there after
//                 MAX_TRIES repairs is not sent again ("stuck": a human must look at it); stop when nothing is left to send.
//                 A local fix that is refused (it brings new problems) goes to the model instead (run 11).
// Both modes: broken JSON is first repaired without the model (answerJson.ts).

import type { Project } from "../intent/evaluate.js";
import { blankComments, readClasses } from "../intent/javaText.js";
import {
  buildFollowUp, checkAnswer, classesInProblems, keepNewFields, keepNewVersions, problemScore,
  type AnswerCheck, type AnswerFile, type CheckOptions,
} from "../suite/suiteCheck.js";
import { parseAnswer } from "./answerJson.js";
import { answerTest, buildRepairMessage, diagnose, Evidence, problemKey, type Diagnosis } from "./diagnose.js";

export type RepairMode = "diagnosis" | "resend";
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type ModelCall = (messages: ChatMessage[]) => Promise<{ raw: string; usage?: { input?: number; output?: number } }>;

export interface RepairBudget {
  maxCalls: number; // model calls after the first answer
  maxMinutes: number; // 0 = no time limit; checked before each call
}

export interface RepairRound {
  n: number;
  sent: string[]; // problem keys sent to the model
  causes: Record<string, number>;
  seconds: number;
  promptChars: number;
  request?: string; // the last message sent (the repair request), for the analysis
  answerChars?: number;
  usage?: { input?: number; output?: number };
  jsonFixes?: string[];
  error?: string;
  scoreBefore: number;
  scoreAfter?: number;
  accepted: boolean;
  raw?: string;
}

export interface RepairRecord {
  mode: RepairMode;
  budget: RepairBudget;
  firstJsonFixes?: string[];
  firstError?: string; // the first answer could not be read at all
  problemsFirst: string[];
  scoreFirst?: number;
  localFixes: string[];
  refusedLocalFixes?: string[]; // local renames that would bring new problems: sent to the model instead
  rounds: RepairRound[];
  stuck: string[];
  stopReason: string;
  problemsLeft: string[];
  scoreFinal?: number;
  keptVersions?: string[];
  left: { key: string; cause: string; route: string; title: string; evidence: string[] }[]; // for a human
  calls: number;
  modelSeconds: number;
}

export interface RepairInput {
  mode: RepairMode;
  budget: RepairBudget;
  call: ModelCall;
  base: Project;
  originalSource: string;
  systemPrompt: string;
  userPrompt: string;
  firstRaw: string;
  wsRoot: string;
  opts?: CheckOptions;
  now?: () => number;
  log?: (event: string, data: unknown) => void;
}

interface Candidate {
  files: AnswerFile[];
  raw: string; // what the model "said" (for the next conversation)
  check: AnswerCheck; // after keepNewVersions
  checkBefore: AnswerCheck; // before keepNewVersions (what Direction 2 sent)
  renamed: string[];
  score: number;
}

const fmt = (c: AnswerCheck) => c.problems.map((p) => `${p.kind}: ${p.message}`);
const violations = (c: AnswerCheck) => (c.report ? c.report.issues.filter((i) => i.severity === "violation").length : Infinity);

function evaluate(inp: RepairInput, files: AnswerFile[], raw: string): Candidate {
  const own = keepNewFields(inp.base, files);
  files = own.files;
  const before = checkAnswer(inp.base, inp.originalSource, files, inp.opts);
  const k = keepNewVersions(inp.base, inp.originalSource, files, before, inp.opts);
  return { files: k.files, raw, check: k.check, checkBefore: before, renamed: [...own.renamed, ...k.renamed], score: problemScore(k.check) };
}

// Run 11: before, a problem was "stuck" after ONE repair that did not fix it; resend often fixed the same kind of problem
// with its second call. Now a problem is stuck only after it was sent this many times.
export const MAX_TRIES = 2;

// A local fix (no model) must not bring any NEW problem. Rehearsal: the rename clickContent -> clickNewContent (names 80%
// alike) lowered the score (a missing method + a skipped step became one changed click), but it clicked another link.
const onlyFewer = (next: Candidate, best: Candidate) => {
  const old = new Set(best.check.problems.map(problemKey));
  return next.check.problems.every((p) => old.has(problemKey(p)));
};

// "Never worse": fewer problems by weight, and no more meaning violations.
export const isBetter = (next: Candidate | { score: number; check: AnswerCheck }, best: { score: number; check: AnswerCheck }) =>
  next.score < best.score && violations(next.check) <= violations(best.check);

// ---------- merging a partial answer (diagnosis mode: the model sends only the files it changes) ----------

const mainClass = (f: AnswerFile): string | undefined => {
  try {
    return readClasses(f.content, f.path)[0]?.name;
  } catch {
    return undefined;
  }
};
const isTestFile = (f: AnswerFile) => typeof f?.content === "string" && /@(Test|ParameterizedTest|RepeatedTest)\b/.test(f.content);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Methods and fields of `old` that `now` (a new version of the same class) left out are put back:
// the model was told it may send only what changes, and a left-out method must not disappear.
export function keepLeftOutMembers(old: string, now: string): string {
  let oc;
  let nc;
  try {
    oc = readClasses(old, "old.java")[0];
    nc = readClasses(now, "now.java")[0];
  } catch {
    return now;
  }
  if (!oc || !nc || oc.name !== nc.name) {return now;}
  const code = blankComments(old);
  const add: string[] = [];
  for (const f of oc.fields) {
    if (nc.fields.some((x) => x.name === f.name)) {continue;}
    const m = code.match(new RegExp(`[^;{}]*\\b${esc(f.type)}\\s+${esc(f.name)}\\s*(?:=[^;]*)?;`));
    if (m) {add.push(old.slice(m.index!, m.index! + m[0].length).replace(/^\s*\n/, ""));}
  }
  for (const m of oc.methods) {
    if (m.isConstructor || nc.methods.some((x) => x.name === m.name && x.params.length === m.params.length)) {continue;}
    let start = m.bodyOffset - 2;
    while (start >= 0 && !";{}".includes(code[start])) {start--;}
    add.push(old.slice(start + 1, m.bodyOffset + m.body.length + 1).replace(/^\s*\n/, ""));
  }
  // imports of the old file that the new one does not have
  const imports = [...old.matchAll(/^\s*import\s+[\w.*\s]+;/gm)].map((m) => m[0].trim()).filter((i) => !now.includes(i));
  let out = now;
  if (add.length) {
    const end = blankComments(out).lastIndexOf("}");
    if (end > 0) {out = out.slice(0, end) + "\n" + add.map((a) => a.replace(/\s+$/, "")).join("\n\n") + "\n" + out.slice(end);}
  }
  if (imports.length) {
    const pkg = out.match(/^\s*package\s+[\w.]+\s*;[^\n]*\n/m);
    const at = pkg ? pkg.index! + pkg[0].length : 0;
    out = out.slice(0, at) + imports.join("\n") + "\n" + out.slice(at);
  }
  return out;
}

export function mergeAnswerFiles(prev: AnswerFile[], patch: AnswerFile[]): AnswerFile[] {
  const out = prev.map((f) => ({ ...f }));
  for (const p of Array.isArray(patch) ? patch : []) {
    if (typeof p?.content !== "string" || typeof p?.path !== "string") {continue;}
    if (isTestFile(p)) {
      const i = out.findIndex(isTestFile);
      if (i >= 0) {out[i] = { ...p };} else {out.push({ ...p });}
      continue;
    }
    const name = mainClass(p);
    const i = out.findIndex((f) => !isTestFile(f) && name !== undefined && mainClass(f) === name);
    if (i >= 0) {out[i] = { path: p.path, content: keepLeftOutMembers(out[i].content, p.content) };} else {out.push({ ...p });}
  }
  return out;
}

// ---------- local fixes (no model call) ----------

function renameCall(files: AnswerFile[], from: string, to: string): AnswerFile[] {
  return files.map((f) => (isTestFile(f) ? { ...f, content: f.content.replace(new RegExp(`(\\.\\s*)${esc(from)}(\\s*\\()`, "g"), `$1${to}$2`) } : f));
}

// Another method of the same object, on one line of the test.
function swapCall(files: AnswerFile[], s: { line: number; from: string; to: string }): AnswerFile[] {
  return files.map((f) => {
    if (f !== answerTest(files)) {return f;}
    const lines = f.content.split("\n");
    lines[s.line - 1] = (lines[s.line - 1] ?? "").replace(new RegExp(`(\\.\\s*)${esc(s.from)}(\\s*\\(\\s*\\))`), `$1${s.to}$2`);
    return { ...f, content: lines.join("\n") };
  });
}

function dropLine(files: AnswerFile[], line: number): AnswerFile[] {
  return files.map((f) => {
    if (f !== answerTest(files)) {return f;}
    const lines = f.content.split("\n");
    lines.splice(line - 1, 1);
    return { ...f, content: lines.join("\n") };
  });
}

// ---------- the loop ----------

export async function repairAnswer(inp: RepairInput): Promise<{ data: any | undefined; check?: AnswerCheck; record: RepairRecord }> {
  const now = inp.now ?? Date.now;
  const log = inp.log ?? (() => {});
  const rec: RepairRecord = {
    mode: inp.mode, budget: inp.budget, problemsFirst: [], localFixes: [], rounds: [], stuck: [], stopReason: "", problemsLeft: [], left: [], calls: 0, modelSeconds: 0,
  };
  const started = now();
  const timeLeft = () => inp.budget.maxMinutes <= 0 || now() - started < inp.budget.maxMinutes * 60_000;

  let best: Candidate | undefined;
  let last: { raw: string; check?: AnswerCheck } | undefined; // the latest answer (resend mode talks about it)
  try {
    const first = parseAnswer(inp.firstRaw);
    if (first.fixes.length) {rec.firstJsonFixes = first.fixes;}
    best = evaluate(inp, first.data?.files ?? [], inp.firstRaw);
    rec.problemsFirst = fmt(best.checkBefore);
    rec.scoreFirst = best.score;
    last = { raw: inp.firstRaw, check: best.checkBefore };
  } catch (e: any) {
    rec.firstError = String(e?.message ?? e);
    last = { raw: inp.firstRaw };
  }

  // local fixes (diagnosis mode only): first, and again after each accepted repair (it may bring new invented names).
  // A refused rename is remembered: from then on diagnose() sends that problem to the model (run 11: it stayed "local"
  // forever, was never sent, and the missing method spread to 7 later tests).
  const refused = new Set<string>();
  const noLocal = { noRename: refused, noDrop: refused };
  const localFixes = () => {
    if (!best || inp.mode !== "diagnosis") {return;}
    for (;;) { // one at a time: a fix changes the line numbers of the test
      const cur: Candidate = best;
      const d = diagnose(new Evidence(inp.base, cur.files, cur.check, inp.wsRoot), noLocal).find((x) => x.route === "local");
      if (!d) {return;}
      const what = d.swap ? `${d.cause}: ${d.swap.from} -> ${d.swap.to}` : d.rename ? `${d.cause}: ${d.rename.from} -> ${d.rename.to}` : `${d.cause}: removed ${d.key.slice("extra-step:".length)}`;
      const c = evaluate(inp, d.swap ? swapCall(cur.files, d.swap) : d.rename ? renameCall(cur.files, d.rename.from, d.rename.to) : dropLine(cur.files, d.dropLine!), cur.raw);
      if (isBetter(c, cur) && onlyFewer(c, cur)) {
        best = { ...c, renamed: [...cur.renamed, ...c.renamed] };
        rec.localFixes.push(what);
      } else {
        refused.add(d.key);
        (rec.refusedLocalFixes ??= []).push(what);
      }
    }
  };
  localFixes();
  const tries = new Map<string, number>();
  let notUsed: string[] = []; // why the last repair was refused (new problems): the next request says it

  for (let n = 1; ; n++) {
    if (best && !best.check.problems.length) {rec.stopReason = "no problems"; break;}
    if (rec.calls >= inp.budget.maxCalls) {rec.stopReason = "call budget used"; break;}
    if (!timeLeft()) {rec.stopReason = "time budget used"; break;}

    // what to send
    let messages: ChatMessage[];
    let sent: Diagnosis[] = [];
    let sentKeys: string[] = [];
    if (!best) {
      messages = [
        { role: "system", content: inp.systemPrompt },
        { role: "user", content: inp.userPrompt },
        { role: "assistant", content: last!.raw },
        { role: "user", content: `Your answer is not valid JSON (${rec.firstError}). Send the complete answer again, as valid JSON in the same format. Escape every " and \\ inside strings.` },
      ];
      sentKeys = ["broken-json"];
    } else if (inp.mode === "resend") {
      const ps = last?.check?.problems?.length ? last.check.problems : best.checkBefore.problems;
      const base = inp.base;
      messages = [
        { role: "system", content: inp.systemPrompt },
        { role: "user", content: inp.userPrompt },
        { role: "assistant", content: last!.check?.problems?.length ? last!.raw : best.raw },
        { role: "user", content: buildFollowUp(ps, base, classesInProblems(ps, base), inp.wsRoot) },
      ];
      sentKeys = ps.map(problemKey);
    } else {
      const ev = new Evidence(inp.base, best.files, best.check, inp.wsRoot);
      sent = diagnose(ev, noLocal).filter((d) => d.route === "model" && !rec.stuck.includes(d.key)).slice(0, 6);
      if (!sent.length) {rec.stopReason = "only problems left that the model cannot fix or that came back"; break;}
      sentKeys = sent.flatMap((d) => [d.key, ...(d.covers ?? [])]);
      messages = [
        { role: "system", content: inp.systemPrompt },
        { role: "user", content: inp.userPrompt },
        { role: "assistant", content: JSON.stringify({ files: best.files }) },
        { role: "user", content: buildRepairMessage(sent, ev.testText, notUsed) },
      ];
    }

    const round: RepairRound = {
      n, sent: sentKeys, causes: {}, seconds: 0, promptChars: messages.reduce((a, m) => a + m.content.length, 0), scoreBefore: best?.score ?? Infinity, accepted: false,
    };
    for (const d of sent) {round.causes[d.cause] = (round.causes[d.cause] ?? 0) + 1;}
    round.request = messages[messages.length - 1].content;
    rec.rounds.push(round);
    rec.calls++;
    const t = now();
    try {
      const answer = await inp.call(messages);
      round.seconds = Math.round((now() - t) / 1000);
      round.raw = answer.raw;
      round.answerChars = answer.raw.length;
      round.usage = answer.usage;
      const parsed = parseAnswer(answer.raw);
      if (parsed.fixes.length) {round.jsonFixes = parsed.fixes;}
      const files = parsed.data?.files ?? [];
      const merged = best && inp.mode === "diagnosis" ? mergeAnswerFiles(best.files, files) : files;
      const c = evaluate(inp, merged, answer.raw);
      round.scoreAfter = c.score;
      last = { raw: answer.raw, check: c.checkBefore };
      if (!best || (inp.mode === "resend" ? c.score < best.score : isBetter(c, best))) {
        best = c;
        round.accepted = true;
        notUsed = [];
        localFixes();
      } else if (inp.mode === "diagnosis") {
        const known = new Set(best.check.problems.map(problemKey));
        notUsed = c.check.problems.filter((p) => !known.has(problemKey(p)) && p.kind !== "conflict" && p.kind !== "copied-element").map((p) => p.message).slice(0, 4);
      }
    } catch (e: any) {
      round.seconds = Math.round((now() - t) / 1000);
      round.error = String(e?.message ?? e);
      if (typeof e?.raw === "string") {round.raw = e.raw;}
      // resend: the next round talks about the broken answer again (the simple way)
    }
    rec.modelSeconds += round.seconds;
    log("repair:round", { n, accepted: round.accepted, before: round.scoreBefore, after: round.scoreAfter, error: round.error });

    // stop rule (diagnosis): a problem that is still there after the model answered about it MAX_TRIES times is not
    // sent again (a broken answer is no answer: it does not count as a try)
    if (inp.mode === "diagnosis" && best && round.scoreAfter !== undefined) {
      const still = new Set(best.check.problems.map(problemKey));
      for (const k of sentKeys) {
        tries.set(k, (tries.get(k) ?? 0) + 1);
        if (still.has(k) && tries.get(k)! >= MAX_TRIES && !rec.stuck.includes(k)) {rec.stuck.push(k);}
      }
    }
  }

  if (best) {
    rec.problemsLeft = fmt(best.check);
    rec.scoreFinal = best.score;
    if (best.renamed.length) {rec.keptVersions = best.renamed;}
    const ev = new Evidence(inp.base, best.files, best.check, inp.wsRoot);
    rec.left = diagnose(ev, noLocal).map((d) => ({ key: d.key, cause: d.cause, route: rec.stuck.includes(d.key) ? "stuck" : d.route, title: d.title, evidence: d.evidence }));
  }
  if (!best) {return { data: undefined, record: rec };}
  // the files as the rest of POMify expects them (the answer object of the model, with the chosen files)
  const data = { ...(safeData(best.raw) ?? {}), files: best.files };
  return { data, check: best.check, record: rec };
}

function safeData(raw: string): any {
  try {
    return parseAnswer(raw).data;
  } catch {
    return undefined;
  }
}

export { answerTest };

// A short part of the VS Code report: what was repaired, and what a human must look at.
export function formatRepairMarkdown(rec: RepairRecord | undefined): string {
  if (!rec || (!rec.rounds.length && !rec.localFixes.length && !rec.left.length && !rec.firstJsonFixes)) {return "";}
  const lines = ["", "## Repair of the model answer", ""];
  lines.push(`Mode: ${rec.mode}. Model calls: ${rec.calls} of ${rec.budget.maxCalls} (${rec.modelSeconds} s). Stopped: ${rec.stopReason}.`);
  if (rec.firstJsonFixes?.length) {lines.push(`- Broken JSON repaired without the model: ${rec.firstJsonFixes.join(", ")}`);}
  for (const f of rec.localFixes) {lines.push(`- Repaired without the model: ${f}`);}
  rec.rounds.forEach((r) => lines.push(`- Call ${r.n}: sent ${r.sent.length} problem(s), ${r.error ? `error: ${r.error}` : r.accepted ? "answer used (better)" : "answer not used (not better)"}`));
  const left = rec.left.filter((l) => l.route !== "skip");
  if (left.length) {
    lines.push("", "### Left for you", "");
    for (const l of left) {
      lines.push(`- ${l.title}${l.route === "stuck" ? " (came back after a repair)" : ""}`);
      for (const e of l.evidence) {lines.push(`  - ${e}`);}
    }
  }
  return lines.join("\n");
}
