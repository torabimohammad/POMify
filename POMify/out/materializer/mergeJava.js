// src/materializer/mergeJava.ts
// Safe merge tra una classe Java esistente e una generata.
// Obiettivo: aggiungere SOLO imports/fields/metodi mancanti, senza mai
// introdurre statement (if/for/while/...) a livello classe.
import { RE_CLASS_CLOSE, RESERVED } from "./mergeJava.constants.js";
import { splitHeaderBody, extractImports, dedupePreserveOrder } from "./mergeJava.header.js";
import { extractFields, findFieldInsertPos } from "./mergeJava.fields.js";
import { buildExistingMethodSignatures, buildMethodSignature, extractMethodBlocksRobust, tryGetFirstClassName, } from "./mergeJava.methods.js";
export function mergeJavaNonDestructive(existing, incoming) {
    const r = {
        filePath: "",
        addedMethods: 0,
        skippedExisting: 0,
        addedImports: 0,
    };
    // 1) Header & imports
    const ex = splitHeaderBody(existing);
    const inc = splitHeaderBody(incoming);
    const exImports = extractImports(ex.importsBlock);
    const incImports = extractImports(inc.importsBlock);
    const importsMerged = dedupePreserveOrder(exImports, incImports).sort((a, b) => a.localeCompare(b));
    r.addedImports = Math.max(0, importsMerged.length - exImports.length);
    // 2) MERGE FIELDS (prima del costruttore / primo metodo)
    const exFields = extractFields(existing);
    const incFields = extractFields(incoming);
    const existingFieldNames = new Set(exFields.map((f) => f.name));
    const newFields = incFields.filter((f) => !existingFieldNames.has(f.name));
    let withFields = existing;
    if (newFields.length) {
        const pos = findFieldInsertPos(existing);
        const block = newFields
            .map((f) => {
            const normalized = f.full.replace(/^\s*/, "    ");
            return normalized.endsWith("\n") ? normalized : normalized + "\n";
        })
            .join("") + "\n";
        withFields = existing.slice(0, pos) + block + existing.slice(pos);
    }
    // 3) Metodi esistenti (AST): set di firme name/paramCount
    const existingMethods = buildExistingMethodSignatures(withFields);
    // 4) Estrai metodi dall’incoming in modo robusto (NO if/for)
    const incomingClassName = tryGetFirstClassName(incoming);
    const newMethodBlocks = extractMethodBlocksRobust(incoming, incomingClassName);
    let addBlock = "";
    for (const mb of newMethodBlocks) {
        if (!mb.sig) {
            r.skippedExisting++;
            continue;
        }
        if (incomingClassName && mb.sig.name === incomingClassName) {
            // costruttore (se mai entrasse) -> skip
            r.skippedExisting++;
            continue;
        }
        if (RESERVED.has(mb.sig.name)) {
            r.skippedExisting++;
            continue;
        }
        const key = buildMethodSignature(mb.sig.name, mb.sig.paramCount);
        if (existingMethods.has(key)) {
            r.skippedExisting++;
            continue;
        }
        addBlock += "\n\n" + mb.text.trimEnd() + "\n";
        r.addedMethods++;
    }
    // 5) Inserisci i metodi nuovi prima della '}' finale — sul testo con i fields
    const endMatch = withFields.match(RE_CLASS_CLOSE);
    const insertPos = endMatch
        ? withFields.lastIndexOf(endMatch[0])
        : withFields.length;
    const bodyWithAdds = addBlock
        ? withFields.slice(0, insertPos) + addBlock + withFields.slice(insertPos)
        : withFields;
    // 6) Ricomponi header (package + imports merged) + resto (senza duplicarlo)
    const restRaw = splitHeaderBody(bodyWithAdds).rest;
    // Hardening: rimuove eventuali package/import rimasti in testa
    const rest = restRaw
        .replace(/^\s*package\s+[^\n;]+;\s*/m, "")
        .replace(/^(?:\s*import\s+(?:static\s+)?[^\n;]+;\s*)+/m, "");
    const header = (ex.pkg || inc.pkg || "") +
        (importsMerged.length ? importsMerged.join("\n") + "\n\n" : "");
    const merged = header + rest;
    return { merged, report: r };
}
//# sourceMappingURL=mergeJava.js.map