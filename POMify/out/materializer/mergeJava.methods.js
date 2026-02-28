// src/materializer/mergeJava.methods.ts
import { parseJavaUnit } from "../parser/javaAst.js";
import { RE_METHOD_HEADER_BLOCK, RESERVED } from "./mergeJava.constants.js";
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
        // fallback vuoto: considererà tutto "nuovo"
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
/**
 * Robust method extraction (no false positives on if/for)
 */
export function extractMethodBlocksRobust(src, className) {
    const blocks = [];
    RE_METHOD_HEADER_BLOCK.lastIndex = 0;
    for (const m of src.matchAll(RE_METHOD_HEADER_BLOCK)) {
        const startIdx = m.index;
        const methodName = (m[1] ?? "").trim();
        // Extra-hardening: evita match strani
        if (!methodName || RESERVED.has(methodName))
            continue;
        if (className && methodName === className)
            continue;
        // trova la prima '{' a partire da startIdx (dovrebbe essere quella del metodo)
        const braceStart = src.indexOf("{", startIdx);
        if (braceStart === -1)
            continue;
        const endIdx = findMatchingBraceEnd(src, braceStart);
        if (endIdx === -1)
            continue;
        const methodText = src.slice(startIdx, endIdx);
        // signature: parse euristico da header (fino alla prima '{')
        const header = methodText.split("{", 1)[0];
        const sig = parseMethodHeaderSignature(header);
        // Se il parser euristico fallisce, non aggiungiamo (safe)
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
/**
 * Trova la fine del blocco '{}' che inizia con '{' a braceStart,
 * ignorando brace dentro stringhe, char e commenti.
 * Ritorna l'indice end (esclusivo) del blocco, cioè posizione dopo la '}' finale.
 */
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
/**
 * Parsing euristico della signature a partire dall'header del metodo
 * (fino alla prima '{'): estrae nome e numero parametri.
 */
export function parseMethodHeaderSignature(header) {
    const parIdx = header.indexOf("(");
    if (parIdx === -1)
        return null;
    // nome metodo immediatamente prima di '('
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
    // param list "(...)" bilanciando parentesi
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