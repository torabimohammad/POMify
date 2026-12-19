// src/suite/suiteCheck.ts
// Direction 2, fix 2: check the model's answer against the suite BEFORE any file is written.
//
// Experiment 03 showed that with a short list of existing Page Objects the model often writes too little:
//   - the test calls Page Object methods that the model never wrote (it thinks they exist),
//   - the test reuses an existing method that does other steps (wrong element),
//   - the model stops after login and leaves the rest as a comment,
//   - the model writes a new version of an existing method, which POMify's merge silently drops.
// Here we find these problems on "the project as it will be after the merge" (existing classes + the answer,
// merged like mergeJavaNonDestructive does: existing methods/fields win). The messages are written so that they
// can be sent back to the model once (one extra model call at most).
//
// Also here: add missing imports of Page Object classes to a test file (a mechanical fix, no model call).
import { blankComments, matchBracket, readClasses, splitTopLevel } from "../intent/javaText.js";
import { Project, normLocator } from "../intent/evaluate.js";
import { checkIntent } from "../intent/index.js";
import { formatPage, summarizePage } from "./pageContext.js";
const norm = (s) => blankComments(s).replace(/\s+/g, "");
const key = (name, argc) => `${name}/${argc}`;
// Copy of the project with the answer's classes merged in, like POMify's merge does:
// a new class is added; for an existing class only methods (name + parameter count) and fields that are new are added.
export function mergeAnswerIntoProject(base, files) {
    const project = new Project();
    const existing = new Set(); // "Class.method" that existed before this answer
    for (const [name, c] of base.classes) {
        project.classes.set(name, c);
        for (const m of c.methods) {
            existing.add(`${name}.${m.name}`);
        }
    }
    const conflicts = [];
    for (const f of files) {
        if (typeof f?.content !== "string" || !/\.java$/i.test(f.path ?? "")) {
            continue;
        }
        let classes;
        try {
            classes = readClasses(f.content, f.path);
        }
        catch {
            continue;
        }
        for (const c of classes) {
            const old = project.classes.get(c.name);
            if (!old || old.methods.length + old.fields.length === 0) {
                project.classes.set(c.name, c);
                continue;
            }
            if (/@(Test|ParameterizedTest|RepeatedTest)\b/.test(c.source) && !/@(Test|ParameterizedTest|RepeatedTest)\b/.test(old.source)) {
                continue;
            }
            const oldMethods = new Map(old.methods.map((m) => [key(m.name, m.params.length), m]));
            const oldFields = new Map(old.fields.map((x) => [x.name, x]));
            const addMethods = [];
            for (const m of c.methods) {
                if (m.isConstructor) {
                    continue;
                }
                const o = oldMethods.get(key(m.name, m.params.length));
                if (!o) {
                    addMethods.push(m);
                }
                else if (norm(o.body) !== norm(m.body)) {
                    conflicts.push({
                        kind: "conflict",
                        member: `${c.name}.${m.name}`,
                        message: `${c.name}.${m.name}(${m.params.join(", ")}) already exists and does other steps than your version. Your version is NOT used (existing methods are never changed). If you need your steps, give the method a NEW name and call that name.`,
                    });
                }
            }
            const addFields = [];
            for (const x of c.fields) {
                const o = oldFields.get(x.name);
                if (!o) {
                    addFields.push(x);
                }
                else if ((o.initializer ?? "") !== "" && x.initializer !== undefined && norm(o.initializer ?? "") !== norm(x.initializer)) {
                    conflicts.push({
                        kind: "conflict",
                        message: `Field ${c.name}.${x.name} already exists with another value (${(o.initializer ?? "").trim()}). Your value (${x.initializer.trim()}) is NOT used. Use a NEW field name for another element.`,
                    });
                }
            }
            // keep the existing source for existing members; new members keep their own offsets (only line numbers may be off)
            project.classes.set(c.name, { ...old, fields: [...old.fields, ...addFields], methods: [...old.methods, ...addMethods] });
        }
    }
    return { project, conflicts, existing };
}
// Words used with "new" in the test that look like a Page Object class but do not exist anywhere.
const PAGE_LIKE = /(Page|Component|Section|Form|Dialog|Modal|Menu|Bar|Panel|Row|Table)$/;
function unknownClasses(project, testSource) {
    const code = blankComments(testSource);
    const out = new Set();
    for (const m of code.matchAll(/\bnew\s+([A-Z]\w*)\s*\(/g)) {
        if (!project.get(m[1]) && PAGE_LIKE.test(m[1])) {
            out.add(m[1]);
        }
    }
    for (const m of code.matchAll(/\b([A-Z]\w*)\s+\w+\s*=/g)) {
        if (!project.get(m[1]) && PAGE_LIKE.test(m[1])) {
            out.add(m[1]);
        }
    }
    return [...out];
}
function isTestSource(src) {
    return /@(Test|ParameterizedTest|RepeatedTest)\b/.test(src);
}
// Existing "Class.method" names called on one line of the test, e.g. `draftPage.getDraftTitle(0)` -> DraftPage.getDraftTitle
// (the class of `draftPage` comes from its declaration in the test, or `new X(...).m(` on the line itself).
export function existingCalledOnLine(line, testSource, existing) {
    const code = blankComments(testSource);
    const out = [];
    for (const m of line.matchAll(/\bnew\s+(\w+)\s*\([^()]*\)\s*\.\s*(\w+)\s*\(/g)) {
        out.push(`${m[1]}.${m[2]}`);
    }
    for (const m of line.matchAll(/\b([a-z]\w*)\s*\.\s*(\w+)\s*\(/g)) {
        const decl = code.match(new RegExp(`\\b([A-Z]\\w*)\\s+${m[1]}\\s*[=;]`));
        if (decl) {
            out.push(`${decl[1]}.${m[2]}`);
        }
    }
    return [...new Set(out)].filter((x) => existing.has(x));
}
// ---------- copied elements (shared components) ----------
// Runs 04-07: the same element (settings Save button, menu links, tabs) was defined in up to 5 classes.
// A locator that the answer adds to a class, while another class already has it, is a copy.
const BY_KIND = {
    id: "id", name: "name", xpath: "xpath", cssSelector: "css", linkText: "linkText",
    partialLinkText: "partialLinkText", className: "className", tagName: "tagName",
};
const MAX_COPY_PROBLEMS = 6;
// Locators written in a Java source (fields and inline), with the field name when it is a field.
export function ownLocators(source) {
    const out = new Map();
    const code = blankComments(source);
    for (const m of code.matchAll(/\bBy\s*\.\s*(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) {
        const kind = BY_KIND[m[1]];
        if (!kind) {
            continue;
        }
        const loc = normLocator(kind, m[2].replace(/\\(.)/g, "$1"));
        const before = code.slice(Math.max(code.lastIndexOf(";", m.index), code.lastIndexOf("{", m.index)) + 1, m.index);
        const field = before.match(/(\w+)\s*=\s*$/)?.[1] ?? "";
        if (!out.has(loc) || (!out.get(loc) && field)) {
            out.set(loc, field);
        }
    }
    return out;
}
// `multi`: elements that are on several screens (from SUITE_MAP), e.g. a Save button with the same id on two forms.
// Each screen may have its own: telling the model to use the other page's button broke two tests in run 09.
export function copiedElements(base, files, multi = new Set()) {
    // where each element is defined now (Page Object classes only, not tests)
    const owners = new Map();
    for (const [name, c] of base.classes) {
        if (isTestSource(c.source)) {
            continue;
        }
        for (const [loc, field] of ownLocators(c.source)) {
            (owners.get(loc) ?? owners.set(loc, []).get(loc)).push({ cls: name, field });
        }
    }
    const problems = [];
    const addedBy = new Map(); // element -> answer classes that add it
    for (const f of files) {
        if (typeof f?.content !== "string" || !/\.java$/i.test(f.path ?? "") || isTestSource(f.content)) {
            continue;
        }
        let classes;
        try {
            classes = readClasses(f.content, f.path);
        }
        catch {
            continue;
        }
        for (const c of classes) {
            const had = ownLocators(base.get(c.name)?.source ?? "");
            for (const [loc, field] of ownLocators(c.source)) {
                if (had.has(loc) || multi.has(loc)) {
                    continue;
                }
                (addedBy.get(loc) ?? addedBy.set(loc, []).get(loc)).push(c.name);
                const other = (owners.get(loc) ?? []).find((o) => o.cls !== c.name);
                if (!other) {
                    continue;
                }
                problems.push({
                    kind: "copied-element",
                    message: `${c.name} adds the locator ${loc}${field ? ` (field ${field})` : ""}, but this element is already in ${other.cls}${other.field ? `.${other.field}` : ""}. Do not define the same element twice: call the method of ${other.cls} that uses it (or add a NEW method to ${other.cls}), and remove the copy from ${c.name}.`,
                });
            }
        }
    }
    for (const [loc, classes] of addedBy) {
        const set = [...new Set(classes)];
        if (set.length > 1 && !owners.has(loc)) {
            problems.push({
                kind: "copied-element",
                message: `The locator ${loc} is defined in ${set.join(" and ")}. Keep it in ONE class (a shared component class if many screens show it, e.g. a menu or tab bar) and call it from there.`,
            });
        }
    }
    return problems.slice(0, MAX_COPY_PROBLEMS);
}
// Check one model answer. `base` = the project on disk before this conversion.
export function checkAnswer(base, originalSource, files, opts = {}) {
    const list = Array.isArray(files) ? files : [];
    const tests = list.filter((f) => typeof f?.content === "string" && isTestSource(f.content));
    if (!tests.length) {
        return { problems: [{ kind: "no-test", message: "Your answer contains no test class. Send the refactored test too." }] };
    }
    const { project, conflicts, existing } = mergeAnswerIntoProject(base, list);
    const test = tests[tests.length - 1];
    const report = checkIntent(project, originalSource, test.content, test.path);
    const problems = [];
    for (const cls of unknownClasses(project, test.content)) {
        problems.push({ kind: "unknown-class", key: `unknown-class:${cls}`, message: `The test uses class ${cls}, but this class does not exist and is not in your answer. Write it (full Page Object file) or use an existing Page Object.` });
    }
    for (const i of report.issues) {
        if (i.code === "unresolved-call") {
            const call = i.message.match(/calls (\S+)\/(\d+)/);
            const what = call ? `${call[1]} (with ${call[2]} parameter${call[2] === "1" ? "" : "s"})` : i.message;
            const [cls, method] = (call?.[1] ?? "").split(".");
            const argc = Number(call?.[2] ?? -1);
            problems.push({ kind: "missing-method", key: `missing-method:${call ? `${call[1]}/${call[2]}` : i.message}`, call: call && method ? { cls, method, argc } : undefined, message: `The test calls ${what}, but this method does not exist and is not in your answer. Write this method in that Page Object and output the file.` });
        }
        // waits of the original test that are gone (experiment 06: dropped waits made "preserved" tests fail on the app)
        if (i.code === "lost-wait") {
            problems.push({ kind: "lost-wait", key: "lost-wait", message: `${i.message} Add Thread.sleep with the same time right after the same step (in the test, or at the end of the Page Object method that does that step).` });
        }
        // steps left as direct Selenium calls in the test (experiment 05: AddSiteSocialTest kept 5 such steps)
        if (i.code === "not-refactored" || i.code === "selenium-in-test") {
            problems.push({ kind: "not-refactored", key: "not-refactored", message: `${i.message} Move these steps into Page Object methods (existing ones that do exactly the same step, or new ones) and call them from the test. The test must not use driver.findElement or By.` });
        }
    }
    for (const s of report.stepMap) {
        if (s.status === "kept") {
            continue;
        }
        if (s.status === "missing") {
            if (s.kind === "action" && /^clear /.test(s.original.summary)) {
                continue;
            }
            problems.push({ kind: "skipped-step", key: `skipped-step:${s.id}`, step: s.id, message: `${s.id} is not done by the new test: ${s.original.summary} (original line ${s.original.line}: ${s.original.text.trim()}). Add it.` });
            continue;
        }
        // a changed step that comes from an EXISTING method = the method was reused, but it does other steps
        // (for a check, the value is read inside a method but the assert is in the test, so "via" is empty:
        //  then look at the methods called on the assert line)
        const via = s.generated?.via?.length ? s.generated.via : s.generated ? existingCalledOnLine(s.generated.text, test.content, existing) : [];
        const reused = via.filter((v) => existing.has(v));
        if (reused.length && (s.status === "locatorChanged" || s.status === "valueChanged" || s.status === "observationChanged")) {
            const m = reused[reused.length - 1];
            problems.push({
                kind: "wrong-reuse",
                key: `wrong-reuse:${s.id}`,
                step: s.id,
                message: `${s.id} must be: ${s.original.summary}. You reused ${m}, but it does: ${s.generated.summary}. This is another element/value. Do not use ${m} for this step: write a NEW method that does exactly the original step.`,
            });
        }
        else if (s.generated) {
            // the value is not known because a method is missing: that is reported already
            if (/ \? unknown /.test(` ${s.generated.summary} `) && problems.some((p) => p.kind === "missing-method" || p.kind === "unknown-class")) {
                continue;
            }
            // new code with a wrong element, value or check. Run 09: a new "Save" method clicked the button of another
            // page; nobody told the model, and 4 later tests reused the method.
            const by = via.length ? ` (in ${via[via.length - 1]})` : "";
            const why = s.notes.length ? ` Difference: ${s.notes.join("; ")}.` : "";
            problems.push({
                kind: "wrong-step",
                key: `wrong-step:${s.id}`,
                step: s.id,
                message: `${s.id} must be: ${s.original.summary} (original line ${s.original.line}: ${s.original.text.trim()}). Your answer does${by}: ${s.generated.summary}.${why} Do exactly the original step: the same locator, the same value, the same comparison.`,
            });
        }
    }
    // Direction 3: an invented action (not in the original test) was never sent to the model. Run 10: DeletePostTest clicked
    // the delete button twice and failed on the app. An extra clear() is harmless, extra checks are fine.
    for (const x of report.extra) {
        if (x.summary.startsWith("assert") || x.summary.startsWith("clear ")) {
            continue;
        }
        const where = x.via.length ? ` (in ${x.via[x.via.length - 1]})` : "";
        problems.push({
            kind: "extra-step",
            key: `extra-step:${x.summary}`,
            line: x.line,
            message: `Your answer does a step that the original test does not do${where}, line ${x.line}: ${x.summary} (${x.text.trim()}). Remove it.`,
        });
    }
    // A method conflict only matters when the new test uses that method (directly or through another method):
    // otherwise the old version stays, nothing calls the dropped one, and asking the model about it is noise.
    const used = new Set();
    for (const s of report.stepMap) {
        for (const v of s.generated?.via ?? []) {
            used.add(v);
        }
    }
    for (const x of report.extra) {
        for (const v of x.via) {
            used.add(v);
        }
    }
    const calledNames = new Set([...blankComments(test.content).matchAll(/\.\s*(\w+)\s*\(/g)].map((m) => m[1]));
    problems.push(...conflicts.filter((c) => !c.member || used.has(c.member) || calledNames.has(c.member.split(".")[1])));
    if (opts.copies) {
        problems.push(...copiedElements(base, list, opts.multi));
    }
    // lost waits and copies last: the meaning problems are more important for the model
    const rank = (p) => (p.kind === "lost-wait" ? 1 : p.kind === "copied-element" ? 2 : 0);
    problems.sort((a, b) => rank(a) - rank(b));
    return { problems, report, testClass: report.generatedTest };
}
// How bad an answer is (to choose between the first answer and the corrected one). Lower is better.
// A copied element is only a design problem: it never weighs more than a wrong step.
export function problemScore(c) {
    if (!c.report) {
        return 1_000;
    }
    const violations = c.report.issues.filter((i) => i.severity === "violation").length;
    // A copied element or a conflict alone does not make the test wrong. When a conflict does harm (the old method does other
    // steps), the check of the merged project already reports it as a wrong or skipped step. Run 10: a harmless conflict (the same
    // click, written another way) weighed as much as a wrong check, so the wrong first answer won the tie (SeeCategoryArticlesTest).
    const light = c.problems.filter((p) => p.kind === "copied-element" || p.kind === "conflict").length;
    return violations * 10 + (c.problems.length - light) + light / 10;
}
// Number of arguments of the call or declaration whose "(" is at `open`.
function argCount(code, open) {
    const close = matchBracket(code, open);
    return close < 0 ? -1 : splitTopLevel(code.slice(open + 1, close), ",", true).filter((x) => x.trim()).length;
}
// The model sends a method that already exists, with other steps. The merge keeps the old version, so the test would do
// the old steps. Run 09: one wrong "Save" method was used by 4 later tests, although the model sent a correct version 3 times.
// Here the new version gets its own name (clickSave -> clickSave2) and the new test calls that one. Only for methods the
// test calls, and only when the STEPS of the test get better (two texts of the same step are no reason). The existing method, and the tests that use it, do not change.
export function keepNewVersions(base, originalSource, files, check, opts = {}) {
    let best = { files, check, renamed: [] };
    for (const p of check.problems) {
        if (p.kind !== "conflict" || !p.member) {
            continue;
        }
        const [cls, method] = p.member.split(".");
        const next = renameNewVersion(base, best.files, cls, method);
        if (!next) {
            continue;
        }
        const c = checkAnswer(base, originalSource, next.files, opts);
        if (wrongSteps(c) < wrongSteps(best.check) && problemScore(c) < problemScore(best.check)) {
            best = { files: next.files, check: c, renamed: [...best.renamed, `${cls}.${method} -> ${next.name}`] };
        }
    }
    return best;
}
// The model sends a field that already exists, with another locator (contentRowLocator = row 3, but the project has row 1).
// The merge keeps the old value, so a NEW method that uses this field clicks the wrong element, although the model wrote it
// right (run 13: DeletePost, SetStickyPost). Here the new value gets its own field name, used by the methods that are new or
// changed in this answer. Methods that are the same as in the project keep the old field.
export function keepNewFields(base, files) {
    const renamed = [];
    const out = (Array.isArray(files) ? files : []).map((f) => {
        if (typeof f?.content !== "string" || !/\.java$/i.test(f.path ?? "") || isTestSource(f.content)) {
            return f;
        }
        let src = f.content;
        try {
            for (const mine of readClasses(f.content, f.path)) {
                const old = base.get(mine.name);
                for (const x of old ? mine.fields : []) {
                    const o = old.fields.find((y) => y.name === x.name);
                    if (!o?.initializer || !x.initializer || norm(o.initializer) === norm(x.initializer)) {
                        continue;
                    }
                    const now = readClasses(src, f.path).find((c) => c.name === mine.name); // offsets of the current text
                    const word = new RegExp(`(?<![\\w.])(this\\s*\\.\\s*)?${x.name}\\b(?!\\s*\\()`, "g");
                    const users = now.methods.filter((m) => !m.isConstructor && !m.params.includes(x.name) && hits(m.body, word).length
                        && !old.methods.some((p) => p.name === m.name && p.params.length === m.params.length && norm(p.body) === norm(m.body)));
                    if (!users.length) {
                        continue;
                    }
                    let name = "";
                    let there = false; // an earlier answer already has this field under the new name
                    for (let i = 2; !name; i++) {
                        const n = `${x.name}${i}`;
                        const same = [...now.fields, ...old.fields].filter((y) => y.name === n);
                        if (!same.length || same.every((y) => norm(y.initializer ?? "") === norm(x.initializer))) {
                            name = n;
                            there = now.fields.some((y) => y.name === n);
                        }
                    }
                    const decl = blankComments(src).match(new RegExp(`([ \\t]*)([^;{}\\n]*\\b)${x.name}\\s*=([^;]*);`));
                    if (!decl) {
                        continue;
                    }
                    // the old name keeps the old value (methods that did not change still use it); the new name gets the new value
                    const line = (n, value) => `${decl[1]}${decl[2]}${n} = ${value.trim()};`;
                    const edits = users.flatMap((m) => hits(m.body, word).map((h) => ({ at: m.bodyOffset + h, len: x.name.length, text: name })));
                    edits.push({ at: decl.index, len: decl[0].length, text: line(x.name, o.initializer) + (there ? "" : `\n${line(name, x.initializer)}`) });
                    for (const e of edits.sort((p, q) => q.at - p.at)) {
                        src = src.slice(0, e.at) + e.text + src.slice(e.at + e.len);
                    }
                    renamed.push(`${mine.name}.${x.name} -> ${name}`);
                }
            }
        }
        catch {
            return f;
        }
        return src === f.content ? f : { ...f, content: src };
    });
    return { files: out, renamed };
}
// Places of a field name in a method body, not inside strings (position of the name itself, after an optional "this.").
function hits(body, word) {
    const code = blankComments(body).replace(/"(?:[^"\\\n]|\\.)*"/g, (s) => " ".repeat(s.length));
    return [...code.matchAll(word)].map((m) => m.index + (m[1]?.length ?? 0));
}
// Steps and checks of the original test that the new test does not do exactly, and steps it does too much.
const wrongSteps = (c) => (c.report ? c.report.stepMap.filter((s) => s.status !== "kept").length + c.report.extra.length : Infinity);
function renameNewVersion(base, files, cls, method) {
    const old = base.get(cls);
    const page = files.find((f) => typeof f?.content === "string" && !isTestSource(f.content) && readClasses(f.content, f.path).some((c) => c.name === cls));
    const mine = page && readClasses(page.content, page.path).find((c) => c.name === cls);
    if (!old || !page || !mine) {
        return undefined;
    }
    const now = mine.methods.find((m) => m.name === method && old.methods.some((o) => o.name === method && o.params.length === m.params.length && norm(o.body) !== norm(m.body)));
    if (!now) {
        return undefined;
    }
    const argc = now.params.length;
    // a free name, or the name of an earlier kept version that is the same method
    let name = "";
    for (let i = 2; !name; i++) {
        const n = `${method}${i}`;
        if (mine.methods.some((m) => m.name === n)) {
            continue;
        }
        const there = old.methods.find((m) => m.name === n);
        if (!there || (there.params.length === argc && norm(there.body) === norm(now.body))) {
            name = n;
        }
    }
    const rename = (src, re, keep = () => true) => {
        const code = blankComments(src);
        let out = src;
        for (const m of [...code.matchAll(re)].reverse()) {
            const open = m.index + m[0].length - 1;
            const at = m.index + m[0].lastIndexOf(method);
            if (argCount(code, open) === argc && keep(open)) {
                out = out.slice(0, at) + name + out.slice(at + method.length);
            }
        }
        return out;
    };
    // the declaration: the last "name(" before the method body
    const head = blankComments(page.content).slice(0, now.bodyOffset);
    const decl = Math.max(...[...head.matchAll(new RegExp(`\\b${method}\\s*\\(`, "g"))].map((m) => m.index + m[0].length - 1));
    const pageSource = rename(page.content, new RegExp(`\\b${method}\\s*\\(`, "g"), (open) => open === decl);
    if (pageSource === page.content) {
        return undefined;
    }
    let called = false;
    const out = files.map((f) => {
        if (f === page) {
            return { ...f, content: pageSource };
        }
        if (typeof f?.content !== "string" || !isTestSource(f.content)) {
            return f;
        }
        let src = rename(f.content, new RegExp(`\\bnew\\s+${cls}\\s*\\([^()]*\\)\\s*\\.\\s*${method}\\s*\\(`, "g"));
        for (const v of new Set([...blankComments(f.content).matchAll(new RegExp(`\\b${cls}\\s+(\\w+)\\s*[=;]`, "g"))].map((m) => m[1]))) {
            src = rename(src, new RegExp(`\\b${v}\\s*\\.\\s*${method}\\s*\\(`, "g"));
        }
        called ||= src !== f.content;
        return { ...f, content: src };
    });
    return called ? { files: out, name } : undefined;
}
// The one follow-up message sent to the model when its answer has suite problems.
export function buildFollowUp(problems, base, existingMethodsOf, wsRoot) {
    const lines = [
        "Your answer was checked against the existing project. It has these problems:",
        ...problems.map((p, i) => `${i + 1}. ${p.message}`),
    ];
    // Show again what the reused/related existing classes really do, so the model can choose correctly.
    const shown = [];
    for (const name of existingMethodsOf) {
        const c = base.get(name);
        if (!c) {
            continue;
        }
        try {
            const s = summarizePage(base, name, wsRoot);
            if (s && s.methods.length) {
                shown.push(...formatPage(s));
            }
        }
        catch {
            // summaries are only a help
        }
    }
    if (shown.length) {
        lines.push("", "What the existing methods of these classes really do (unchanged list):", ...shown);
    }
    lines.push("", "Send the COMPLETE corrected answer again, in the same JSON format: the refactored test and every Page Object file", "you create or add methods to. Keep everything that was already right. Do not change existing methods: add new ones with new names.", "In a Page Object file, you may leave out existing methods you do not change: they are kept.");
    return lines.join("\n");
}
// Classes named in the problems (to show what their methods do in the follow-up).
export function classesInProblems(problems, base) {
    const out = new Set();
    for (const p of problems) {
        for (const m of p.message.matchAll(/\b([A-Z]\w*)\.\w+/g)) {
            if (base.get(m[1])) {
                out.add(m[1]);
            }
        }
    }
    return [...out];
}
// Name and package of the public (non-test) class in a Java file, or undefined (test class, no package, no class).
export function pageClassOf(source) {
    const code = blankComments(source);
    if (/@(Test|ParameterizedTest|RepeatedTest)\b/.test(code)) {
        return undefined;
    }
    const pkg = code.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1];
    const name = code.match(/\bpublic\s+(?:abstract\s+|final\s+)*(?:class|interface|enum|record)\s+(\w+)/)?.[1];
    return pkg && name ? { name, pkg } : undefined;
}
// Add "import <pkg>.<Class>;" for every Page Object class the test uses but does not import.
// `pageClasses`: simple class name -> package. Returns the new source and the added imports.
export function addMissingPageImports(testSource, pageClasses) {
    const code = blankComments(testSource);
    const pkg = code.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? "";
    const imported = new Set();
    const wildcard = new Set();
    for (const m of code.matchAll(/^\s*import\s+(?!static)([\w.]+(?:\.\*)?)\s*;/gm)) {
        const parts = m[1].split(".");
        const last = parts.pop();
        if (last === "*") {
            wildcard.add(parts.join("."));
        }
        else {
            imported.add(last);
        }
    }
    const ownClasses = new Set([...code.matchAll(/\b(?:class|interface|enum|record)\s+(\w+)/g)].map((m) => m[1]));
    const added = [];
    for (const [name, p] of pageClasses) {
        if (!p || p === pkg || imported.has(name) || wildcard.has(p) || ownClasses.has(name)) {
            continue;
        }
        if (!new RegExp(`\\b${name}\\b`).test(code.replace(/^\s*import[^;]*;/gm, ""))) {
            continue;
        }
        added.push(`${p}.${name}`);
    }
    if (!added.length) {
        return { source: testSource, added };
    }
    const eol = testSource.includes("\r\n") ? "\r\n" : "\n";
    const text = added.map((a) => `import ${a};`).join(eol);
    const lastImport = [...testSource.matchAll(/^[ \t]*import\s+[^;]+;[ \t]*$/gm)].pop();
    let source;
    if (lastImport) {
        const at = lastImport.index + lastImport[0].length;
        source = testSource.slice(0, at) + eol + text + testSource.slice(at);
    }
    else {
        const pk = testSource.match(/^[ \t]*package\s+[^;]+;[ \t]*$/m);
        const at = pk ? pk.index + pk[0].length : 0;
        source = pk ? testSource.slice(0, at) + eol + eol + text + testSource.slice(at) : text + eol + testSource;
    }
    return { source, added };
}
//# sourceMappingURL=suiteCheck.js.map