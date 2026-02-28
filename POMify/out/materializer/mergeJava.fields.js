// src/materializer/mergeJava.fields.ts
import { RE_CLASS_CLOSE, RE_CTOR, RE_FIELD, RE_METHOD_HEADER_BLOCK, } from "./mergeJava.constants.js";
export function extractFields(src) {
    const fields = [];
    for (const m of src.matchAll(RE_FIELD)) {
        const [full, type, name] = m;
        if (!full || !name)
            continue;
        fields.push({ type: type || "", name, full });
    }
    return fields;
}
/**
 * Trova la posizione giusta dove inserire nuovi fields:
 *  - prima del primo costruttore, se c'è
 *  - altrimenti prima del primo metodo
 *  - altrimenti subito prima della '}' finale della classe
 */
export function findFieldInsertPos(src) {
    // 1) Prima del costruttore
    const ctorMatch = src.match(RE_CTOR);
    if (ctorMatch && ctorMatch.index !== undefined) {
        return ctorMatch.index;
    }
    // 2) Prima del primo metodo (testata)
    RE_METHOD_HEADER_BLOCK.lastIndex = 0;
    const m = RE_METHOD_HEADER_BLOCK.exec(src);
    if (m && m.index !== undefined) {
        return m.index;
    }
    // 3) Fallback: prima della '}' finale
    const endMatch = src.match(RE_CLASS_CLOSE);
    if (endMatch && endMatch.index !== undefined) {
        return src.lastIndexOf(endMatch[0]);
    }
    // Ultimo fallback: fine file
    return src.length;
}
//# sourceMappingURL=mergeJava.fields.js.map