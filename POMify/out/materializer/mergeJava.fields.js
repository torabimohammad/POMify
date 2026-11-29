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
//Find the right place to insert new fields
export function findFieldInsertPos(src) {
    // 1) Before constructors
    const ctorMatch = src.match(RE_CTOR);
    if (ctorMatch && ctorMatch.index !== undefined) {
        return ctorMatch.index;
    }
    // Before methods
    RE_METHOD_HEADER_BLOCK.lastIndex = 0;
    const m = RE_METHOD_HEADER_BLOCK.exec(src);
    if (m && m.index !== undefined) {
        return m.index;
    }
    // 3) As fallback: before the final '}'
    const endMatch = src.match(RE_CLASS_CLOSE);
    if (endMatch && endMatch.index !== undefined) {
        return src.lastIndexOf(endMatch[0]);
    }
    // Last fallback = end of file
    return src.length;
}
//# sourceMappingURL=mergeJava.fields.js.map