// src/repair/diagnose.ts
// Direction 3: for every problem of an answer, find the CAUSE, the EVIDENCE that helps to repair it, and the ACTION:
//   local = POMify repairs it itself (no model call),
//   model = a short, focused request to the model (only this evidence),
//   skip  = not worth a model call (design-only problems; method conflicts are handled by keepNewVersions).
//   joined = part of another diagnosis (a missing step that a missing method should do): sent with that one.
//
// Runs 08-10 showed that the one Direction 2 follow-up fixes most problems, but it sends every problem as one line
// and asks for the complete answer again: the model then breaks parts that were right (14-32 new problems per run).
import { blankComments } from "../intent/javaText.js";
import { summarizePage } from "../suite/pageContext.js";
import { mergeAnswerIntoProject } from "../suite/suiteCheck.js";
export const problemKey = (p) => p.key ?? `${p.kind}:${p.member ?? p.message}`;
const isTest = (src) => /@(Test|ParameterizedTest|RepeatedTest|BeforeEach|BeforeAll)\b/.test(src);
// The test file of an answer (the last one, like the suite check).
export function answerTest(files) {
    const tests = (Array.isArray(files) ? files : []).filter((f) => typeof f?.content === "string" && /@(Test|ParameterizedTest|RepeatedTest)\b/.test(f.content));
    return tests[tests.length - 1];
}
// Similarity of two names: 1 = equal, 0 = nothing in common (Levenshtein, case ignored).
export function nameSimilarity(a, b) {
    a = a.toLowerCase();
    b = b.toLowerCase();
    if (a === b) {
        return 1;
    }
    const d = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        let prev = d[0];
        d[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const tmp = d[j];
            d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = tmp;
        }
    }
    return 1 - d[b.length] / Math.max(a.length, b.length, 1);
}
// "type "admin" into id:x" and "type "{user}" into id:x" are the same step for a method with parameters.
const shape = (summary) => summary.replace(/"[^"]*"/g, '""').trim();
export class Evidence {
    files;
    check;
    wsRoot;
    methods;
    project;
    testText;
    testLines;
    constructor(base, files, check, wsRoot) {
        this.files = files;
        this.check = check;
        this.wsRoot = wsRoot;
        this.project = mergeAnswerIntoProject(base, files).project;
        this.testText = answerTest(files)?.content ?? "";
        this.testLines = this.testText.split(/\r?\n/);
    }
    // All public methods of the Page Objects (after the merge) and the steps each one does.
    allMethods() {
        if (this.methods) {
            return this.methods;
        }
        this.methods = [];
        for (const [name, c] of this.project.classes) {
            if (isTest(c.source)) {
                continue;
            }
            try {
                const s = summarizePage(this.project, name, this.wsRoot);
                for (const m of s?.methods ?? []) {
                    this.methods.push({ cls: name, signature: m.signature, does: m.does });
                }
            }
            catch {
                // only a help
            }
        }
        return this.methods;
    }
    // Methods that do exactly one step, and it is this step (values may be parameters).
    candidatesFor(summary) {
        const want = shape(summary);
        return this.allMethods()
            .filter((m) => m.does.length === 1 && !m.does[0].startsWith("(maybe)") && shape(m.does[0]) === want)
            .slice(0, 3)
            .map((m) => `${m.cls}.${m.signature.replace(/^[^(]*?(\w+\s*\()/, "$1")}`);
    }
    methodsOf(cls) {
        return this.allMethods()
            .filter((m) => m.cls === cls)
            .map((m) => `${m.cls}.${m.signature}${m.does.length ? ` does: ${m.does.join("; ")}` : ""}`);
    }
    step(id) {
        return id ? this.check.report?.stepMap.find((s) => s.id === id) : undefined;
    }
    // Line of the TEST where a generated step happens (the step itself, or the call of the Page Object method that does it).
    testLineOf(s) {
        const g = s?.generated;
        if (!g) {
            return undefined;
        }
        if (g.cls === this.check.testClass) {
            return g.line;
        }
        const outer = g.via[0]?.split(".")[1];
        if (!outer) {
            return undefined;
        }
        const code = blankComments(this.testText).split(/\r?\n/);
        const i = code.findIndex((l) => new RegExp(`\\.\\s*${outer}\\s*\\(`).test(l));
        return i >= 0 ? i + 1 : undefined;
    }
    line(n) {
        return n && this.testLines[n - 1] !== undefined ? `your test line ${n}: ${this.testLines[n - 1].trim()}` : "";
    }
    // Test lines of the nearest kept steps before and after `id` (where a missing step belongs in the new test).
    keptAround(id) {
        const map = this.check.report?.stepMap ?? [];
        const i = map.findIndex((s) => s.id === id);
        let before = 0;
        let after = Infinity;
        for (let j = i - 1; j >= 0; j--) {
            const n = map[j].status === "kept" ? this.testLineOf(map[j]) : undefined;
            if (n) {
                before = n;
                break;
            }
        }
        for (let j = i + 1; i >= 0 && j < map.length; j++) {
            const n = map[j].status === "kept" ? this.testLineOf(map[j]) : undefined;
            if (n) {
                after = n;
                break;
            }
        }
        return { before, after };
    }
    // The nearest kept step before `id`, and where the new test does it: "put the missing step after this line".
    anchorBefore(id) {
        const map = this.check.report?.stepMap ?? [];
        const i = map.findIndex((s) => s.id === id);
        for (let j = i - 1; j >= 0; j--) {
            const n = this.testLineOf(map[j]);
            if (map[j].status === "kept" && n) {
                return `The step before it (${map[j].id}: ${map[j].original.summary}) is done at ${this.line(n)}.`;
            }
        }
        return "";
    }
}
const orig = (s) => `Original test line ${s.original.line}: ${s.original.text.trim()}   (${s.id}: ${s.original.summary})`;
// One diagnosis per problem of the answer.
// opts.noRename: keys of invented names whose local rename was refused (it made other things worse): the model must fix them.
export function diagnose(ev, opts = {}) {
    const out = [];
    const callLines = new Map(); // method-not-written -> test lines that call it
    const seen = new Set();
    const listed = new Set(); // classes whose method list was already shown
    for (const p of ev.check.problems) {
        if (seen.has(problemKey(p))) {
            continue;
        } // the same call can be reported twice
        seen.add(problemKey(p));
        const d = { key: problemKey(p), kind: p.kind, cause: p.kind, route: "model", title: "", evidence: [], action: "", message: p.message };
        const s = ev.step(p.step);
        const use = (summary) => {
            const c = ev.candidatesFor(summary);
            if (c.length) {
                d.evidence.push(`Existing method${c.length > 1 ? "s" : ""} that do${c.length > 1 ? "" : "es"} exactly this step: ${c.join(", ")}`);
            }
            return c.length > 0;
        };
        switch (p.kind) {
            case "missing-method": {
                const call = p.call;
                const similar = call
                    ? ev.project.get(call.cls)?.methods
                        .filter((m) => !m.isConstructor && m.params.length === call.argc)
                        .map((m) => ({ name: m.name, sim: nameSimilarity(m.name, call.method) }))
                        .filter((x) => x.sim >= 0.8)
                        .sort((a, b) => b.sim - a.sim) ?? []
                    : [];
                if (call && similar.length && (similar.length === 1 || similar[0].sim > similar[1].sim) && !opts.noRename?.has(d.key)) {
                    d.cause = "invented-name";
                    d.route = "local";
                    d.rename = { from: call.method, to: similar[0].name };
                    d.title = `The test calls ${call.cls}.${call.method}, which does not exist; ${call.cls}.${similar[0].name} does.`;
                    d.action = `call ${similar[0].name} instead (POMify does this itself).`;
                    break;
                }
                d.cause = "method-not-written";
                d.title = call ? `The test calls ${call.cls}.${call.method} (${call.argc} parameter${call.argc === 1 ? "" : "s"}), but nobody wrote this method.` : p.message;
                const calls = call ? ev.testLines.flatMap((l, k) => (new RegExp(`\\.\\s*${call.method}\\s*\\(`).test(l) ? [k + 1] : [])) : [];
                if (calls.length) {
                    d.evidence.push(`It is called at ${calls.map((n) => ev.line(n)).join(" and at ")}`);
                }
                callLines.set(d, calls);
                if (call && !listed.has(call.cls)) {
                    listed.add(call.cls);
                    const known = ev.methodsOf(call.cls);
                    if (known.length) {
                        d.evidence.push(`What ${call.cls} has now:`, ...known.map((k) => `  - ${k}`));
                    }
                }
                d.action = call ? `write ${call.method} in ${call.cls} and send the complete ${call.cls} file, or call an existing method that does exactly the needed steps.` : "write the method or call an existing one.";
                break;
            }
            case "unknown-class":
                d.cause = "class-not-written";
                d.title = p.message.split(".")[0] + ".";
                d.action = "send the complete file of this class, or use an existing Page Object.";
                break;
            case "skipped-step":
                d.cause = "step-left-out";
                if (!s) {
                    d.title = p.message;
                    d.action = "add the step.";
                    break;
                }
                d.title = `${s.id} is missing: the new test never does "${s.original.summary}".`;
                d.evidence.push(orig(s));
                {
                    const a = ev.anchorBefore(s.id);
                    if (a) {
                        d.evidence.push(a);
                    }
                }
                d.action = use(s.original.summary) ? "call that method at the right place (right after the step before it)." : "add a Page Object method that does exactly this step, and call it at the right place.";
                break;
            case "wrong-reuse":
            case "wrong-step": {
                if (!s) {
                    d.title = p.message;
                    d.action = "do exactly the original step.";
                    break;
                }
                const where = ev.testLineOf(s);
                const inMethod = s.generated && s.generated.cls !== ev.check.testClass ? ` (inside ${s.generated.via[s.generated.via.length - 1] ?? s.generated.cls}, line ${s.generated.line}: ${s.generated.text.trim()})` : "";
                d.cause = p.kind === "wrong-reuse" ? "reused-method-does-other-step" : s.kind === "check" ? "check-reads-other-thing" : "wrong-element-or-value";
                d.title = `${s.id} is done differently: it must be "${s.original.summary}", your answer does "${s.generated?.summary ?? "?"}".`;
                d.evidence.push(orig(s));
                if (where) {
                    d.evidence.push(`It is done at ${ev.line(where)}${inMethod}`);
                }
                else if (inMethod) {
                    d.evidence.push(`It is done${inMethod}`);
                }
                if (s.notes.length) {
                    d.evidence.push(`Difference: ${s.notes.join("; ")}`);
                }
                const has = use(s.original.summary);
                d.action = p.kind === "wrong-reuse"
                    ? `do not use that method for this step; ${has ? "call the method above" : "write a NEW method with a new name that does exactly the original step"}.`
                    : `${has ? "call the method above, or " : ""}change the code so it does exactly the original step: the same locator, the same value, the same comparison. Do not change an existing method of the project: write a new one with a new name.`;
                break;
            }
            case "extra-step":
                d.cause = "invented-step";
                d.title = "The answer does a step that the original test does not do.";
                d.evidence.push(p.message.replace(/ Remove it\.$/, ""));
                d.action = "remove this step (or the call that does it). Do not add steps that are not in the original test.";
                break;
            case "lost-wait": {
                d.cause = "wait-dropped";
                d.title = "A wait (Thread.sleep) of the original test is missing.";
                const map = ev.check.report?.stepMap ?? [];
                for (const m of p.message.matchAll(/line (\d+)(?: \((\d+) ms\))?/g)) {
                    const at = Number(m[1]);
                    const before = map.filter((x) => x.original.line < at && x.original.cls === ev.check.report?.originalTest).pop();
                    const n = ev.testLineOf(before);
                    d.evidence.push(`Original line ${at}: Thread.sleep(${m[2] ?? "…"})${before ? `, right after ${before.id} (${before.original.summary})` : ""}${n ? `; ${before.id} is done at ${ev.line(n)}` : ""}`);
                }
                d.action = "add each wait with the same time right after the same step (keep the waits that are already there).";
                break;
            }
            case "not-refactored":
                d.cause = "selenium-left-in-test";
                d.title = p.message.split(". Move")[0] + ".";
                d.action = "move these steps into Page Object methods and call them; the test must not use driver.findElement or By.";
                break;
            case "no-test":
                d.cause = "test-missing";
                d.title = "The answer has no test class.";
                d.action = "send the refactored test.";
                break;
            case "conflict":
            case "copied-element":
                d.route = "skip";
                d.cause = p.kind === "conflict" ? "existing-method-kept" : "copied-element";
                d.title = p.message;
                break;
        }
        out.push(d);
    }
    joinMissingSteps(ev, out, callLines);
    return out;
}
// Run 11 (AssignCategory): the test called NavigationMenu.clickContent(), which nobody wrote, exactly where the original
// test clicks "Content" and opens the first post (S5, S6). These are ONE cause: the missing method should do the missing
// steps. Sent as separate problems, the model added other code and the method stayed missing. So: a missing step whose
// place in the new test (between the kept steps around it) holds a call of a missing method is joined into that method.
function joinMissingSteps(ev, out, callLines) {
    for (const [m, lines] of callLines) {
        if (!lines.length || m.route !== "model") {
            continue;
        }
        const byCall = new Map(); // call line -> the missing steps at its place
        for (const d of out) {
            if (d.cause !== "step-left-out" || d.route !== "model") {
                continue;
            }
            const s = ev.step(d.key.startsWith("skipped-step:") ? d.key.slice("skipped-step:".length) : undefined);
            if (!s) {
                continue;
            }
            const { before, after } = ev.keptAround(s.id);
            const at = lines.find((n) => n > before && n < after);
            if (at === undefined) {
                continue;
            }
            d.route = "joined";
            d.joinedInto = m.key;
            (m.covers ??= []).push(d.key);
            byCall.set(at, [...(byCall.get(at) ?? []), s]);
        }
        if (!byCall.size) {
            continue;
        }
        const call = m.title.match(/calls (\w+)\.(\w+)/);
        for (const [at, steps] of byCall) {
            m.evidence.push(`At ${ev.line(at)} the original test does these steps, and your answer does not do them anywhere:`, ...steps.map((s) => `  ${orig(s)}`));
        }
        const one = [...byCall.values()].map((ss) => ss.map((s) => s.original.summary).join(" | "));
        const same = one.every((x) => x === one[0]);
        m.action = call
            ? `write ${call[2]} in ${call[1]} so that ${byCall.size > 1 && same ? "ONE call does exactly the steps of one place" : "it does exactly these steps"} (the same locators and values, in this order), and send the complete ${call[1]} file.`
            : "write the method so that it does exactly these steps.";
    }
}
// The focused repair request (diagnosis mode).
export function buildRepairMessage(ds, testText) {
    const lines = [
        "Your answer was checked against the original test and the project. Most of it is right: keep it.",
        "Repair ONLY the problems below. For each one you get the cause, the evidence and what to do.",
        "",
    ];
    ds.forEach((d, i) => {
        lines.push(`${i + 1}. ${d.title}`);
        for (const e of d.evidence) {
            lines.push(`   ${e}`);
        }
        lines.push(`   What to do: ${d.action}`, "");
    });
    if (testText) {
        lines.push("Your current test, with line numbers:");
        testText.split(/\r?\n/).forEach((l, i) => lines.push(`${String(i + 1).padStart(3)}| ${l}`));
        lines.push("");
    }
    lines.push("Answer in the same JSON format, but send ONLY the files you change. Each file you send must be complete (the whole class).", "Files you do not send stay as they are. Do not change existing methods of the project: add new ones with new names.");
    return lines.join("\n");
}
//# sourceMappingURL=diagnose.js.map