// src/intent/index.ts
// Direction 1: keep the meaning of the test during refactoring.
//  - extractIntent(): the list of steps and checks of the original test
//  - buildIntentContract(): text for the prompt, so the model knows what it must keep
//  - checkIntent(): compares original and refactored test (step map + problems)
import * as path from "path";
import { promises as fsp } from "fs";
import { readClasses } from "./javaText.js";
import { Project, traceTestClass, valText } from "./evaluate.js";
import { compareTraces, describe } from "./compare.js";
export { Project } from "./evaluate.js";
const SKIP_DIRS = new Set(["node_modules", "target", "out", "build", "dist"]);
// Read every .java file of the workspace into a Project.
export async function loadProject(root) {
    const project = new Project();
    async function walk(dir) {
        let entries;
        try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) {
                    continue;
                }
                await walk(full);
            }
            else if (e.isFile() && e.name.endsWith(".java")) {
                try {
                    project.add(readClasses(await fsp.readFile(full, "utf8"), full));
                }
                catch {
                    // ignore unreadable files
                }
            }
        }
    }
    await walk(root);
    return project;
}
// Name of the first top-level class with @Test methods (or simply the first class).
function mainClassName(source, project, file) {
    const classes = readClasses(source, file);
    const withTests = classes.find((c) => c.methods.some((m) => /@(Test|ParameterizedTest|RepeatedTest)\b/.test(m.annotations)));
    const cls = withTests ?? classes[0];
    if (cls) {
        project.add([cls]);
    }
    return cls?.name;
}
// Trace a test given as source text. The source is added to the project (it may be a new file).
export function traceSource(project, source, file = "INPUT.java") {
    const classes = readClasses(source, file);
    // the given source wins over an older file with the same class name
    for (const c of classes) {
        project.classes.set(c.name, c);
    }
    const name = mainClassName(source, project, file);
    if (!name) {
        return undefined;
    }
    return traceTestClass(project, name, source);
}
// Steps and checks of the original test (used for the prompt contract).
export function extractIntent(project, originalSource) {
    return traceSource(project, originalSource, "ORIGINAL.java");
}
// Text block for the prompt. It lists what the refactored test must keep.
export function buildIntentContract(trace) {
    if (!trace || !trace.events.length) {
        return "";
    }
    const lines = [];
    const inherited = trace.events.filter((e) => e.where.cls !== trace.testClass);
    const own = trace.events.filter((e) => e.where.cls === trace.testClass);
    if (inherited.length && trace.inheritsFrom.length) {
        lines.push(`Inherited from ${trace.inheritsFrom.join(" -> ")} (keep "extends ${trace.inheritsFrom[0]}" so these still happen):`);
        for (const e of inherited) {
            lines.push(`  - ${describe(e)}   [${e.where.cls}.${e.where.method}]`);
        }
    }
    let s = 0;
    let c = 0;
    lines.push("Steps and checks of the test, in order:");
    const waits = (trace.waits ?? []).filter((w) => w.where.cls === trace.testClass && w.kind === "sleep");
    let wi = 0;
    const pushWaitsBefore = (line, after) => {
        while (wi < waits.length && waits[wi].where.line < line) {
            const w = waits[wi++];
            lines.push(`  W${wi}. wait ${w.ms !== undefined ? `${w.ms} ms` : "(Thread.sleep)"}${after ? ` after ${after}` : ""}   (line ${w.where.line})`);
        }
    };
    let lastId = "";
    for (const e of own) {
        if (e.type === "unresolved") {
            continue;
        }
        pushWaitsBefore(e.where.line, lastId);
        const id = e.type === "action" ? `S${++s}` : `C${++c}`;
        lines.push(`  ${id}. ${describe(e)}   (line ${e.where.line})`);
        lastId = id;
    }
    pushWaitsBefore(Number.MAX_SAFE_INTEGER, lastId);
    const values = new Set();
    for (const e of own) {
        if (e.type === "action" && e.value) {
            values.add(valText(e.value));
        }
        if (e.type === "check" && e.check.expected) {
            values.add(valText(e.check.expected));
        }
    }
    return [
        "INTENT_CONTRACT (the refactored test MUST keep all of this):",
        ...lines,
        "Rules:",
        "  - Keep every step: same element (same locator), same action, same value, same order.",
        "  - Keep every check: same expected value, same element and property, same kind of comparison.",
        "    Never make a check weaker (for example: equals -> contains, a fixed row -> any row, a value -> 'exists').",
        "    Do not remove, merge or add assertions. Keep assertions in the test class.",
        "  - Keep the direction of every check. A Page Object method used in a check returns what the page shows",
        "    (the text, or true when the thing IS there, e.g. containsText). Never return a negated value ('!' or names",
        "    like isDeleted/isNotShown): the test keeps assertTrue/assertFalse exactly as in the original.",
        ...(waits.length
            ? ["  - Keep every wait (W...): Thread.sleep with the same time, right after the same step. Put it in the test,",
                "    or at the end of the Page Object method that does that step. The app needs these waits; do not remove them",
                "    (the test method may need 'throws InterruptedException')."]
            : []),
        "  - Keep fixed positions (row/column numbers in locators). Do not replace them with a search over all rows.",
        "  - Keep the browser setup of the base class: do not override setUp/tearDown and do not create a new WebDriver;",
        "    use the inherited driver.",
        "  - Test data stays in the test: pass these values from the test as method arguments, do not write them inside Page Objects:",
        `    ${[...values].filter(Boolean).map((v) => JSON.stringify(v)).join(", ") || "(none)"}`,
        "  - Use the same variables/constants as the original (for example username, password) instead of new literal values.",
    ].join("\n");
}
// Compare the original test with the refactored test. `project` must contain the final Page Objects.
export function checkIntent(project, originalSource, generatedSource, generatedFile = "GENERATED.java") {
    const original = traceSource(project, originalSource, "ORIGINAL.java");
    const generated = traceSource(project, generatedSource, generatedFile);
    if (!original || !generated) {
        return {
            verdict: "unverifiable",
            originalTest: original?.testClass ?? "?",
            generatedTest: generated?.testClass ?? "?",
            counts: { directSteps: 0, originalSteps: 0, originalChecks: 0, kept: 0, changed: 0, missing: 0, extra: 0 },
            stepMap: [],
            extra: [],
            issues: [{ severity: "warning", code: "no-class", message: "Could not find a test class to compare." }],
        };
    }
    return compareTraces(original, generated);
}
const STATUS_ICON = {
    kept: "✅", valueChanged: "❌", expectedChanged: "❌", weakened: "❌", missing: "❌",
    observationChanged: "⚠️", locatorChanged: "⚠️",
};
const VERDICT_TEXT = {
    preserved: "✅ Test meaning kept",
    review: "⚠️ Please review: some steps changed",
    violated: "❌ Test meaning NOT kept",
    unverifiable: "⚪ Could not check",
};
function cell(s) {
    return s.replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 140);
}
// Markdown section for the POMify report.
export function formatIntentMarkdown(r) {
    const lines = [];
    lines.push(`## Test meaning check: ${r.generatedTest}`);
    lines.push(``);
    lines.push(`**Result:** ${VERDICT_TEXT[r.verdict]}`);
    lines.push(``);
    lines.push(`Original: ${r.counts.originalSteps} steps, ${r.counts.originalChecks} checks — kept ${r.counts.kept}, changed ${r.counts.changed}, missing ${r.counts.missing}, extra ${r.counts.extra}`);
    lines.push(``);
    if (r.issues.length) {
        lines.push(`### Problems`);
        for (const i of r.issues) {
            const icon = i.severity === "violation" ? "❌" : i.severity === "warning" ? "⚠️" : "ℹ️";
            lines.push(`- ${icon} ${i.message}`);
        }
        lines.push(``);
    }
    lines.push(`### Step map (original → refactored)`);
    lines.push(``);
    lines.push(`| Id | Original (line) | | Refactored test (line) | Page Object method |`);
    lines.push(`|---|---|---|---|---|`);
    for (const e of r.stepMap) {
        const orig = `${e.original.cls === r.originalTest ? "" : e.original.cls + " "}L${e.original.line}: ${cell(e.original.summary)}`;
        const gen = e.generated ? `${e.generated.cls === r.generatedTest ? "" : e.generated.cls + " "}L${e.generated.line}: \`${cell(e.generated.text)}\`` : "—";
        const via = e.generated?.via.length ? e.generated.via.join(" → ") : e.generated ? "(in test)" : "";
        lines.push(`| ${e.id} | ${orig} | ${STATUS_ICON[e.status] ?? ""} | ${gen} | ${via} |`);
    }
    if (r.extra.length) {
        lines.push(``);
        lines.push(`Extra steps only in the refactored test:`);
        for (const x of r.extra) {
            lines.push(`- L${x.line}: ${cell(x.summary)} ${x.via.length ? `(${x.via.join(" → ")})` : ""}`);
        }
    }
    lines.push(``);
    return lines.join("\n");
}
//# sourceMappingURL=index.js.map