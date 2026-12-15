import * as path from "path";
import * as fs from "fs";
import {
    ensureFilesArray,
    type MaterializeOptions,
    type MaterializeSummary,
    type MergeAction,
    type MergeReport
} from "./types.js";
import { defaultIsTest } from "./detect.js";
import { normalizePackageLine } from "./packaging.js";
import { cleanRelativePath, computeRelPath } from "./pathing.js";
import { ensureDir, writeFileUtf8, readFileUtf8IfExists } from "./fileio.js";
import { mergeJavaNonDestructive } from "./mergeJava.js";
import { findStandardTarget, getJavaClassName } from "./standardizer.js";
import prettier from "prettier";
import javaPlugin from "prettier-plugin-java";

async function dumpBrokenJava(fileAbs: string, label: string, text: string) {
    const debugDir = path.join(path.dirname(fileAbs), ".gtopom-debug");
    await fs.promises.mkdir(debugDir, { recursive: true });
    const base = path.basename(fileAbs).replace(/\.java$/i, "");
    const out = path.join(debugDir, `${base}.${label}.${Date.now()}.java`);
    await fs.promises.writeFile(out, text, "utf8");
    return out;
}

function avoidDoubleRootSegment(
    relPath: string,
    baseDir: string,
    rootPkg?: string
): string {
    if (!relPath) {return relPath;}
    if (!rootPkg) {return relPath;}

    // Let's take the last segment of the root package, e.g., “com.example.pages” -> “pages.”
    const lastSeg = rootPkg.split(".").pop();
    if (!lastSeg) {return relPath;}

    const normRel = path.normalize(relPath);
    const normBase = path.normalize(baseDir);

    const relParts = normRel.split(path.sep).filter(Boolean);
    const baseParts = normBase.split(path.sep).filter(Boolean);
    if (!relParts.length || !baseParts.length) {return relPath;}

    const firstRel = relParts[0].toLowerCase();
    const lastBase = baseParts[baseParts.length - 1].toLowerCase();
    const lastPkg = lastSeg.toLowerCase();
    if (firstRel === lastBase && firstRel === lastPkg) {
        const sliced = relParts.slice(1);
        return sliced.length ? path.join(...sliced) : "";
    }

    return relPath;
}

// Try to format Java with Prettier. If it fails, returns ok=false + error. This allows the caller to SKIP writing (keeping the existing file safe).
async function tryFormatJava(
    source: string,
    filePath?: string
): Promise<
    | { ok: true; text: string }
    | { ok: false; text: string; error: any }
> {
    try {
        const text = await prettier.format(source, {
            parser: "java",
            plugins: [javaPlugin],
        });
        return { ok: true, text };
    } catch (error) {
        console.warn(
            `[tryFormatJava] Prettier error on ${filePath ?? "<unknown>"}:`,
            error
        );
        return { ok: false, text: source, error };
    }
}

