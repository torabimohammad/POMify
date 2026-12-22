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
// its checks were deleted) and if no OTHER test of the project changes its steps. An answer that cannot be used
// (broken JSON, nothing changed, meaning worse) is asked again inside the same budget (gtopom.repairMaxCalls).
// "diagnosis" also repairs every other wrong element it can without the model, and it uses a model repair only when
// the named problem is really gone or the test is closer to the original (experiment 15, docs/20).
// One call of repairFromRun = one round; the user (or the experiment) runs the tests again.
import { describe } from "../intent/compare.js";
import { normLocator, Project, traceTestClass } from "../intent/evaluate.js";
import { checkIntent, traceSource } from "../intent/index.js";
import { blankComments, readClasses, readStatements } from "../intent/javaText.js";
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
// Extra checks are harmless, and so is clearing a field before typing. Other extra steps can break the test.
const harmful = (x) => !/^(assert|clear )/.test(x.summary);
// Lines of the test that do ONLY the invented steps: they can be removed without the model.
function removableLines(ev, extras) {
    const lines = [...new Set(extras.map((x) => x.line))];
    const alone = (line) => {
        const here = (ev.generated?.events ?? []).filter((e) => e.where.line === line);
        return extras.every((x) => x.cls === ev.testClass) && here.length > 0 && here.length === ev.report.extra.filter((x) => x.line === line && x.cls === ev.testClass).length;
    };
    return lines.length && lines.every(alone) ? lines : undefined;
}
function inventedStep(ev, extras, evidence, step) {
    const lines = removableLines(ev, extras);
    for (const x of extras.slice(0, 3)) {
        evidence.push(`Line ${x.line} of ${x.cls} does a step the original test does not do: ${x.text} (${x.summary}).`);
        const b = methodBody(ev.project, x.via[x.via.length - 1]);
        if (b) {
            evidence.push(`Your method ${x.via[x.via.length - 1]}: ${b}`);
        }
    }
    return {
        cause: "invented-step", route: lines ? "local" : "model", step, evidence,
        title: `The new test does ${extras.length > 1 ? "steps" : "a step"} the original test does not do: ${extras.slice(0, 3).map((x) => x.summary).join(", ")}`,
        action: "Remove this extra step. If a method does an original step AND the extra step, the test must call a method that does only the original step. Do not remove any original step.",
        fix: lines ? { kind: "remove", lines } : undefined,
        target: { steps: [], extras: extras.map((x) => x.summary) },
    };
}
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
        return inventedStep(ev, [place.extra], evidence);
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
            evidence.push(`Original element: ${readable(oLoc)}. Your code uses: ${readable(gLoc)}.`);
            return {
                target: { steps: [e.id], extras: [] },
                cause: check ? "check-reads-other-thing" : "wrong-element", route: "local", step: e.id, evidence, fix: { kind: "locator", from: gLoc, to: oLoc },
                title: `Step ${e.id} ${check ? "reads" : "uses"} another element than the original test`,
                action: `Use exactly the element of the original line: ${readable(oLoc)} (the same locator, not a similar one). The original line: ${e.original.text}`,
            };
        }
        return {
            target: { steps: [e.id], extras: [] },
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
    // steps the original test does not do, before the failing step (experiment 15: these were taken for "a human must look")
    const events = ev.generated?.events ?? [];
    const at = events.findIndex((x) => x.where.line === gen.line && describe(x) === gen.summary);
    const extras = report.extra.filter((x) => harmful(x) && (x.line < gen.line
        || (x.line === gen.line && at >= 0 && events.findIndex((y) => y.where.line === x.line && describe(y) === x.summary) < at)));
    if (!before.length && extras.length) {
        return inventedStep(ev, extras, evidence, e.id);
    }
    if (before.length) {
        for (const b of before.slice(0, 3)) {
            evidence.push(`Earlier step ${b.id} is not like the original (${b.status}): ${b.original.text}`);
        }
        for (const x of extras.slice(0, 2)) {
            evidence.push(`Line ${x.line} also does a step the original test does not do: ${x.text} (${x.summary})`);
        }
        return {
            target: { steps: before.slice(0, 3).map((b) => b.id), extras: [] },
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
// Some locators are only names our checker uses ("the selected option of ...", "a td inside ..."): never Java code.
const SELECTED = "::selected";
const isRealLocator = (loc) => !loc.endsWith(SELECTED) && !loc.includes(" >> ");
const readable = (loc) => (loc.endsWith(SELECTED) ? `the selected option of ${loc.slice(0, -SELECTED.length)} (new Select(...).getFirstSelectedOption())` : loc);
export function byCode(loc) {
    if (!isRealLocator(loc)) {
        return undefined;
    }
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
// The locator is a field that other methods use too: change it only inside one method ("UsersPage.getStatus").
export function replaceLocatorInMethod(files, pageMethod, from, to) {
    const code = byCode(to);
    const [cls, name] = pageMethod.split(".");
    if (!code) {
        return undefined;
    }
    for (const f of files) {
        let c;
        try {
            c = readClasses(f.content, f.path).find((x) => x.name === cls);
        }
        catch {
            continue;
        }
        const m = c?.methods.filter((x) => x.name === name) ?? [];
        if (!c || m.length !== 1) {
            continue;
        }
        const fields = c.fields.filter((x) => {
            const by = x.initializer?.trim().match(/^By\.(\w+)\(\s*("(?:[^"\\\n]|\\.)*")\s*\)$/);
            try {
                return !!by && !!BY_KIND[by[1]] && normLocator(BY_KIND[by[1]], JSON.parse(by[2])) === from;
            }
            catch {
                return false;
            }
        });
        if (fields.length !== 1) {
            continue;
        }
        const start = m[0].bodyOffset;
        const body = f.content.slice(start, start + m[0].body.length);
        const next = body.replace(new RegExp(`(?<![\\w."])(?:this\\.)?${fields[0].name}\\b(?!\\s*\\()`, "g"), () => code);
        if (next === body) {
            continue;
        }
        return files.map((x) => (x === f ? { ...f, content: f.content.slice(0, start) + next + f.content.slice(start + m[0].body.length) } : x));
    }
    return undefined;
}
// Page Object methods called in one line of the test (a check does not record them): "postsPage.getText()" -> PostsPage.getText
function calledOn(files, text) {
    const names = new Set([...text.matchAll(/\.\s*(\w+)\s*\(/g)].map((m) => m[1]));
    return files.filter((f) => !isTestFile(f)).flatMap((f) => {
        try {
            return readClasses(f.content, f.path).flatMap((c) => c.methods.filter((m) => names.has(m.name)).map((m) => `${c.name}.${m.name}`));
        }
        catch {
            return [];
        }
    });
}
// One test line calls a method that does an original step AND an invented step: copies of that method, each without one
// statement, and the test line calls the copy (or a method that already does just that). The caller checks which is right.
export function withoutOneStatement(files, line, text) {
    const t = testOf(files);
    const targets = calledOn(files, text);
    if (!t || targets.length !== 1) {
        return [];
    }
    const [cls, name] = targets[0].split(".");
    const file = files.find((f) => { try {
        return readClasses(f.content, f.path).some((c) => c.name === cls);
    }
    catch {
        return false;
    } });
    const c = readClasses(file.content, file.path).find((x) => x.name === cls);
    const methods = c.methods.filter((m) => m.name === name);
    const testLines = t.content.split("\n");
    const call = new RegExp(`(\\.\\s*)${name}(\\s*\\()`, "g");
    if (methods.length !== 1 || (testLines[line - 1]?.match(call) ?? []).length !== 1) {
        return [];
    }
    const m = methods[0];
    const sts = readStatements(m.body, m.bodyOffset);
    if (sts.length < 2 || sts.some((s) => s.conditional)) {
        return [];
    }
    const norm = (s) => s.replace(/\s+/g, "");
    const out = [];
    for (const s of sts) {
        if (!/^(this\.)?\w+\s*\./.test(s.text) && !/^\w+\s*\(/.test(s.text)) {
            continue;
        } // only calls, never a declaration or return
        const semi = file.content.indexOf(";", s.offset + s.text.replace(/;$/, "").length);
        if (semi < 0) {
            continue;
        }
        const from = s.offset - m.bodyOffset;
        const body = (m.body.slice(0, from).replace(/[ \t]*$/, "") + m.body.slice(semi + 1 - m.bodyOffset).replace(/^[ \t]*\r?\n/, ""));
        const same = c.methods.find((x) => !x.isConstructor && x.params.length === m.params.length && norm(x.body) === norm(body));
        const only = body.trim().match(/^(?:this\.)?driver\s*\.\s*findElement\(\s*(?:this\.)?(\w+)\s*\)\s*\.\s*click\(\)\s*;$/);
        const base = only ? `click${only[1][0].toUpperCase()}${only[1].slice(1)}` : `${name}Only`;
        let next = same?.name ?? base;
        for (let i = 2; !same && c.methods.some((x) => x.name === next); i++) {
            next = `${base}${i}`;
        }
        let content = file.content;
        if (!same) {
            const at = content.lastIndexOf(name, m.bodyOffset);
            const head = content.slice(content.lastIndexOf("\n", at) + 1, m.bodyOffset).replace(new RegExp(`\\b${name}(\\s*\\()`), `${next}$1`);
            const end = m.bodyOffset + m.body.length + 1; // after the closing bracket
            const nl = content.includes("\r\n") ? "\r\n" : "\n";
            content = `${content.slice(0, end)}${nl}${nl}${head}${body}}${content.slice(end)}`;
        }
        const lines = [...testLines];
        lines[line - 1] = lines[line - 1].replace(call, `$1${next}$2`);
        out.push({ name: `${cls}.${next}`, files: files.map((f) => (f === t ? { ...f, content: lines.join("\n") } : f === file ? { ...f, content } : f)) });
    }
    return out;
}
// Remove whole lines of the test (only simple one-line calls).
export function removeLines(files, lines) {
    const t = testOf(files);
    if (!t) {
        return undefined;
    }
    const all = t.content.split("\n");
    if (!lines.every((l) => /^\s*[\w.]+(\([^;]*\))?(\.\w+\([^;]*\))*;\s*(\/\/.*)?$/.test(all[l - 1] ?? "") && !/^\s*return\b/.test(all[l - 1]))) {
        return undefined;
    }
    const content = all.filter((_, i) => !lines.includes(i + 1)).join("\n");
    return files.map((f) => (f === t ? { ...f, content } : f));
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
// Is the named problem gone? No target = the meaning check cannot see it (e.g. a list position): the next test run decides.
function solved(target, before, after) {
    if (!target) {
        return true;
    }
    const first = (s) => s.replace(/xpath:\((.+)\)\[1\]/, "xpath:$1"); // findElement takes the first match anyway
    const count = (r, s) => r.extra.filter((x) => x.summary === s).length;
    return target.steps.every((id) => {
        const e = after.stepMap.find((x) => x.id === id);
        return !!e && (e.status === "kept" || (!!e.generated && first(e.generated.summary) === e.original.summary));
    }) && [...new Set(target.extras)].every((s) => count(after, s) <= count(before, s) - target.extras.filter((x) => x === s).length);
}
const keptIds = (r) => r.stepMap.filter((e) => e.status === "kept").map((e) => e.id);
export async function repairFromRun(inp) {
    const now = inp.now ?? Date.now;
    const budget = inp.budget ?? { maxCalls: 2, maxMinutes: 30 };
    const t = testOf(inp.files);
    const testClass = t ? readClasses(t.content, t.path)[0]?.name ?? inp.failure.cls : inp.failure.cls;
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
    const evidenceOf = (files) => {
        const project = withFiles(inp.base, files);
        const test = testOf(files);
        return {
            project, report: checkIntent(project, inp.originalSource, test?.content ?? "", test?.path), testClass, failure: fail, frames,
            original: traceSource(project, inp.originalSource, "ORIGINAL.java"), generated: test ? traceSource(project, test.content, test.path) : undefined,
        };
    };
    const start = evidenceOf(inp.files);
    const rec = {
        mode: inp.mode, test: testClass, failure: { type: inp.failure.type, message: inp.failure.message.slice(0, 600), kind: fail.kind, loc: fail.loc, frames },
        calls: 0, scoreBefore: meaningScore(start.report), verdictBefore: start.report.verdict, accepted: false, result: "", changed: [],
    };
    const done = (c, how) => {
        rec.accepted = true;
        rec.scoreAfter = c.score;
        rec.verdictAfter = c.report.verdict;
        rec.otherTestsChanged = undefined;
        rec.changed = c.files.filter((f, i) => f.content !== inp.files[i]?.content || f.path !== inp.files[i]?.path).map((f) => f.path);
        rec.result = how;
        return { files: c.files, record: rec };
    };
    // ----- without the model -----
    let cur = { files: inp.files, report: start.report, score: rec.scoreBefore, others: [] };
    let d;
    let hasLocal = false;
    if (inp.mode === "diagnosis") {
        d = diagnoseRun(start);
        const { fix, target, ...rest } = d;
        rec.diagnosis = { ...rest, fix: fix ? JSON.stringify(fix) : undefined };
        if (d.route === "human") {
            rec.result = "stopped: a human must look (the failing step is exactly like the original)";
            return { record: rec };
        }
        const fixes = [];
        const refused = [];
        // use a local fix only if no step gets lost and no other test changes; "closer" = the meaning score must get better
        const use = (files, what, closer) => {
            const c = files ? checkFiles(inp, files) : undefined;
            const lost = c ? keptIds(cur.report).filter((id) => !keptIds(c.report).includes(id)) : [];
            if (c && !c.others.length && !lost.length && (closer ? c.score < cur.score : c.score <= cur.score)) {
                cur = c;
                fixes.push(what);
                return true;
            }
            refused.push(what + (!c ? " (could not apply)" : ` (meaning ${c.score} vs ${cur.score}${lost.length ? `, breaks ${lost.join(", ")}` : ""}${c.others.length ? `, changes ${c.others.join(", ")}` : ""})`));
            return false;
        };
        // the wait first: it uses a line number of the failing test
        let fixed = false;
        if (fix?.kind === "wait") {
            fixed = use(insertWait(cur.files, fix.line, fix.ms), `${d.cause}: wait ${fix.ms} ms before line ${fix.line}`, false);
        }
        // then EVERY wrong element of the test, not only the one that failed first
        const tried = new Set();
        for (let again = true; again;) {
            again = false;
            const ev = evidenceOf(cur.files);
            for (const e of ev.report.stepMap) {
                const from = locOf(eventAt(ev.generated, e.generated));
                const to = locOf(eventAt(ev.original, e.original));
                if (e.status === "kept" || tried.has(e.id) || !from || !to || from === to) {
                    continue;
                }
                tried.add(e.id);
                const what = `${e.kind === "check" ? "check-reads-other-thing" : "wrong-element"} (${e.id}): ${from} -> ${to}`;
                const n = refused.length;
                const inMethod = () => [...[...e.generated.via].reverse(), ...calledOn(cur.files, e.generated.text)].some((v) => {
                    const files = replaceLocatorInMethod(cur.files, v, from, to);
                    return !!files && use(files, `${what}, only in ${v}`, true);
                });
                if (use(replaceLocator(cur.files, from, to), what, true) || inMethod()) {
                    refused.length = n;
                    again = true;
                    break;
                }
            }
        }
        // and the invented steps up to the failing line: remove the line, or call a copy of the method without that step
        const failLine = frames.find((f) => f.cls === testClass)?.line ?? 0;
        const gone = new Set();
        for (let again = true; again;) {
            again = false;
            const ev = evidenceOf(cur.files);
            for (const x of ev.report.extra.filter((y) => harmful(y) && y.cls === testClass && y.line <= failLine)) {
                const id = `${x.text}|${x.summary}`;
                if (gone.has(id)) {
                    continue;
                }
                gone.add(id);
                const what = `invented-step: ${x.summary} (${x.text})`;
                const lines = removableLines(ev, [x]);
                const n = refused.length;
                if ((lines && use(removeLines(cur.files, lines), `${what} removed`, true))
                    || withoutOneStatement(cur.files, x.line, x.text).some((v) => use(v.files, `${what} -> ${v.name}`, true))) {
                    refused.length = n;
                    again = true;
                    break;
                }
                refused.splice(n, refused.length - n, `${what} (could not remove)`);
            }
        }
        hasLocal = fixes.length > 0;
        if (hasLocal) {
            rec.localFix = fixes.join("; ");
        }
        if (refused.length) {
            rec.refusedLocalFix = refused.join("; ");
        }
        if (hasLocal && (fixed || (target && solved(target, start.report, cur.report)))) {
            return done(cur, "repaired without the model");
        }
        // the model sees the state after the local fixes
        if (hasLocal && testOf(cur.files)?.content.split("\n").length === t?.content.split("\n").length) {
            const next = diagnoseRun(evidenceOf(cur.files));
            if (next.route !== "human") {
                d = next;
            }
        }
    }
    // ----- with the model: the same context and the same budget for both modes; only the request differs -----
    const base = cur;
    const request = d ? buildDiagnosisRequest(d) : buildResendRequest(inp.failure, frames);
    rec.request = request;
    const t0 = now();
    let why = "";
    while (rec.calls < budget.maxCalls && (!budget.maxMinutes || !rec.calls || now() - t0 < budget.maxMinutes * 60000)) {
        const again = why ? `\n\nYour last answer was not used: ${why}\nSend a corrected answer.` : "";
        const messages = [
            { role: "system", content: inp.systemPrompt },
            { role: "user", content: buildRunContext(inp.originalSource, base.files) + "\n\n" + request + again },
        ];
        rec.calls++;
        let raw;
        try {
            const answer = await inp.call(messages);
            raw = answer.raw;
            rec.usage = { input: (rec.usage?.input ?? 0) + (answer.usage?.input ?? 0), output: (rec.usage?.output ?? 0) + (answer.usage?.output ?? 0) };
        }
        catch (e) {
            rec.error = String(e?.message ?? e);
            if (typeof e?.raw === "string") {
                rec.raw = e.raw;
            }
            rec.result = "model error";
            break;
        }
        finally {
            rec.seconds = Math.round((now() - t0) / 1000);
        }
        rec.raw = raw;
        const no = (result, text) => {
            why = text;
            rec.result = `answer not used: ${result}`;
            (rec.notUsed ??= []).push({ why: result, raw });
        };
        let patch;
        try {
            patch = (parseAnswer(raw).data?.files ?? []).filter((f) => typeof f?.content === "string" && typeof f?.path === "string");
        }
        catch (e) {
            no("it is not valid JSON", `it is not valid JSON (${String(e?.message ?? e).slice(0, 200)}). Inside "content", write every " of the Java code as \\" and every line break as \\n.`);
            continue;
        }
        const merged = keepPaths(base.files, mergeAnswerFiles(base.files, patch)).map((f) => ({ ...f, content: fixMechanicalJava(f.content).source }));
        // the same order as the input, new files at the end (so "changed" compares the same file)
        const ordered = [...base.files.map((f) => merged.find((m) => m.path === f.path) ?? f), ...merged.filter((m) => !base.files.some((f) => f.path === m.path))];
        const c = checkFiles(inp, ordered);
        rec.scoreAfter = c?.score;
        rec.verdictAfter = c?.report.verdict;
        rec.otherTestsChanged = c?.others.length ? c.others : undefined;
        if (!c) {
            no("no test in it", "there is no test class in it.");
        }
        else if (!c.files.some((f, i) => f.content !== base.files[i]?.content)) {
            no("nothing changed", "the files are the same as before, so the test fails again.");
        }
        else if (c.others.length) {
            no("it changes other tests", `it changes what other tests do (${c.others.join(", ")}). Add a new method instead of changing a method they use.`);
        }
        else if (c.score > base.score) {
            no("the test meaning got worse", "the test no longer does every step and check of the original test (same elements, same values, same order).");
        }
        else if (c.files.some((f) => f.content.includes(`${SELECTED}"`))) {
            no("impossible locator", `"${SELECTED}" is not a real locator. Use new Select(...).getFirstSelectedOption().`);
        }
        else if (d && c.score >= base.score && !solved(d.target, base.report, c.report)) {
            const open = [
                ...c.report.stepMap.filter((e) => d.target.steps.includes(e.id) && e.status !== "kept").map((e) => `step ${e.id} is still not like the original: ${e.original.text}${e.generated ? ` (your code: ${readable(e.generated.summary)})` : " (your code does not do it)"}`),
                ...[...new Set(d.target.extras)].filter((s) => c.report.extra.some((x) => x.summary === s)).map((s) => `the extra step is still there: ${s}`),
            ];
            no("the named problem is still there", open.join("; ") + ".");
        }
        else {
            return done(c, "repaired by the model");
        }
    }
    if (hasLocal) {
        // the local fixes are safe and bring the test closer to the original: keep them
        return done(base, `partly repaired without the model; still open: ${d?.title ?? ""}${rec.result ? ` (${rec.result})` : ""}`);
    }
    if (!rec.calls) {
        rec.result = "stopped: no model calls allowed (gtopom.repairMaxCalls)";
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
        for (const n of r.notUsed ?? []) {
            lines.push(`- Model answer not used: ${n.why}`);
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