import * as vscode from "vscode";
import * as path from "path";
function toWsRelative(wsRoot, absOrRel) {
    try {
        const rel = path.relative(wsRoot, absOrRel);
        return rel && !rel.startsWith("..") ? rel : absOrRel;
    }
    catch {
        return absOrRel;
    }
}
function normForCompare(p) {
    const n = path.resolve(p);
    return process.platform === "win32" ? n.toLowerCase() : n;
}
function groupByTarget(outAbsPages, outAbsTests, filePath) {
    const fp = normForCompare(filePath);
    const pagesRoot = normForCompare(outAbsPages);
    const testsRoot = normForCompare(outAbsTests);
    if (pagesRoot === testsRoot) {
        const p = fp.replace(/\\/g, "/");
        if (p.includes("/tests/"))
            return "tests";
        if (p.includes("/pages/"))
            return "pages";
        if (p.endsWith("Test.java") || p.endsWith("POMTest.java"))
            return "tests";
        return "unknown";
    }
    const candidates = [
        { kind: "pages", root: pagesRoot },
        { kind: "tests", root: testsRoot },
    ].sort((a, b) => b.root.length - a.root.length);
    for (const c of candidates) {
        if (fp === c.root || fp.startsWith(c.root + path.sep))
            return c.kind;
    }
    return "unknown";
}
function summarizeReports(summary) {
    const counts = { created: 0, merged: 0, overwritten: 0, skipped: 0 };
    for (const r of summary.reports ?? []) {
        if (r.action === "created")
            counts.created++;
        else if (r.action === "merged")
            counts.merged++;
        else if (r.action === "overwritten")
            counts.overwritten++;
        else if (r.action === "skipped")
            counts.skipped++;
    }
    return counts;
}
function actionIcon(action) {
    switch (action) {
        case "created":
            return "🟢";
        case "merged":
            return "🟡";
        case "overwritten":
            return "🟠";
        case "skipped":
            return "🔴";
        default:
            return "⚪";
    }
}
function formatReportLine(wsRoot, r) {
    const rel = toWsRelative(wsRoot, r.filePath).replace(/\\/g, "/");
    let extra = "";
    if (r.action === "merged") {
        extra = ` _( +methods=${r.addedMethods}, +imports=${r.addedImports}, skippedExisting=${r.skippedExisting} )_`;
    }
    else if (r.action === "skipped") {
        extra = r.reason ? ` _(reason: \`${r.reason}\`)_` : "";
    }
    return `- ${actionIcon(r.action)} **${r.action}** — \`${rel}\`${extra}`;
}
export function buildMaterializeReportMarkdown(wsRoot, cfg, kind, baseName, summary) {
    const outAbsPages = path.join(wsRoot, cfg.outDirPO);
    const outAbsTests = path.join(wsRoot, cfg.outDirTEST);
    const counts = summarizeReports(summary);
    const reports = (summary.reports ?? []).slice();
    const pages = [];
    const tests = [];
    const unknown = [];
    for (const r of reports) {
        const g = groupByTarget(outAbsPages, outAbsTests, r.filePath);
        if (g === "pages")
            pages.push(r);
        else if (g === "tests")
            tests.push(r);
        else
            unknown.push(r);
    }
    const actionOrder = {
        created: 0,
        merged: 1,
        overwritten: 2,
        skipped: 3,
    };
    const sorter = (a, b) => (actionOrder[a.action] ?? 99) - (actionOrder[b.action] ?? 99) ||
        String(a.filePath).localeCompare(String(b.filePath));
    pages.sort(sorter);
    tests.sort(sorter);
    unknown.sort(sorter);
    const lines = [];
    lines.push(`# POMify report`);
    lines.push(``);
    lines.push(`**Kind:** \`${kind}\``);
    lines.push(`**Input:** \`${baseName}\``);
    lines.push(``);
    lines.push(`**Output directories:**`);
    lines.push(`- Pages: \`${toWsRelative(wsRoot, outAbsPages).replace(/\\/g, "/")}\``);
    lines.push(`- Tests: \`${toWsRelative(wsRoot, outAbsTests).replace(/\\/g, "/")}\``);
    lines.push(``);
    lines.push(`## Summary`);
    lines.push(`- Written: **${summary.written}**`);
    lines.push(`- Pages: **${summary.pages}**`);
    lines.push(`- Tests: **${summary.tests}**`);
    lines.push(`- Actions: created=${counts.created}, merged=${counts.merged}, overwritten=${counts.overwritten}, skipped=${counts.skipped}`);
    lines.push(``);
    lines.push(`## Pages (${pages.length})`);
    if (!pages.length)
        lines.push(`> No page files in this run.`);
    else
        for (const r of pages)
            lines.push(formatReportLine(wsRoot, r));
    lines.push(``);
    lines.push(`## Tests (${tests.length})`);
    if (!tests.length)
        lines.push(`> No test files in this run.`);
    else
        for (const r of tests)
            lines.push(formatReportLine(wsRoot, r));
    lines.push(``);
    if (unknown.length) {
        lines.push(`## Other (${unknown.length})`);
        for (const r of unknown)
            lines.push(formatReportLine(wsRoot, r));
        lines.push(``);
    }
    return lines.join("\n");
}
async function showReportMarkdown(md) {
    const doc = await vscode.workspace.openTextDocument({
        content: md,
        language: "markdown",
    });
    await vscode.window.showTextDocument(doc, { preview: false });
}
export async function showMaterializeReportUI(wsRoot, cfg, kind, baseName, summary, intent) {
    let md = buildMaterializeReportMarkdown(wsRoot, cfg, kind, baseName, summary);
    if (intent?.markdown)
        md += "\n" + intent.markdown;
    const c = summarizeReports(summary);
    let shortMsg = `POMify: pages=${summary.pages}, tests=${summary.tests} | ` +
        `created=${c.created}, merged=${c.merged}, overwritten=${c.overwritten}, skipped=${c.skipped}`;
    const verdicts = intent?.verdicts ?? [];
    const violated = verdicts.includes("violated");
    const review = verdicts.includes("review");
    if (verdicts.length) {
        shortMsg += violated
            ? " | Test meaning NOT kept: see report"
            : review
                ? " | Test meaning: please review"
                : verdicts.every((v) => v === "preserved")
                    ? " | Test meaning kept"
                    : "";
    }
    const show = violated ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const action = await show(shortMsg, "Open report", "Copy report");
    if (action === "Open report") {
        await showReportMarkdown(md);
    }
    else if (action === "Copy report") {
        await vscode.env.clipboard.writeText(md);
    }
}
//# sourceMappingURL=materializeReport.js.map