function samePath(a: string, b: string): boolean {
    const na = path.resolve(a);
    const nb = path.resolve(b);
    return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function isProtected(fileAbs: string, protectedFiles?: string[]): boolean {
    return (protectedFiles ?? []).some((p) => samePath(p, fileAbs));
}

// Rename a class: its declaration and its constructors (word "Name" followed by "(").
export function renameJavaClass(content: string, from: string, to: string): string {
    return content
        .replace(new RegExp(`\\bclass\\s+${from}\\b`), `class ${to}`)
        .replace(new RegExp(`(\\b(?:public|protected|private)\\s+)${from}(\\s*\\()`, "g"), `$1${to}$2`);
}

// A Page Object that looks like an existing one is redirected to it ("UserPage" -> "UsersPage").
// Run 09: "UsersDetail3Page" was redirected to "UsersDetail2Page" (another screen), and the test still used the old name.
// So: a class that exists already, or that has the name of a screen of the suite, keeps its name; and when a class is
// redirected, its new name is used in ALL files of the answer (tests too).
// Returns: answer file -> path of the existing class.
function redirectSimilarPages(
    files: { path?: string; content: string }[],
    isTest: (content: string, cleanedPath: string) => boolean,
    opts: MaterializeOptions,
    threshold: number
): Map<object, string> {
    const targets = new Map<object, string>();
    if (!opts.poIndex) {return targets;}
    const known = new Set(Object.values(opts.poIndex.classes ?? {}).map((c: any) => c.className || c.fqn));
    const names = new Map(files.map((f) => [f, typeof f?.content === "string" ? getJavaClassName(f.content) : null]));
    const inAnswer = new Set(names.values());
    for (const f of files) {
        const name = names.get(f);
        if (!name) {continue;}
        const cleanedPath = cleanRelativePath(typeof f.path === "string" ? f.path.trim() : "");
        if (isTest(f.content, cleanedPath) || opts.screenNames?.has(name)) {continue;}
        const decision = findStandardTarget(cleanedPath, f.content, opts.poIndex, threshold);
        if (decision.action !== "reuse") {continue;}
        if (decision.targetClass === name) {
            targets.set(f, decision.targetPath);
            continue;
        }
        // another class: not when this one exists itself, or when the answer also sends the other one
        if (known.has(name) || inAnswer.has(decision.targetClass)) {continue;}
        console.log(`[standard] Reuse ${cleanedPath} -> ${decision.targetPath} (score=${decision.score.toFixed(2)})`);
        targets.set(f, decision.targetPath);
        inAnswer.add(decision.targetClass);
        const re = new RegExp(`\\b${name}\\b`, "g");
        for (const other of files) {
            if (typeof other?.content === "string") {other.content = other.content.replace(re, decision.targetClass);}
        }
    }
    return targets;
}

/** Public API **/
export async function materializeGeneratedFiles(
    data: any,
    opts: MaterializeOptions
): Promise<MaterializeSummary> {
    ensureFilesArray(data); // Validate the answer

    // Deconstruct opts with defaults
    const {
        outAbsPages,
        outAbsTests,
        basePackagePages = "pages",
        basePackageTests = "tests",
        classifyIsTest = defaultIsTest,
        safeMerge = true,
        forceOverwrite = false,
        standardThreshold = 0.72,
    } = opts;

    // Debug logger
    const debug = Boolean((opts as any).debug);
    const dbg = (...args: any[]) => {
        if (debug) {console.log("[GT-o-POM][materializer]", ...args);}
    };

    // Initialize counters
    let pagesCount = 0;
    let testsCount = 0;
    const writtenFiles: string[] = [];
    const reports: MergeReport[] = [];

    const redirected = redirectSimilarPages(data.files, classifyIsTest, opts, standardThreshold);

    // Process files
    await Promise.all(
        data.files.map(async (f: { path?: string; content: string }) => {
            if (!f || typeof f.content !== "string") {
                console.error("Malformed voice files:", f);
                throw new Error("Malformed 'files' entry (missing 'content').");
            }

            dbg("file:incoming", { path: f.path, contentChars: f.content.length });

            let cleanedPath = cleanRelativePath(
                typeof f.path === "string" ? f.path.trim() : ""
            );
            dbg("file:cleanedPath", cleanedPath);

            let isTest = classifyIsTest(f.content, cleanedPath);
            dbg("file:classified:preStandard", { cleanedPath, isTest });

            // ONLY for non-tests (pages): try to reuse an existing Page Object class
            const reusePath = redirected.get(f);
            if (reusePath) {
                dbg("standard:reuse", { from: cleanedPath, to: reusePath });
                cleanedPath = reusePath;
            }

            // Re-evaluate classification after standardized redirection (path may change)
            isTest = classifyIsTest(f.content, cleanedPath);

            // A generated test must not take the name of the original test (it would be merged into it).
            const genClass = getJavaClassName(f.content);
            if (isTest && genClass && opts.inputClassName && genClass === opts.inputClassName) {
                const newName = `${genClass}POMTest`;
                f.content = renameJavaClass(f.content, genClass, newName);
                dbg("test:renamed", { from: genClass, to: newName });
            }
            // Java needs file name == public class name.
            const finalClass = getJavaClassName(f.content);
            if (finalClass && path.basename(cleanedPath) !== `${finalClass}.java`) {
                cleanedPath = path.join(path.dirname(cleanedPath), `${finalClass}.java`);
            }
            dbg("file:classified", { cleanedPath, isTest });

            // Force package line
            const targetPkg = isTest ? basePackageTests : basePackagePages;
            const contentWithPkg = normalizePackageLine(f.content, targetPkg);

            // Compute final path
            let relPath = computeRelPath(cleanedPath, contentWithPkg);
            const baseDir = isTest ? outAbsTests : outAbsPages;
            relPath = avoidDoubleRootSegment(relPath, baseDir, targetPkg);
            const fileAbs = path.join(baseDir, relPath);
            dbg("file:finalTarget", { fileAbs, relPath, package: targetPkg });

            // Safety net: never write into the original test.
            if (isProtected(fileAbs, opts.protectedFiles)) {
                dbg("file:protected -> skip", fileAbs);
                reports.push({
                    filePath: fileAbs,
                    action: "skipped",
                    reason: "protected_input_file",
                    addedMethods: 0,
                    skippedExisting: 0,
                    addedImports: 0,
                });
                return;
            }

            await ensureDir(fileAbs); // Create folder (if not existing)

            // Read existing file (if any)
            const existingText = await readFileUtf8IfExists(fileAbs);
            const incomingText = contentWithPkg;

            // Decide candidate text (merge/overwrite/create)
            let candidateText = incomingText;
            let action: MergeAction = existingText
                ? "overwritten"
                : "created";

            let addedMethods = 0,
                skippedExisting = 0,
                addedImports = 0;

            if (existingText) {
                dbg("file:exists", fileAbs);
                dbg("merge:incoming:last200", incomingText.slice(-200));
                dbg("merge:existing:last200", existingText.slice(-200));

                if (safeMerge && !forceOverwrite) {
                    const { merged, report } = mergeJavaNonDestructive(
                        existingText,
                        incomingText
                    );
                    candidateText = merged;
                    action = "merged";
                    addedMethods = report.addedMethods;
                    skippedExisting = report.skippedExisting;
                    addedImports = report.addedImports;
                } else {
                    candidateText = incomingText;
                    action = "overwritten";
                }
            } else {
                candidateText = incomingText;
                action = "created";
            }

            // If Prettier fails, DO NOT overwrite existing files.
            const fmt = await tryFormatJava(candidateText, fileAbs);

            if (!fmt.ok) {
                dbg("format:error", {
                    fileAbs,
                    message: String(fmt.error?.message ?? fmt.error),
                });

                // If it already exists: keep the existing one (safe)
                if (existingText) {
                    dbg("format:error -> skip write (keeping existing)", fileAbs);
                    action = "skipped";
                    // dump both the candidate (what you were about to write) and, if you want, the incoming
                    const dumpedCandidate = await dumpBrokenJava(fileAbs, "candidate", candidateText);
                    dbg("format:error dump:candidate", dumpedCandidate);
                    const dumpedIncoming = await dumpBrokenJava(fileAbs, "incoming", incomingText);
                    dbg("format:error dump:incoming", dumpedIncoming);
                    reports.push({
                        filePath: fileAbs,
                        action,
                        reason: "format_error_kept_existing",
                        addedMethods,
                        skippedExisting,
                        addedImports,
                    });

                    return; // from processing this file
                }

                // If new: for safety, skip this too (avoid creating broken Java)
                dbg("format:error -> skip write (new file)", fileAbs);
                action = "skipped";

                reports.push({
                    filePath: fileAbs,
                    action,
                    reason: "format_error_new_file",
                    addedMethods,
                    skippedExisting,
                    addedImports,
                });

                return;
            }

            // Write ONLY if formatting succeeded
            await writeFileUtf8(fileAbs, fmt.text);
            writtenFiles.push(relPath);
            if (isTest) {testsCount++;}
            else {pagesCount++;}

            dbg("file:action", { action, fileAbs });

            reports.push({
                filePath: fileAbs,
                action,
                addedMethods,
                skippedExisting,
                addedImports,
            });
        })
    );

    return {
        written: writtenFiles.length,
        pages: pagesCount,
        tests: testsCount,
        files: writtenFiles,
        reports,
    };
}
