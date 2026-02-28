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
    if (!relPath) return relPath;
    if (!rootPkg) return relPath;

    // Let's take the last segment of the root package, e.g., “com.example.pages” -> “pages.”
    const lastSeg = rootPkg.split(".").pop();
    if (!lastSeg) return relPath;

    const normRel = path.normalize(relPath);
    const normBase = path.normalize(baseDir);

    const relParts = normRel.split(path.sep).filter(Boolean);
    const baseParts = normBase.split(path.sep).filter(Boolean);
    if (!relParts.length || !baseParts.length) return relPath;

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
        if (debug) console.log("[GT-o-POM][materializer]", ...args);
    };

    // Initialize counters
    let pagesCount = 0;
    let testsCount = 0;
    const writtenFiles: string[] = [];
    const reports: MergeReport[] = [];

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
            if (!isTest && opts.poIndex) {
                const decision = findStandardTarget(
                    cleanedPath,
                    f.content,
                    opts.poIndex,
                    standardThreshold
                );

                dbg("standard:decision", decision);

                if (decision.action === "reuse") {
                    console.log(
                        `[standard] Reuse ${cleanedPath} -> ${decision.targetPath} (score=${decision.score.toFixed(2)})`
                    );

                    cleanedPath = decision.targetPath;

                    const className = getJavaClassName(f.content);
                    if (className && className !== decision.targetClass) {
                        const re = new RegExp(`\\bclass\\s+${className}\\b`);
                        f.content = f.content.replace(re, `class ${decision.targetClass}`);
                    }
                }
            }

            // Re-evaluate classification after standardized redirection (path may change)
            isTest = classifyIsTest(f.content, cleanedPath);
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
            if (isTest) testsCount++;
            else pagesCount++;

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
