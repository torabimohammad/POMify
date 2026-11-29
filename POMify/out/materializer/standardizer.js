import { parseJavaUnit } from "../parser/javaAst.js";
// Name of the class in the generated source. We use the AST parser (parseJavaUnit) and take the first class.
export function getJavaClassName(content) {
    try {
        const unit = parseJavaUnit(content, "GENERATED");
        const cls = unit.classes[0];
        return cls?.name ?? null;
    }
    catch {
        return null;
    }
}
// Generated source package
export function getJavaPackage(content) {
    try {
        const unit = parseJavaUnit(content, "GENERATED");
        return unit.packageName ?? null;
    }
    catch {
        return null;
    }
}
// Normalizes a name for comparison (lowercase, removal of common suffixes, only [a-z0-9])
export function normalizeName(name) {
    return name
        .toLowerCase()
        .replace(/(page|screen|view|po)$/i, "")
        .replace(/[^a-z0-9]+/g, "");
}
// Simple overlap between two sets (0..1)
function jaccard(a, b) {
    if (!a.size && !b.size)
        return 1;
    let inter = 0;
    for (const x of a)
        if (b.has(x))
            inter++;
    const uni = a.size + b.size - inter;
    return uni ? inter / uni : 0;
}
// Standard implementation of Jaro–Winkler, independent of external libraries.
export function jaroWinkler(a, b) {
    function jaro(s, t) {
        const sLen = s.length;
        const tLen = t.length;
        if (sLen === 0 && tLen === 0)
            return 1;
        const matchDistance = Math.floor(Math.max(sLen, tLen) / 2) - 1;
        const sMatches = new Array(sLen).fill(false);
        const tMatches = new Array(tLen).fill(false);
        let matches = 0;
        for (let i = 0; i < sLen; i++) {
            const start = Math.max(0, i - matchDistance);
            const end = Math.min(i + matchDistance + 1, tLen);
            for (let j = start; j < end; j++) {
                if (tMatches[j])
                    continue;
                if (s[i] !== t[j])
                    continue;
                sMatches[i] = true;
                tMatches[j] = true;
                matches++;
                break;
            }
        }
        if (matches === 0)
            return 0;
        let k = 0;
        let transpositions = 0;
        for (let i = 0; i < sLen; i++) {
            if (!sMatches[i])
                continue;
            while (!tMatches[k])
                k++;
            if (s[i] !== t[k])
                transpositions++;
            k++;
        }
        const m = matches;
        return ((m / sLen + m / tLen + (m - transpositions / 2) / m) / 3);
    }
    const j = jaro(a, b);
    // shared prefix up to 4 characters
    let prefix = 0;
    const maxPrefix = 4;
    for (let i = 0; i < Math.min(maxPrefix, a.length, b.length); i++) {
        if (a[i] === b[i])
            prefix++;
        else
            break;
    }
    return j + prefix * 0.1 * (1 - j);
}
// Find, if it exists, a class already present “close” to the one generated using: (i) name similarity, (ii) method overlap, (iii) locator overlap. If score >= threshold → “reuse”; otherwise “new”.
export function findStandardTarget(_genRelPath, genContent, poIndex, threshold = 0.72) {
    if (!poIndex?.classes)
        return { action: "new" };
    const genClassName = getJavaClassName(genContent);
    if (!genClassName)
        return { action: "new" };
    const genNorm = normalizeName(genClassName);
    // Methods and locators from the generated source (via AST)
    let genMethods = new Set();
    let genLocs = new Set();
    try {
        const unit = parseJavaUnit(genContent, "GENERATED");
        const cls = unit.classes[0];
        if (cls) {
            genMethods = new Set(cls.methods.map((m) => m.name.toLowerCase()));
            genLocs = new Set(cls.locatorNames.map((n) => n.toLowerCase()));
        }
    }
    catch {
    }
    let best = { score: 0, path: "", className: "" };
    const seen = new Set();
    for (const key of Object.keys(poIndex.classes)) {
        const c = poIndex.classes[key];
        const relPath = c.filePath || "";
        // Let's only consider POMs (heuristic: path contains /pages/)
        if (!/[/\\]pages[/\\]/i.test(relPath))
            continue;
        const uniqueKey = `${relPath}::${c.className || c.fqn || ""}`;
        if (seen.has(uniqueKey))
            continue;
        seen.add(uniqueKey);
        const existingName = c.className || c.fqn || "";
        if (!existingName)
            continue;
        const nameSim = jaroWinkler(genNorm, normalizeName(existingName));
        const exMeth = new Set((c.methods || []).map((m) => (m.name || m.signature || "")
            .toString()
            .toLowerCase()));
        const methodOverlap = jaccard(genMethods, exMeth);
        const exLocs = new Set((c.locatorNames || []).map((s) => s.toLowerCase()));
        const locatorOverlap = jaccard(genLocs, exLocs);
        const score = 0.65 * nameSim +
            0.3 * methodOverlap +
            0.05 * locatorOverlap;
        if (score > best.score) {
            best = {
                score,
                path: relPath.replace(/\\/g, "/"),
                className: existingName,
            };
        }
    }
    if (best.score >= threshold) {
        return {
            action: "reuse",
            targetPath: best.path,
            targetClass: best.className,
            score: best.score,
        };
    }
    return { action: "new" };
}
//# sourceMappingURL=standardizer.js.map