// src/repair/runRepair.ts
// Direction 3, Part B: repair from the REAL test run.
//
// Some mistakes only show when the converted test runs against the application (wrong table row, a dropped wait,
// a list position that does not exist). The user runs the tests as usual (e.g. `mvn test`); POMify reads the
// surefire report and repairs ONE failure per converted test, in one of two modes with the same budget:
//   "resend"    = the simple loop: send the error message and the stack back, ask for the complete answer again.
//   "diagnosis" = the place of the failure (stack line in the test) -> the step of the original test -> cause:
//                 a local fix when it is clear (the original element, the original wait; no model call),
//                 a focused model request with the original line as evidence, or STOP when the step is exactly
//                 the original one (then the cause is outside this test: a human must look).
// Both modes: a change is used only if the meaning check does not get worse (otherwise a test could "pass" because
// its checks were deleted) and if no OTHER test of the project changes its steps.
// One call of repairFromRun = one round (at most one model call); the user (or the experiment) runs the tests again.
import { describe } from "../intent/compare.js";
import { normLocator, Project, traceTestClass } from "../intent/evaluate.js";
import { checkIntent, traceSource } from "../intent/index.js";
import { blankComments, readClasses } from "../intent/javaText.js";
import { fixMechanicalJava } from "../suite/javaFixes.js";
import { parseAnswer } from "./answerJson.js";
import { mergeAnswerFiles } from "./repairLoop.js";
const unxml = (s) => s.replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#10;/g, "\n").replace(/&#13;/g, "\r").replace(/&amp;/g, "&");
// All failed test cases of one surefire XML report.
export function readSurefire(xml) {
    const out = [];
    for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
        const bad = (m[2] ?? "").match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
        if (!bad) {
            continue;
        }
        const attr = (src, n) => unxml(src.match(new RegExp(`\\b${n}="([^"]*)"`))?.[1] ?? "");
        const body = (bad[3] ?? "").replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");
        out.push({
            cls: attr(m[1], "classname").replace(/^.*\./, ""),
            name: attr(m[1], "name"),
            kind: bad[1],
            type: attr(bad[2], "type"),
            message: attr(bad[2], "message"),
            stack: /<!\[CDATA\[/.test(bad[3] ?? "") ? body : unxml(body),
        });
    }
    return out;
}
// Stack lines of our own classes (test + Page Objects), from the top (where it broke) down.
export function framesOf(stack, ours) {
    const out = [];
    for (const m of stack.matchAll(/^\s*at\s+([\w$.]+)\.([\w$<>]+)\(([\w$]+)\.java:(\d+)\)/gm)) {
        const cls = m[1].split(".").pop().split("$")[0];
        if (ours(cls)) {
            out.push({ cls, method: m[2], line: Number(m[4]) });
        }
    }
    return out;
}
const SELECTOR_KIND = {
    "css selector": "css", xpath: "xpath", id: "id", name: "name", "link text": "linkText",
    "partial link text": "partialLinkText", "tag name": "tagName", "class name": "className",
};
const BY_KIND = {
    id: "id", name: "name", xpath: "xpath", cssSelector: "css", linkText: "linkText",
    partialLinkText: "partialLinkText", className: "className", tagName: "tagName",
};
export function parseFailure(f) {
    const msg = f.message || f.stack.split("\n")[0] || "";
    const text = `${f.type.replace(/^.*\./, "")}: ${msg.split("\n")[0].slice(0, 300)}`;
    const nf = msg.match(/Unable to locate element: \{"method":"([^"]+)","selector":"((?:[^"\\]|\\.)*)"\}/);
    if (nf) {
        let v = nf[2];
        try {
            v = JSON.parse(`"${v}"`);
        }
        catch { /* keep */ }
        const kind = SELECTOR_KIND[nf[1]] ?? nf[1];
        if (kind === "css") {
            v = v.replace(/\\(.)/g, "$1");
        }
        return { kind: "not-found", loc: normLocator(kind, v), text };
    }
    const to = msg.match(/By\.(\w+): ([\s\S]+?) \(tried for/);
    if (to || /TimeoutException/.test(f.type)) {
        return { kind: "timeout", loc: to && BY_KIND[to[1]] ? normLocator(BY_KIND[to[1]], to[2]) : undefined, text };
    }
    const as = msg.match(/expected: <([\s\S]*?)> but was: <([\s\S]*?)>/);
    if (as) {
        return { kind: "assert", expected: as[1], actual: as[2], text };
    }
    if (/AssertionFailedError|AssertionError/.test(f.type)) {
        return { kind: "assert", text };
    }
    if (/Index \d+ out of bounds for length \d+/.test(msg) || /IndexOutOfBounds/.test(f.type)) {
        return { kind: "index", text };
    }
    if (/click intercepted|not currently visible|not interactable|ElementNotInteractable|ElementClickIntercepted|stale element/i.test(msg + f.type)) {
        return { kind: "blocked", text };
    }
    return { kind: "other", text };
}
// ---------- projects with changed files ----------
export function withFiles(base, files) {
    const p = new Project();
    for (const [n, c] of base.classes) {
        p.classes.set(n, c);
    }
    for (const f of files) {
        try {
            for (const c of readClasses(f.content, f.path)) {
                p.classes.set(c.name, c);
            }
        }
        catch { /* unreadable file: the check will show it */ }
    }
    return p;
}
const isTestFile = (f) => /@(Test|ParameterizedTest|RepeatedTest)\b/.test(f.content);
export const testOf = (files) => files.find(isTestFile);
// Lower is better: meaning violations weigh 10, every original step that is not kept 1, every extra step 1.
export function meaningScore(r) {
    const v = r.issues.filter((i) => i.severity === "violation").length;
    return v * 10 + r.stepMap.filter((e) => e.status !== "kept").length + r.counts.extra;
}
// Steps of every OTHER test that uses one of the changed classes, before and after: a repair for one test must not
// change what another test does (Direction 2: shared Page Objects).
export function otherTestsChanged(base, after, changedClasses, testClass, skip = []) {
    const out = [];
    const steps = (p, name, src) => {
        try {
            const t = traceTestClass(p, name, src);
            return t.events.map(describe).join("\n") + "\n" + t.waits.length;
        }
        catch {
            return "?";
        }
    };
    for (const [name, c] of base.classes) {
        if (name === testClass || skip.includes(name)) {
            continue;
        }
        if (!c.methods.some((m) => /@(Test|ParameterizedTest|RepeatedTest)\b/.test(m.annotations))) {
            continue;
        }
        if (!changedClasses.some((x) => new RegExp(`\\b${x}\\b`).test(c.source))) {
            continue;
        }
        if (steps(base, name, c.source) !== steps(after, name, c.source)) {
            out.push(name);
        }
    }
    return out;
}
export function findPlace(report, testClass, frames, fail) {
    const tf = frames.find((f) => f.cls === testClass);
    if (!tf) {
        return undefined;
    }
    const pf = frames.find((f) => f.cls !== testClass);
    const pageMethod = pf ? `${pf.cls}.${pf.method}` : undefined;
    let cands = [
        ...report.stepMap.filter((e) => e.generated && e.generated.line === tf.line && e.generated.cls === testClass)
            .map((e) => ({ entry: e, summary: e.generated.summary, via: e.generated.via, check: e.kind === "check" })),
        ...report.extra.filter((x) => x.line === tf.line && x.cls === testClass)
            .map((x) => ({ extra: x, summary: x.summary, via: x.via, check: /^assert/.test(x.summary) })),
    ];
    const narrow = (keep) => {
        const n = cands.filter(keep);
        if (n.length) {
            cands = n;
        }
    };
    if (pageMethod) {
        narrow((c) => c.via.includes(pageMethod));
    }
    if (fail.loc) {
        narrow((c) => c.summary.includes(fail.loc));
    }
    if (fail.kind === "assert") {
        narrow((c) => c.check);
    }
    else if (fail.kind !== "index") {
        narrow((c) => !c.check);
    }
    const pick = cands.find((c) => c.extra || c.entry.status !== "kept") ?? cands[0];
    return { testLine: tf.line, pageMethod, entry: pick?.entry, extra: pick?.extra };
}
const locOf = (e) => (e?.type === "action" ? e.loc : e?.type === "check" ? e.check.obs?.loc : undefined);
const eventAt = (t, side) => side ? t?.events.find((e) => e.where.line === side.line && describe(e) === side.summary) : undefined;
function methodBody(project, pageMethod) {
    if (!pageMethod) {
        return undefined;
    }
    const [cls, name] = pageMethod.split(".");
    const m = project.get(cls)?.methods.find((x) => x.name === name);
    return m ? m.body.replace(/\s+/g, " ").trim().slice(0, 500) : undefined;
}
export function diagnoseRun(ev) {
    const { report, failure: fail } = ev;
    const place = findPlace(report, ev.testClass, ev.frames, fail);
    const evidence = [`The test failed when it ran: ${fail.text}`];
    if (!place || (!place.entry && !place.extra)) {
        const top = ev.frames[0];
        if (top) {
            evidence.push(`It failed in ${top.cls}.${top.method} (line ${top.line}).`);
        }
        return {
            cause: "unknown-place", route: "model", title: "The test failed outside the steps POMify can map", evidence,
            action: "Find the cause from the error and fix it. Keep every step and check of the original test exactly.",
        };
    }
    const gen = place.entry?.generated ?? place.extra;
    evidence.push(`It failed at line ${place.testLine} of ${ev.testClass}: ${gen.text}${place.pageMethod ? ` (inside ${place.pageMethod})` : ""}.`);
    const body = methodBody(ev.project, place.pageMethod);
    if (body) {
        evidence.push(`Your method ${place.pageMethod}: ${body}`);
    }
    if (place.extra) {
        return {
            cause: "invented-step", route: "model", title: `The new test does a step the original test does not do: ${place.extra.summary}`, evidence,
            action: "Remove this step. Each method must do only steps of the original test. Do not remove any original step.",
        };
    }
    const e = place.entry;
    evidence.push(`This is step ${e.id} of the original test, line ${e.original.line}: ${e.original.text}`);
    const oe = eventAt(ev.original, e.original);
    const ge = eventAt(ev.generated, e.generated);
    const oLoc = locOf(oe);
    const gLoc = locOf(ge);
    if (e.status !== "kept") {
        if (oLoc && gLoc && oLoc !== gLoc) {
            const check = e.kind === "check";
            evidence.push(`Original element: ${oLoc}. Your code uses: ${gLoc}.`);
            return {
                cause: check ? "check-reads-other-thing" : "wrong-element", route: "local", step: e.id, evidence, fix: { kind: "locator", from: gLoc, to: oLoc },
                title: `Step ${e.id} ${check ? "reads" : "uses"} another element than the original test`,
                action: `Use exactly the element of the original line: ${oLoc} (the same locator, not a similar one).`,
            };
        }
        return {
            cause: "value-changed", route: "model", step: e.id, evidence, title: `Step ${e.id} is not the same as in the original test`,
            action: `Make step ${e.id} do exactly what the original line does: ${e.original.text}`,
        };
    }
    // the step looks like the original one
    const genSrc = `${gen.text} ${body ?? ""}`;
    if (fail.kind === "index" || (/findElements|\.get\s*\(/.test(genSrc) && fail.kind === "assert")) {
        return {
            cause: "list-position", route: "model", step: e.id, evidence, title: `Step ${e.id} takes an element from a list by position, and that position is wrong`,
            action: `Do not use a list (findElements) with a position. Use exactly the locator of the original line: ${e.original.text}`,
        };
    }
    if (fail.kind === "not-found" || fail.kind === "timeout" || fail.kind === "blocked") {
        const steps = report.stepMap.filter((x) => x.generated);
        const i = steps.indexOf(e);
        const prevO = i > 0 ? steps[i - 1].original.line : 0;
        const prevG = i > 0 ? steps[i - 1].generated.line : 0;
        const ow = (ev.original?.waits ?? []).filter((w) => w.where.line > prevO && w.where.line < e.original.line);
        const gw = (ev.generated?.waits ?? []).filter((w) => w.where.line > prevG && w.where.line <= e.generated.line);
        if (ow.length && !gw.length) {
            const ms = ow.reduce((a, w) => a + (w.kind === "sleep" && w.ms ? w.ms : 2000), 0);
            evidence.push(`The original test waits before this step: ${ow.map((w) => w.where.text).join(" ")}`);
            const sameLine = prevG === e.generated.line;
            return {
                cause: "wait-dropped", route: sameLine ? "model" : "local", step: e.id, evidence, fix: sameLine ? undefined : { kind: "wait", line: e.generated.line, ms },
                title: `Step ${e.id} runs before the page is ready: the wait of the original test was dropped`,
                action: `Put the wait of the original test back before step ${e.id} (${ow.map((w) => w.where.text).join(" ")}).`,
            };
        }
    }
    const before = report.stepMap.filter((x) => x.original.line < e.original.line && x.status !== "kept");
    if (before.length) {
        for (const b of before.slice(0, 3)) {
            evidence.push(`Earlier step ${b.id} is not like the original (${b.status}): ${b.original.text}`);
        }
        return {
            cause: "earlier-step-wrong", route: "model", step: e.id, evidence, title: `Step ${e.id} fails because an earlier step is not like the original test`,
            action: `Make the earlier step(s) ${before.slice(0, 3).map((b) => b.id).join(", ")} do exactly what the original lines do.`,
        };
    }
    return {
        cause: "same-as-original", route: "human", step: e.id, evidence,
        title: `Step ${e.id} is exactly like the original test, and still fails: the cause is outside this test (data from another test, the app state, or timing)`,
        action: "A human must look at it.",
    };
}
// ---------- local fixes ----------
const BY_CODE = {
    id: "id", name: "name", xpath: "xpath", css: "cssSelector", linkText: "linkText", partialLinkText: "partialLinkText", className: "className", tagName: "tagName",
};
export function byCode(loc) {
    const i = loc.indexOf(":");
    const code = BY_CODE[loc.slice(0, i)];
    return code ? `By.${code}(${JSON.stringify(loc.slice(i + 1))})` : undefined;
}
// Replace the ONE By.x("...") of the files that gives locator `from` with the original locator `to`.
export function replaceLocator(files, from, to) {
    const code = byCode(to);
    if (!code) {
        return undefined;
    }
    const re = /By\.(\w+)\(\s*("(?:[^"\\\n]|\\.)*")\s*\)/g;
    const hits = [];
    files.forEach((f, file) => {
        const clean = blankComments(f.content);
        for (const m of f.content.matchAll(re)) {
            if (clean.slice(m.index, m.index + 3) !== "By.") {
                continue;
            } // inside a comment
            let v;
            try {
                v = JSON.parse(m[2]);
            }
            catch {
                continue;
            }
            if (BY_KIND[m[1]] && normLocator(BY_KIND[m[1]], v) === from) {
                hits.push({ file, index: m.index, length: m[0].length });
            }
        }
    });
    if (hits.length !== 1) {
        return undefined;
    }
    const h = hits[0];
    return files.map((f, i) => (i === h.file ? { ...f, content: f.content.slice(0, h.index) + code + f.content.slice(h.index + h.length) } : f));
}
// Put a wait before a line of the test (the same form works in every method: no new "throws").
export function insertWait(files, line, ms) {
    const t = testOf(files);
    if (!t) {
        return undefined;
    }
    const lines = t.content.split("\n");
    if (line < 1 || line > lines.length) {
        return undefined;
    }
    const indent = lines[line - 1].match(/^\s*/)[0].replace(/\r/g, "");
    const cr = lines[line - 1].endsWith("\r") ? "\r" : "";
    lines.splice(line - 1, 0, `${indent}try { Thread.sleep(${ms}); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }${cr}`);
    return files.map((f) => (f === t ? { ...f, content: lines.join("\n") } : f));
}
// ---------- the model request ----------
export function buildRunContext(originalSource, files) {
    return [
        "The refactored test below was run against the real application, and it FAILED.",
        "",
        "ORIGINAL TEST (it passes; it is the reference for every step, element, value and check):",
        "```java",
        originalSource.trim(),
        "```",
        "",
        "CURRENT REFACTORED FILES (JSON):",
        JSON.stringify({ files }),
    ].join("\n");
}
export function buildResendRequest(failure, frames) {
    return [
        "The test failed with this error:",
        `${failure.type}: ${(failure.message || "").slice(0, 800)}`,
        ...frames.slice(0, 8).map((f) => `    at ${f.cls}.${f.method}(line ${f.line})`),
        "",
        "Fix the refactored files so that the test passes and still does every step and check of the original test",
        "(the same elements, the same values, the same order).",
        'Send the complete answer as JSON: {"files":[{"path":"...","content":"..."}]}, with ALL files, each file complete.',
    ].join("\n");
}
export function buildDiagnosisRequest(d) {
    return [
        "The test failed. POMify found the cause:",
        `Cause: ${d.title}`,
        "Evidence:",
        ...d.evidence.map((e) => `- ${e}`),
        `What to do: ${d.action}`,
        "",
        "Change only what is needed for this; keep every other step and check of the original test as it is.",
        'Send ONLY the files you change, as JSON: {"files":[{"path":"...","content":"..."}]}, each file complete.',
    ].join("\n");
}
function checkFiles(inp, files) {
    const t = testOf(files);
    if (!t) {
        return undefined;
    }
    const project = withFiles(inp.base, files);
    const report = checkIntent(project, inp.originalSource, t.content, t.path);
    const changed = files.filter((f, i) => f.content !== inp.files[i]?.content || f.path !== inp.files[i]?.path);
    const classes = changed.flatMap((f) => { try {
        return readClasses(f.content, f.path).map((c) => c.name);
    }
    catch {
        return [];
    } });
    const testClass = readClasses(t.content, t.path)[0]?.name ?? "";
    return { files, report, score: meaningScore(report), others: otherTestsChanged(inp.base, project, classes, testClass, inp.skipTests) };
}
// The model may send other paths: a class keeps the path it has on disk; a new class goes next to the others.
function keepPaths(prev, next) {
    const name = (f) => { try {
        return readClasses(f.content, f.path)[0]?.name;
    }
    catch {
        return undefined;
    } };
    const pagesDir = prev.find((f) => !isTestFile(f))?.path.replace(/[^/\\]+$/, "");
    return next.map((f) => {
        if (isTestFile(f)) {
            return { ...f, path: testOf(prev)?.path ?? f.path };
        }
        const old = prev.find((p) => !isTestFile(p) && name(p) !== undefined && name(p) === name(f));
        if (old) {
            return { ...f, path: old.path };
        }
        return pagesDir ? { ...f, path: pagesDir + (name(f) ?? "NewPage") + ".java" } : f;
    });
}
export async function repairFromRun(inp) {
    const now = inp.now ?? Date.now;
    const t = testOf(inp.files);
    const testClass = t ? readClasses(t.content, t.path)[0]?.name ?? inp.failure.cls : inp.failure.cls;
    const project = withFiles(inp.base, inp.files);
    const report = checkIntent(project, inp.originalSource, t?.content ?? "", t?.path);
    const ours = new Set([testClass]);
    for (const f of inp.files) {
        try {
            for (const c of readClasses(f.content, f.path)) {
                ours.add(c.name);
            }
        }
        catch { /* skip */ }
    }
    const frames = framesOf(inp.failure.stack, (c) => ours.has(c));
    const fail = parseFailure(inp.failure);
    const rec = {
        mode: inp.mode, test: testClass, failure: { type: inp.failure.type, message: inp.failure.message.slice(0, 600), kind: fail.kind, loc: fail.loc, frames },
        calls: 0, scoreBefore: meaningScore(report), verdictBefore: report.verdict, accepted: false, result: "", changed: [],
    };
    const done = (c, how) => {
        rec.accepted = true;
        rec.scoreAfter = c.score;
        rec.verdictAfter = c.report.verdict;
        rec.changed = c.files.filter((f, i) => f.content !== inp.files[i]?.content || f.path !== inp.files[i]?.path).map((f) => f.path);
        rec.result = how;
        return { files: c.files, record: rec };
    };
    // never worse: the meaning check is not worse, and no other test changes its steps
    const ok = (c) => !!c && c.score <= rec.scoreBefore && !c.others.length && c.files.some((f, i) => f.content !== inp.files[i]?.content);
    let d;
    if (inp.mode === "diagnosis") {
        d = diagnoseRun({ project, report, original: traceSource(withFiles(inp.base, inp.files), inp.originalSource, "ORIGINAL.java"), generated: t ? traceSource(withFiles(inp.base, inp.files), t.content, t.path) : undefined, testClass, failure: fail, frames });
        const { fix, ...rest } = d;
        rec.diagnosis = { ...rest, fix: fix ? JSON.stringify(fix) : undefined };
        if (d.route === "human") {
            rec.result = "stopped: a human must look (the failing step is exactly like the original)";
            return { record: rec };
        }
        if (d.route === "local" && d.fix) {
            const files = d.fix.kind === "locator" ? replaceLocator(inp.files, d.fix.from, d.fix.to) : insertWait(inp.files, d.fix.line, d.fix.ms);
            const what = d.fix.kind === "locator" ? `${d.cause}: ${d.fix.from} -> ${d.fix.to}` : `${d.cause}: wait ${d.fix.ms} ms before line ${d.fix.line}`;
            const c = files ? checkFiles(inp, files) : undefined;
            if (ok(c)) {
                rec.localFix = what;
                return done(c, "repaired without the model");
            }
            rec.refusedLocalFix = what + (c ? ` (meaning ${c.score} vs ${rec.scoreBefore}${c.others.length ? `, changes ${c.others.join(", ")}` : ""})` : " (could not apply)");
        }
    }
    // the same context for both modes; only the request differs
    const request = d ? buildDiagnosisRequest(d) : buildResendRequest(inp.failure, frames);
    const messages = [
        { role: "system", content: inp.systemPrompt },
        { role: "user", content: buildRunContext(inp.originalSource, inp.files) + "\n\n" + request },
    ];
    rec.request = request;
    rec.calls = 1;
    const t0 = now();
    try {
        const answer = await inp.call(messages);
        rec.seconds = Math.round((now() - t0) / 1000);
        rec.raw = answer.raw;
        rec.usage = answer.usage;
        const patch = (parseAnswer(answer.raw).data?.files ?? []).filter((f) => typeof f?.content === "string" && typeof f?.path === "string");
        const merged = keepPaths(inp.files, mergeAnswerFiles(inp.files, patch)).map((f) => ({ ...f, content: fixMechanicalJava(f.content).source }));
        // the same order as the input, new files at the end (so "changed" compares the same file)
        const ordered = [...inp.files.map((f) => merged.find((m) => m.path === f.path) ?? f), ...merged.filter((m) => !inp.files.some((f) => f.path === m.path))];
        const c = checkFiles(inp, ordered);
        if (ok(c)) {
            return done(c, "repaired by the model");
        }
        rec.scoreAfter = c?.score;
        rec.verdictAfter = c?.report.verdict;
        rec.otherTestsChanged = c?.others.length ? c.others : undefined;
        rec.result = !c ? "answer not used: no test in it" : c.others.length ? "answer not used: it changes other tests" : c.score > rec.scoreBefore ? "answer not used: the test meaning got worse" : "answer not used: nothing changed";
    }
    catch (e) {
        rec.seconds = Math.round((now() - t0) / 1000);
        rec.error = String(e?.message ?? e);
        if (typeof e?.raw === "string") {
            rec.raw = e.raw;
        }
        rec.result = "model error";
    }
    return { record: rec };
}
// Short part of the VS Code report.
export function formatRunRepairMarkdown(recs) {
    const lines = ["# POMify: repair from the test results", ""];
    if (!recs.length) {
        lines.push("No failed converted test was found in the test reports.");
    }
    for (const r of recs) {
        lines.push(`## ${r.test}`, "", `- Failure: ${r.failure.type.replace(/^.*\./, "")}: ${r.failure.message.split("\n")[0].slice(0, 200)}`);
        if (r.diagnosis) {
            lines.push(`- Cause: ${r.diagnosis.title}`, ...r.diagnosis.evidence.map((e) => `  - ${e}`));
        }
        if (r.localFix) {
            lines.push(`- Repaired without the model: ${r.localFix}`);
        }
        if (r.refusedLocalFix) {
            lines.push(`- Local fix not used: ${r.refusedLocalFix}`);
        }
        lines.push(`- Mode ${r.mode}, model calls ${r.calls}: ${r.result}${r.changed.length ? ` (${r.changed.join(", ")})` : ""}`, "");
    }
    lines.push("Run the tests again to see if the repair works.");
    return lines.join("\n");
}
//# sourceMappingURL=runRepair.js.map