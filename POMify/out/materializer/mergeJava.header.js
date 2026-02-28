// src/materializer/mergeJava.header.ts
import { RE_IMPORTS_BLOCK, RE_PACKAGE, RE_SINGLE_IMPORT, } from "./mergeJava.constants.js";
export function splitHeaderBody(src) {
    let pkg = "";
    let importsBlock = "";
    let rest = src;
    const pkgMatch = src.match(RE_PACKAGE);
    if (pkgMatch) {
        pkg = pkgMatch[0];
        const afterPkg = src.slice(pkgMatch.index + pkg.length);
        const impMatch = afterPkg.match(RE_IMPORTS_BLOCK);
        if (impMatch) {
            importsBlock = impMatch[0];
            rest = afterPkg.slice(impMatch.index + importsBlock.length);
        }
        else {
            rest = afterPkg;
        }
    }
    else {
        const impMatch = src.match(RE_IMPORTS_BLOCK);
        if (impMatch) {
            importsBlock = impMatch[0];
            rest = src.slice(impMatch.index + importsBlock.length);
        }
        else {
            rest = src;
        }
    }
    return { pkg, importsBlock, rest };
}
export function extractImports(importsBlock) {
    return (importsBlock.match(RE_SINGLE_IMPORT) || []).map((s) => s.trim());
}
export function dedupePreserveOrder(base, toAdd) {
    const set = new Set(base);
    const result = [...base];
    for (const x of toAdd) {
        if (!set.has(x)) {
            set.add(x);
            result.push(x);
        }
    }
    return result;
}
//# sourceMappingURL=mergeJava.header.js.map