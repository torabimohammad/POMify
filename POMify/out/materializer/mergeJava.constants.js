// src/materializer/mergeJava.constants.ts
/* ============================================================
 * Regex + keywords shared
 * ========================================================== */
export const RE_PACKAGE = /^\s*package\s+[^\n;]+;\s*/m;
export const RE_IMPORTS_BLOCK = /^(?:\s*import\s+(?:static\s+)?[^\n;]+;\s*(?:\r?\n|$))+/m;
export const RE_SINGLE_IMPORT = /^\s*import\s+(?:static\s+)?[^\n;]+;\s*$/gm;
export const RE_CLASS_CLOSE = /\}\s*$/;
// Fields
export const RE_FIELD = /^[ \t]*(?:private|protected|public)\s+(?:final\s+)?([\w$.<>\[\]]+)\s+([A-Za-z_]\w*)\s*=\s*[^;]+;/gm;
// Constructor
export const RE_CTOR = /^[ \t]*(?:public|protected|private)\s+[A-Za-z_]\w*\s*\([^)]*\)\s*\{/m;
// Header
export const RE_METHOD_HEADER_BLOCK = /(?:^[ \t]*@[\w.]+(?:\([^)]*\))?[ \t]*\r?\n)*^[ \t]*(?:(?:public|protected|private)\s+)?(?:static\s+|final\s+|synchronized\s+|abstract\s+|default\s+|native\s+|strictfp\s+)*[\w<>\[\].,$]+\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:throws\s+[^{]+)?\s*\{/gm;
// Guard keywords
export const RESERVED = new Set([
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "try",
    "do",
    "else",
    "synchronized",
]);
//# sourceMappingURL=mergeJava.constants.js.map