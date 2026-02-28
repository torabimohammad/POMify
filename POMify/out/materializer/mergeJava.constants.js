// src/materializer/mergeJava.constants.ts
/* ============================================================
 * Regex + keywords shared
 * ========================================================== */
export const RE_PACKAGE = /^\s*package\s+[^\n;]+;\s*/m;
export const RE_IMPORTS_BLOCK = /^(?:\s*import\s+(?:static\s+)?[^\n;]+;\s*(?:\r?\n|$))+/m;
export const RE_SINGLE_IMPORT = /^\s*import\s+(?:static\s+)?[^\n;]+;\s*$/gm;
export const RE_CLASS_CLOSE = /\}\s*$/;
// Fields (semplici): es. private final By x = By.id("...");
export const RE_FIELD = /^[ \t]*(?:private|protected|public)\s+(?:final\s+)?([\w$.<>\[\]]+)\s+([A-Za-z_]\w*)\s*=\s*[^;]+;/gm;
// Constructor (per posizione inserimento fields)
export const RE_CTOR = /^[ \t]*(?:public|protected|private)\s+[A-Za-z_]\w*\s*\([^)]*\)\s*\{/m;
/**
 * Metodo header matcher (più stretto):
 * - opzionali annotazioni sopra
 * - opzionale visibilità
 * - modifiers opzionali
 * - return type + method name + (...) + '{'
 *
 * NOTA: non matcha costruttori (niente return type),
 * e non matcha statement tipo "if (...) {" o "for (...) {"
 */
export const RE_METHOD_HEADER_BLOCK = /(?:^[ \t]*@[\w.]+(?:\([^)]*\))?[ \t]*\r?\n)*^[ \t]*(?:(?:public|protected|private)\s+)?(?:static\s+|final\s+|synchronized\s+|abstract\s+|default\s+|native\s+|strictfp\s+)*[\w<>\[\].,$]+\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:throws\s+[^{]+)?\s*\{/gm;
// Guard keywords: se per qualche motivo il parser euristico estrae questi nomi, skip.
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