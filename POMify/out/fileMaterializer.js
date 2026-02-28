// ==============================
// Project: GT-o-POM (VS Code ext)
// ==============================
/*
----------------------------------
WHAT: Takes the model output (list of Java files) and writes them into your repo.
WHERE: Called by commands inside `extension.ts` after an AI response is parsed.
WHY: Centralize path & package handling and (optionally) merge.
HOW: For each file, we normalize package, compute a deduplicated relative path, create folders, write/merge.
*/
import * as path from "path";
import * as fs from "fs/promises";
//Regex helper
const RE_HAS_PACKAGE = /\bpackage\s+[^\n;]+;/;
const RE_JUNIT_ANNOT = /\b@(Test|BeforeEach|AfterEach|BeforeAll|AfterAll)\b/;
const RE_JUNIT_IMPORT = /org\.junit\.jupiter\./;
const RE_TESTS_DIR = /(^|[\\/])tests([\\/]|$)/i;
//Verifica che data.files esista e sia un array. In caso contrario stampa a console l'oggetto che ha ricevuto e lancia un messaggio di errore chiaro in modo da debuggare risposte "sporchissime" del modello
export function ensureFilesArray(data) {
    if (!data || !Array.isArray(data.files)) {
        console.error("RAW RESPONSE (no files array):\n", data);
        throw new Error("La risposta del modello non contiene 'files' come array.");
    }
}
//Guard di validazione, restituirà true se il percorso contiene tests/ oppure il package contiene .tests oppure se troviamo annotazioni o import JUnit nel contenuto. E' una euristica.
function defaultIsTest(content, cleanedPath) {
    return (RE_TESTS_DIR.test(cleanedPath) ||
        /\bpackage\s+[^\n;]*\.?tests\s*;/.test(content) ||
        RE_JUNIT_ANNOT.test(content) ||
        RE_JUNIT_IMPORT.test(content));
}
//Normalizzazione della riga di package, se esiste già un package lo rimpiazza con package ${targetPkg}; e se manca invece lo inserisce all'inzio con una riga vuota dopo. Così garantisce che ogni file abbiano package desiderato (pages o tests)
function normalizePackageLine(content, targetPkg) {
    return RE_HAS_PACKAGE.test(content)
        ? content.replace(RE_HAS_PACKAGE, `package ${targetPkg};`)
        : `package ${targetPkg};\n\n${content}`;
}
//path.normalize elimina stranezze tra cui ./, \ e così via, rimuove eventuali prefissi src/test/java se presenti e rimuove eventuali prefissi di root pages/ o test/ ed evita doppioni.
function cleanRelativePath(rawRelPath) {
    return path
        .normalize(rawRelPath || "")
        .replace(/^(\.?[\\/])?src[\\/]test[\\/]java[\\/]/i, "")
        // rimuovi eventuale root "pages/" o "tests/" se presente
        .replace(/^(pages|tests)[\\/]+/i, "");
}
//Cerca class NomeClasse nel contenuto, se trovato usa NomeClasse.java altrimenti genera generated<timestamp>.java
function deriveFilenameFromClass(javaContent) {
    const m = javaContent.match(/\bclass\s+([A-Za-z0-9_]+)/);
    const cls = m?.[1] || `Generated${Date.now()}`;
    return cls.endsWith(".java") ? cls : `${cls}.java`;
}
//Calcolo del path relativo finale. Prende il nome file da cleanedPath oppure lo deduce dalla classe. Se nel contentuo c'è un package p.q.r. converte il package in cartelle p/q/r e ritorna p/q/r/Nome.java, se non ci fosse il package (ma è quasi impossibile perché è forzato), ritorna solo Nome.java. Il package decide la struttura delle cartelle e non l'eventuale sotto-percorso suggerito dal modello.
function computeRelPath(cleanedPath, contentWithPkg) {
    const fileNameOnly = path.basename(cleanedPath || deriveFilenameFromClass(contentWithPkg));
    const pkg = contentWithPkg.match(/\bpackage\s+([^\s;]+)\s*;/)?.[1];
    if (pkg) {
        const pkgPath = pkg.replace(/\./g, "/");
        return path.join(pkgPath, fileNameOnly);
    }
    return fileNameOnly;
}
/**
* Reusable main function:
* - validate files
* - decide pages/tests
* - force package line (using basePackagePages/basePackageTests)
* - calculate a clean relative path
* - write to disk
* Returns a small summary useful for logs/callers.
*/
//Qua abbiamo la funzione principale.
export async function materializeGeneratedFiles(data, opts) {
    ensureFilesArray(data); //validiamo la risposta.
    //Destrutturiamo opts con default:
    const { outAbsPages, outAbsTests, basePackagePages = "pages", basePackageTests = "tests", classifyIsTest = defaultIsTest, } = opts;
    //Inizializzazione contatori
    let pagesCount = 0;
    let testsCount = 0;
    const writtenFiles = [];
    /* HELPER PER IL MERGE DELLE CLASSI JAVA (PO) */
    //We want to merge PO
    const extractImports = (src) => Array.from(src.matchAll(/^\s*import\s+[^\n;]+;/gm)).map(m => m[0]); //Estrare tutte le righe 'import...'
    function extractClassName(src) {
        return src.match(/\bclass\s+([A-Za-z0-9_]+)/)?.[1] || null;
    } //Estrare il nome della classe
    function extractMethodSigs(src) {
        const methodRegex = /^\s*(public|protected|private)\s+[^{]+\([^\)]*\)/gm;
        return new Set(Array.from(src.matchAll(methodRegex)).map(m => m[0].replace(/\s+/g, " ").trim()));
    } //Estrae firme dei metodi (visibilità + return + nome + parametri) senza corpo e le normalizza (spazi compressi).
    const stripImports = (src) => src.replace(/^\s*import\s+[^\n;]+;\s*\n?/gm, "");
    const stripPackage = (src) => src.replace(/^\s*package\s+[^\n;]+;\s*\n*/m, ""); //Rimuoviamo import e riga di package
    const unique = (arr) => Array.from(new Set(arr)); //Dedupe generico via Set
    function mergeJavaClasses(existingSrc, incomingSrc) {
        // 1) package: tieni quello ESISTENTE
        const pkgLineMatch = existingSrc.match(/^\s*package\s+[^\n;]+;/m);
        const pkgLine = pkgLineMatch ? pkgLineMatch[0] : "";
        // 2) imports: unione (dedupe)
        const importsExisting = extractImports(existingSrc);
        const importsIncoming = extractImports(incomingSrc);
        const imports = unique([...importsExisting, ...importsIncoming]).sort();
        // 3) corpi classi (senza package/import)
        const bodyExisting = stripImports(stripPackage(existingSrc));
        const bodyIncoming = stripImports(stripPackage(incomingSrc));
        // 3a) campi: aggiungi quelli nuovi non presenti (grezzo ma efficace)
        // considera linee con "By ..." o "private ..." prima dei metodi
        const fieldRegex = /^\s*(private|protected|public)\s+[A-Za-z0-9_<>\[\].]+\s+[A-Za-z0-9_]+\s*(=\s*[^;]+)?;/gm;
        const existingFields = Array.from(bodyExisting.matchAll(fieldRegex)).map(m => m[0]);
        const incomingFields = Array.from(bodyIncoming.matchAll(fieldRegex)).map(m => m[0]);
        const newFields = incomingFields.filter(line => !existingFields.some(ex => ex.trim() === line.trim()));
        // 3b) metodi: aggiungi solo quelli nuovi (match su firma)
        const methodRegex = /^\s*(public|protected|private)\s+[^{]+\([^\)]*\)\s*\{[\s\S]*?\n\}/gm;
        const existingMethods = Array.from(bodyExisting.matchAll(methodRegex)).map(m => m[0]);
        const incomingMethods = Array.from(bodyIncoming.matchAll(methodRegex)).map(m => m[0]);
        // chiave metodo: visibilità+return+nome+parametri (senza corpo)
        const methodSig = (methodSrc) => (methodSrc.match(/^\s*(public|protected|private)\s+[^{]+\([^\)]*\)/m)?.[0] || "").replace(/\s+/g, " ").trim();
        const existingSigs = new Set(existingMethods.map(methodSig));
        const newMethods = incomingMethods.filter(m => !existingSigs.has(methodSig(m)));
        // 4) ricomponi: pkg + imports + corpo esistente + nuovi campi/metodi
        // Inseriamo nuovi campi/metodi PRIMA dell'ultima "}" di chiusura classe
        const closingBraceIndex = bodyExisting.lastIndexOf("}");
        let mergedBody;
        if (closingBraceIndex > -1) {
            const before = bodyExisting.slice(0, closingBraceIndex).trimEnd();
            const after = bodyExisting.slice(closingBraceIndex);
            const additions = (newFields.length ? "\n  // --- merged fields ---\n  " + newFields.join("\n  ") + "\n" : "") +
                (newMethods.length ? "\n  // --- merged methods ---\n  " + newMethods.join("\n\n  ") + "\n" : "");
            mergedBody = before + additions + "\n" + after;
        }
        else {
            // fallback: non trovata "}" finale → append in coda
            mergedBody = bodyExisting + "\n" +
                (newFields.length ? "// --- merged fields ---\n" + newFields.join("\n") + "\n" : "") +
                (newMethods.length ? "// --- merged methods ---\n" + newMethods.join("\n\n") + "\n" : "");
        }
        const header = pkgLine ? pkgLine + "\n\n" : "";
        const importsBlock = imports.length ? imports.join("\n") + "\n\n" : "";
        return header + importsBlock + mergedBody;
    }
    //Ora processiamo tutti i file in parallelo 
    await Promise.all(data.files.map(async (f) => {
        if (!f || typeof f.content !== "string") {
            console.error("Voce files malformata:", f);
            throw new Error("Voce 'files' malformata (manca 'content').");
        } //Se f non ha content stringa allora c'è un errore
        const cleanedPath = cleanRelativePath(typeof f.path === "string" ? f.path.trim() : ""); //pulizia del path
        const isTest = classifyIsTest(f.content, cleanedPath); //Controlliamo se è test o page
        const targetPkg = isTest ? basePackageTests : basePackagePages; //vediamo il target del package
        const contentWithPkg = normalizePackageLine(f.content, targetPkg); //forziamo la riga package
        const relPath = computeRelPath(cleanedPath, contentWithPkg); //calcoliamo il percorso relativo finale
        const baseDir = isTest ? outAbsTests : outAbsPages; //directory di base
        const fileAbs = path.join(baseDir, relPath); //path assoluto
        if (!isTest && opts.existingIndex) { //se non è test e opts.existingIndex è presente, allora
            const cls = extractClassName(contentWithPkg); //prendiamo il nome della classe. Se esiste già nell'indice estriamo le firme metodi incoming, prendiamo le firme esistenti dall'indice e se non ci sono nuove firme "skippiamo".
            if (cls && opts.existingIndex.hasClass(cls)) {
                const incomingSigs = extractMethodSigs(contentWithPkg);
                const existingSigs = opts.existingIndex.getMethodSigs?.(cls) || new Set();
                const hasNewMethods = Array.from(incomingSigs).some(sig => !existingSigs.has(sig));
                if (!hasNewMethods && opts.mergePolicy === "skip-if-duplicate") {
                    // identico/nessun metodo nuovo → skip scrittura (evita ridondanza)
                    writtenFiles.push(fileAbs + " (skipped duplicate)");
                    pagesCount++;
                    return; // passa al prossimo file
                }
                // se ci sono metodi nuovi → lascia fare al merge intelligente già implementato
            }
        }
        await fs.mkdir(path.dirname(fileAbs), { recursive: true }); //Crea le cartelle necessarie
        // === politica conflitti ===
        const exists = await fs
            .access(fileAbs)
            .then(() => true)
            .catch(() => false);
        if (!exists) { //Se non esiste il file, crealo
            await fs.writeFile(fileAbs, contentWithPkg, "utf8");
        }
        else {
            if (isTest) {
                // TEST: sovrascrivi (ma fai un .bak alla prima sovrascrittura)
                const bak = fileAbs + ".bak";
                const hasBak = await fs
                    .access(bak)
                    .then(() => true)
                    .catch(() => false);
                if (!hasBak) {
                    const prev = await fs.readFile(fileAbs, "utf8");
                    await fs.writeFile(bak, prev, "utf8");
                }
                await fs.writeFile(fileAbs, contentWithPkg, "utf8");
            }
            else {
                // PAGE: fai merge intelligente
                const prev = await fs.readFile(fileAbs, "utf8");
                const merged = mergeJavaClasses(prev, contentWithPkg);
                // backup solo la prima volta che tocchiamo quel file
                const bak = fileAbs + ".bak";
                const hasBak = await fs
                    .access(bak)
                    .then(() => true)
                    .catch(() => false);
                if (!hasBak) {
                    await fs.writeFile(bak, prev, "utf8");
                }
                await fs.writeFile(fileAbs, merged, "utf8");
            }
        }
        writtenFiles.push(fileAbs);
        if (isTest)
            testsCount++;
        else
            pagesCount++;
    }));
    return { written: writtenFiles.length, pages: pagesCount, tests: testsCount, files: writtenFiles };
}
//# sourceMappingURL=fileMaterializer.js.map