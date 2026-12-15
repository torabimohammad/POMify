// "Safe" merge between an existing Java class and a generated one.
import { RESERVED } from "./mergeJava.constants.js";
import { splitHeaderBody, extractImports, dedupePreserveOrder } from "./mergeJava.header.js";
import { extractFields, findFieldInsertPos } from "./mergeJava.fields.js";
import { buildExistingMethodSignatures, buildMethodSignature, extractMethodBlocksRobust, tryGetFirstClassName, } from "./mergeJava.methods.js";
import { mainType, onlyMainClass, readTypes, sideTypes } from "./mergeJava.types.js";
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
    // 2) MERGE FIELDS (before the manufacturer/first method)
    const incomingClassName = tryGetFirstClassName(incoming);
    const exFields = extractFields(onlyMainClass(existing));
    const incFields = extractFields(onlyMainClass(incoming, incomingClassName));
    const existingFieldNames = new Set(exFields.map((f) => f.name));
    const newFields = incFields.filter((f) => !existingFieldNames.has(f.name));
    let withFields = existing;
    if (newFields.length) {
        const pos = findFieldInsertPos(onlyMainClass(existing));
        const block = newFields
            .map((f) => {
            const normalized = f.full.replace(/^\s*/, "    ");
            return normalized.endsWith("\n") ? normalized : normalized + "\n";
        })
            .join("") + "\n";
        withFields = existing.slice(0, pos) + block + existing.slice(pos);
    }
    // 3) Existing methods (AST): set of signatures name/paramCount
    const existingMethods = buildExistingMethodSignatures(withFields);
    // 4) Extract methods from incoming data in a robust manner (NO if/for)
    const newMethodBlocks = extractMethodBlocksRobust(incoming, incomingClassName);
    let addBlock = "";
    for (const mb of newMethodBlocks) {
        if (!mb.sig) {
            r.skippedExisting++;
            continue;
        }
        if (incomingClassName && mb.sig.name === incomingClassName) {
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
    // 5) Insert the new methods before the final ‘}’ of the main class — on the text with the fields
    const types = readTypes(withFields);
    const main = mainType(types);
    const insertPos = main ? main.end - 1 : withFields.length;
    // Inner and helper classes are kept as whole blocks: a new one is added, an existing one gets its new members.
    const incTypes = readTypes(incoming);
    const incMain = mainType(incTypes, incomingClassName);
    let sideAfter = "";
    const edits = [];
    for (const t of sideTypes(incTypes, incMain)) {
        const text = incoming.slice(t.start, t.end);
        const own = sideTypes(types, main).find((x) => x.name === t.name);
        if (own) {
            const old = withFields.slice(own.start, own.end);
            const grown = mergeInnerClass(old, text, t.name);
            if (grown !== old) {
                edits.push({ start: own.start, end: own.end, text: grown });
            }
        }
        else if (t.depth === 0) {
            sideAfter += "\n\n" + text + "\n";
        }
        else {
            addBlock += "\n\n  " + text + "\n";
        }
    }
    if (addBlock) {
        edits.push({ start: insertPos, end: insertPos, text: addBlock });
    }
    let bodyWithAdds = withFields;
    for (const e of edits.sort((a, b) => b.start - a.start)) {
        bodyWithAdds = bodyWithAdds.slice(0, e.start) + e.text + bodyWithAdds.slice(e.end);
    }
    bodyWithAdds += sideAfter;
    // 6) Recompose header (package + imports merged) + rest (without duplicating it)
    const restRaw = splitHeaderBody(bodyWithAdds).rest;
    // Hardening: removes any remaining packages/imports at the top
    const rest = restRaw
        .replace(/^\s*package\s+[^\n;]+;\s*/m, "")
        .replace(/^(?:\s*import\s+(?:static\s+)?[^\n;]+;\s*)+/m, "");
    const header = (ex.pkg || inc.pkg || "") +
        (importsMerged.length ? importsMerged.join("\n") + "\n\n" : "");
    const merged = header + rest;
    return { merged, report: r };
}
// Add the new fields and methods of an inner class to the version that is already there (existing members stay).
function mergeInnerClass(existing, incoming, name) {
    const have = new Set(extractFields(onlyMainClass(existing, name)).map((f) => f.name));
    const fields = extractFields(onlyMainClass(incoming, name)).filter((f) => !have.has(f.name));
    const key = (b) => (b.sig ? buildMethodSignature(b.sig.name, b.sig.paramCount) : "");
    const known = new Set(extractMethodBlocksRobust(existing, name).map(key));
    const methods = extractMethodBlocksRobust(incoming, name).filter((b) => b.sig && b.sig.name !== name && !known.has(key(b)));
    if (!fields.length && !methods.length) {
        return existing;
    }
    const close = existing.lastIndexOf("}");
    const open = existing.indexOf("{") + 1;
    return (existing.slice(0, open) + fields.map((f) => "\n" + f.full.trim()).join("") + existing.slice(open, close) +
        methods.map((b) => "\n" + b.text.trim() + "\n").join("") + existing.slice(close));
}
//# sourceMappingURL=mergeJava.js.map