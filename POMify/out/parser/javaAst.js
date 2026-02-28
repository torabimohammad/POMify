import * as javaParser from "java-parser";
const { parse } = javaParser;
/**
 * Entry point grezzo: parse → CST.
 */
export function parseJavaCst(source) {
    return parse(source);
}
/**
 * Entry point “vero” che useremo nel resto del codice:
 * da sorgente Java → package, imports, classi, metodi, locator.
 */
export function parseJavaUnit(source, filePath) {
    const cst = parseJavaCst(source);
    const rootChildren = cst.children ?? {};
    const ordinary = rootChildren.ordinaryCompilationUnit?.[0];
    if (!ordinary) {
        return { packageName: undefined, imports: [], classes: [] };
    }
    const packageName = extractPackageName(ordinary);
    const imports = extractImports(ordinary, source);
    const classes = extractClasses(ordinary, source, filePath);
    return { packageName, imports, classes };
}
/**
 * Utility di debug: piccola outline del CST.
 */
export function cstOutline(cst, maxDepth = 2) {
    const lines = [];
    function walk(node, depth, label) {
        if (!node || depth > maxDepth)
            return;
        const children = node.children ?? {};
        const keys = Object.keys(children);
        const name = node.name ?? label ?? "root";
        lines.push(`${"  ".repeat(depth)}- ${name} (${keys.join(", ")})`);
        if (depth === maxDepth)
            return;
        for (const key of keys) {
            const arr = children[key];
            if (!Array.isArray(arr))
                continue;
            const child = arr[0];
            if (child && typeof child === "object" && "children" in child) {
                walk(child, depth + 1, key);
            }
        }
    }
    walk(cst, 0, "compilationUnit");
    return lines.join("\n");
}
/* ============================================================
 *  Helpers interni
 * ========================================================== */
/**
 * Estrae il nome del package: com.example.pages
 */
function extractPackageName(ordinary) {
    const pkgArr = ordinary.children?.packageDeclaration;
    if (!pkgArr || pkgArr.length === 0)
        return undefined;
    const pkgNode = pkgArr[0];
    const ids = pkgNode.children?.Identifier ?? [];
    const parts = ids.map((t) => t.image).filter(Boolean);
    if (parts.length === 0)
        return undefined;
    return parts.join(".");
}
/**
 * Estrae tutte le import come testo originale ("import ...;").
 * Qui utilizziamo la location del nodo CST per ritagliare la substring
 * dal sorgente, così non dobbiamo ricostruire a mano static/* ecc.
 */
function extractImports(ordinary, source) {
    const impNodes = ordinary.children?.importDeclaration ?? [];
    const result = [];
    for (const node of impNodes) {
        const text = sliceText(source, node);
        if (!text)
            continue;
        const line = text.trim();
        if (line.length > 0) {
            result.push(line);
        }
    }
    return result;
}
/**
 * Estrae classi, metodi e locator.
 */
function extractClasses(ordinary, source, filePath) {
    const typeDecls = ordinary.children?.typeDeclaration ?? [];
    const classes = [];
    for (const td of typeDecls) {
        const tdChildren = td.children ?? {};
        const classDecl = tdChildren.classDeclaration?.[0];
        if (!classDecl)
            continue;
        // In genere: classDeclaration → normalClassDeclaration
        const normal = classDecl.children?.normalClassDeclaration?.[0] ?? classDecl;
        // Proviamo prima a leggere un Identifier dal CST...
        let className;
        const idTokens = normal.children?.Identifier ?? [];
        if (idTokens.length > 0) {
            // in molti casi il nome della classe è l’ultimo Identifier in questo nodo
            const last = idTokens[idTokens.length - 1];
            className = last?.image;
        }
        // Se per qualche motivo non troviamo niente, facciamo fallback sul testo grezzo
        if (!className) {
            const headerText = sliceText(source, normal) ?? "";
            const m = headerText.match(/\bclass\s+([A-Za-z_][A-Za-z0-9_]*)/);
            if (m) {
                className = m[1];
            }
        }
        if (!className) {
            className = "Anonymous";
        }
        const body = normal.children?.classBody?.[0];
        let methods = [];
        let locatorNames = [];
        if (body) {
            methods = extractMethodsFromClassBody(body);
            locatorNames = extractLocatorsFromClassBody(body, source);
        }
        classes.push({
            name: className,
            filePath,
            methods,
            locatorNames,
        });
    }
    return classes;
}
/**
 * Estrae tutti i metodi (NO costruttori) da una classBody.
 */
