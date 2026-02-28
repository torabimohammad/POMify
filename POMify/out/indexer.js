// src/indexer.ts
import * as path from "path";
import { promises as fsp } from "fs";
import { parseJavaUnit } from "./parser/javaAst.js";
/* ============================================================
 *  API
 * ========================================================== */
/**
 * Scansiona le root fornite e costruisce un indice di tutte
 * le classi Java trovate, con metodi e (facoltativamente) locator.
 */
export async function buildPOIndex(roots) {
    const classes = {};
    for (const root of roots) {
        await scanDirectory(root, classes);
    }
    return { classes };
}
/**
 * Salva l'indice su disco in formato JSON (per caching).
 */
export async function savePOIndex(indexPath, idx) {
    await fsp.mkdir(path.dirname(indexPath), { recursive: true });
    await fsp.writeFile(indexPath, JSON.stringify(idx, null, 2), "utf8");
}
/**
 * Carica un indice precedentemente salvato, se esiste.
 */
export async function loadPOIndex(indexPath) {
    try {
        const txt = await fsp.readFile(indexPath, "utf8");
        return JSON.parse(txt);
    }
    catch {
        return null;
    }
}
/* ============================================================
 *  Implementazione interna
 * ========================================================== */
async function scanDirectory(dir, classes) {
    let entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    }
    catch {
        // cartella non leggibile / non esistente → ignora
        return;
    }
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            // saltiamo directory "ovvie" da ignorare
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
        // Indizziamo sia per nome semplice che per FQN,
        // come nel commento originale ("key: className or FQN").
        classes[className] = ci;
        if (fqn && fqn !== className) {
            classes[fqn] = ci;
        }
    }
}
/**
 * Costruisce una firma semplice per il metodo, stabile a piccoli cambi
 * di formattazione: usiamo solo nome + numero di parametri.
 *
 * In futuro potremo arricchirla con i tipi dei parametri/return se servisse.
 */
function buildMethodSignature(m) {
    return `${m.name}/${m.paramCount}`;
}
/**
 * Hash molto semplice e deterministico basato sulla signature.
 * Non deve essere crittograficamente sicuro, solo stabile.
 */
function simpleHash(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
    // rappresentazione esadecimale concisa
    return hash.toString(16);
}
//# sourceMappingURL=indexer.js.map