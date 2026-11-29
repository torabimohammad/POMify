// src/indexer.ts
import * as path from "path";
import { promises as fsp } from "fs";
import { parseJavaUnit } from "./parser/javaAst.js";
// Scans the provided roots and builds an index of all Java classes found, with methods and (optionally) locators.
export async function buildPOIndex(roots) {
    const classes = {};
    for (const root of roots) {
        await scanDirectory(root, classes);
    }
    return { classes };
}
// Save the index to disk in JSON format (for caching).
export async function savePOIndex(indexPath, idx) {
    await fsp.mkdir(path.dirname(indexPath), { recursive: true });
    await fsp.writeFile(indexPath, JSON.stringify(idx, null, 2), "utf8");
}
// Loads a previously saved index, if it exists.
export async function loadPOIndex(indexPath) {
    try {
        const txt = await fsp.readFile(indexPath, "utf8");
        return JSON.parse(txt);
    }
    catch {
        return null;
    }
}
async function scanDirectory(dir, classes) {
    let entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    }
    catch {
        return;
    }
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // skip directories to ignore
            if (entry.name === "node_modules" ||
                entry.name.startsWith(".") ||
                entry.name === "out" ||
                entry.name === "target") {
                continue;
            }
            await scanDirectory(fullPath, classes);
        }
        else if (entry.isFile() && entry.name.endsWith(".java")) {
            await indexJavaFile(fullPath, classes);
        }
    }
}
async function indexJavaFile(filePath, classes) {
    let source;
    try {
        source = await fsp.readFile(filePath, "utf8");
    }
    catch {
        return;
    }
    const unit = parseJavaUnit(source, filePath);
    for (const cls of unit.classes) {
        const className = cls.name;
        if (!className)
            continue;
        const fqn = unit.packageName
            ? `${unit.packageName}.${className}`
            : className;
        const methods = cls.methods.map((m) => {
            const signature = buildMethodSignature(m);
            return {
                name: m.name,
                signature,
                hash: simpleHash(signature),
            };
        });
        const ci = {
            fqn,
            className,
            filePath,
            methods,
            locatorNames: [...cls.locatorNames],
        };
        // We index both by simple name and by FQN, as in the original comment (“key: className or FQN”).
        classes[className] = ci;
        if (fqn && fqn !== className) {
            classes[fqn] = ci;
        }
    }
}
// Build a simple signature for the method, stable with minor formatting changes: we only use name + number of parameters.
function buildMethodSignature(m) {
    return `${m.name}/${m.paramCount}`;
}
// Very simple and deterministic hash based on signature. It does not need to be cryptographically secure, just stable.
function simpleHash(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    // concise hexadecimal representation
    return hash.toString(16);
}
//# sourceMappingURL=indexer.js.map