function extractMethodsFromClassBody(body) {
    const result = [];
    const bodyDecls = body.children?.classBodyDeclaration ?? [];
    for (const cbd of bodyDecls) {
        const member = cbd.children?.classMemberDeclaration?.[0];
        if (!member)
            continue;
        const mChildren = member.children ?? {};
        const methodDecl = mChildren.methodDeclaration?.[0];
        if (!methodDecl) {
            // Qui potremmo avere constructorDeclaration, nested class, ecc. → li ignoriamo.
            continue;
        }
        const header = methodDecl.children?.methodHeader?.[0];
        const declarator = header?.children?.methodDeclarator?.[0];
        const idToken = declarator?.children?.Identifier?.[0];
        const name = idToken?.image ?? "anonymous";
        // Conta i parametri (formalParameterList → formalParameter* + lastFormalParameter?).
        let paramCount = 0;
        const fplNode = declarator?.children?.formalParameterList?.[0];
        if (fplNode) {
            const fp = fplNode.children?.formalParameter ?? [];
            const lastFp = fplNode.children?.lastFormalParameter ?? [];
            paramCount =
                (Array.isArray(fp) ? fp.length : 0) +
                    (Array.isArray(lastFp) ? lastFp.length : 0);
        }
        result.push({ name, paramCount });
    }
    return result;
}
/**
 * Estrae i nomi dei campi che sembrano locator (By...)
 * dalla classBody.
 *
 * Strategia:
 *  - cerchiamo fieldDeclaration
 *  - prendiamo il testo originale del campo
 *  - se contiene "By." lo consideriamo un locator
 *  - estraiamo il nome delle variabili dichiarate.
 */
function extractLocatorsFromClassBody(body, source) {
    const names = [];
    const bodyDecls = body.children?.classBodyDeclaration ?? [];
    for (const cbd of bodyDecls) {
        const member = cbd.children?.classMemberDeclaration?.[0];
        if (!member)
            continue;
        const mChildren = member.children ?? {};
        const fieldDecl = mChildren.fieldDeclaration?.[0];
        if (!fieldDecl)
            continue;
        const fieldText = sliceText(source, fieldDecl) ?? "";
        // Heuristica semplice: consideriamo locator solo i campi che usano "By."
        if (!/\bBy\s*\./.test(fieldText)) {
            continue;
        }
        // fieldDeclaration → unannType variableDeclaratorList ';'
        const vdl = fieldDecl.children?.variableDeclaratorList?.[0];
        const varDecls = vdl?.children?.variableDeclarator ?? [];
        for (const vd of varDecls) {
            const vdi = vd.children?.variableDeclaratorId?.[0];
            const idTokens = vdi?.children?.Identifier ?? [];
            const idToken = idTokens[0];
            const varName = idToken?.image;
            if (varName) {
                names.push(varName);
            }
        }
    }
    return names;
}
/**
 * Ritaglia dal sorgente il testo coperto da un nodo CST
 * usando la sua location (startOffset / endOffset).
 */
function sliceText(source, node) {
    if (!node || typeof node !== "object")
        return undefined;
    const loc = node.location;
    if (!loc)
        return undefined;
    const { startOffset, endOffset } = loc;
    if (typeof startOffset !== "number" ||
        typeof endOffset !== "number" ||
        startOffset < 0 ||
        endOffset < startOffset ||
        endOffset > source.length) {
        return undefined;
    }
    return source.slice(startOffset, endOffset + 1);
}
//# sourceMappingURL=javaAst.js.map