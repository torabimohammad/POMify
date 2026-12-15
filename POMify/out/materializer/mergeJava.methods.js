// src/materializer/mergeJava.methods.ts
import { parseJavaUnit } from "../parser/javaAst.js";
import { RE_METHOD_HEADER_BLOCK, RESERVED } from "./mergeJava.constants.js";
import { onlyMainClass } from "./mergeJava.types.js";
export function buildExistingMethodSignatures(src) {
    const set = new Set();
    try {
        const unit = parseJavaUnit(src, "EXISTING");
        const cls = unit.classes[0];
        if (!cls)
            return set;
        for (const m of cls.methods) {
            set.add(buildMethodSignature(m.name, m.paramCount));
        }
    }
    catch {
        // all new
    }
    return set;
}
export function buildMethodSignature(name, paramCount) {
    return `${name}/${paramCount}`;
}
export function tryGetFirstClassName(src) {
    try {
        const u = parseJavaUnit(src, "INCOMING");
        const cls = u.classes[0];
        return cls?.name ?? null;
    }
    catch {
        return null;
    }
}
// Extraction methods: only those of the class itself, not of inner or helper classes in the same file
export function extractMethodBlocksRobust(src, className) {
    const blocks = [];
    RE_METHOD_HEADER_BLOCK.lastIndex = 0;
    for (const m of onlyMainClass(src, className).matchAll(RE_METHOD_HEADER_BLOCK)) {
        const startIdx = m.index;
        const methodName = (m[1] ?? "").trim();
        if (!methodName || RESERVED.has(methodName))
            continue;
        if (className && methodName === className)
            continue;
        // find the first '{' starting from startIdx (it should be the one from the method)
        const braceStart = src.indexOf("{", startIdx);
        if (braceStart === -1)
            continue;
        const endIdx = findMatchingBraceEnd(src, braceStart);
        if (endIdx === -1)
            continue;
        const methodText = src.slice(startIdx, endIdx);
        // signature:  parsed heuristically from header (up to the first '{')
        const header = methodText.split("{", 1)[0];
        const sig = parseMethodHeaderSignature(header);
        // If the heuristic parser fails, we do not add (safe)
        if (!sig) {
            blocks.push({ text: methodText, sig: null });
            continue;
        }
        if (RESERVED.has(sig.name)) {
            blocks.push({ text: methodText, sig: null });
            continue;
        }
        blocks.push({ text: methodText, sig });
    }
    return blocks;
}
// Find the end of the '{}' block that starts with '{' at braceStart, ignoring braces inside strings, characters, and comments. Return the end index (exclusive) of the block, i.e., the position after the final '}'.
export function findMatchingBraceEnd(src, braceStart) {
    let i = braceStart;
    let depth = 0;
    let inLineComment = false;
    let inBlockComment = false;
    let inString = false;
    let inChar = false;
    let escape = false;
    for (; i < src.length; i++) {
        const ch = src[i];
        const next = i + 1 < src.length ? src[i + 1] : "";
        // Comment states
        if (inLineComment) {
            if (ch === "\n")
                inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === "*" && next === "/") {
                inBlockComment = false;
                i++; // consume '/'
            }
            continue;
        }
        // String/char states
        if (inString) {
            if (!escape && ch === '"')
                inString = false;
            escape = !escape && ch === "\\";
            continue;
        }
        if (inChar) {
            if (!escape && ch === "'")
                inChar = false;
            escape = !escape && ch === "\\";
            continue;
        }
        // Enter comments
        if (ch === "/" && next === "/") {
            inLineComment = true;
            i++;
            continue;
        }
        if (ch === "/" && next === "*") {
            inBlockComment = true;
            i++;
            continue;
        }
        // Enter string/char
        if (ch === '"') {
            inString = true;
            escape = false;
            continue;
        }
        if (ch === "'") {
            inChar = true;
            escape = false;
            continue;
        }
        // Count braces
        if (ch === "{") {
            depth++;
        }
        else if (ch === "}") {
            depth--;
            if (depth === 0) {
                return i + 1; // end exclusive
            }
        }
    }
    return -1;
}
// Heuristic parsing of the signature
export function parseMethodHeaderSignature(header) {
    const parIdx = header.indexOf("(");
    if (parIdx === -1)
        return null;
    // method name immediately before '('
    let i = parIdx - 1;
    while (i >= 0 && /\s/.test(header[i]))
        i--;
    if (i < 0)
        return null;
    const endName = i;
    while (i >= 0 && /[A-Za-z0-9_$]/.test(header[i]))
        i--;
    const startName = i + 1;
    const name = header.slice(startName, endName + 1).trim();
    if (!name)
        return null;
    if (RESERVED.has(name))
        return null;
    // param list "(...)"" balancing parentheses
    let depth = 0;
    let j = parIdx;
    let endPar = -1;
    for (; j < header.length; j++) {
        const ch = header[j];
        if (ch === "(")
            depth++;
        else if (ch === ")") {
            depth--;
            if (depth === 0) {
                endPar = j;
                break;
            }
        }
    }
    if (endPar === -1)
        return null;
    const paramsStr = header.slice(parIdx + 1, endPar).trim();
    const paramCount = paramsStr.length === 0 ? 0 : paramsStr.split(",").length;
    return { name, paramCount };
}
//# sourceMappingURL=mergeJava.methods.js.map