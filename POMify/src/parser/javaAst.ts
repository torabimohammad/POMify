import * as javaParser from "java-parser";
import type { CstNode } from "java-parser";

const { parse } = javaParser;

export type JavaCst = CstNode;

// Simplified AST model that we will use in the project (the one that will then feed the indexer, standardizer, merge, etc.).
export interface ParsedMethod {
    name: string;
    // Number of parameters in the method (without going into types); we will need this to construct simple signatures and calculate overlaps.
    paramCount: number;
}

export interface ParsedClass {
    name: string;
    filePath: string;
    methods: ParsedMethod[];
    // Field names that look like locators (By...)
    locatorNames: string[];
}

export interface ParsedUnit {
    packageName?: string;
    imports: string[]; // rows "import ....;"
    classes: ParsedClass[];
}

// Raw entry point: parse → CST
export function parseJavaCst(source: string): JavaCst {
    return parse(source);
}

// The “true” entry point that we will use in the rest of the code: from Java source → package, imports, classes, methods, locator.
export function parseJavaUnit(
    source: string,
    filePath: string
): ParsedUnit {
    const cst: any = parseJavaCst(source);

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

// Little cst outline
export function cstOutline(
    cst: JavaCst,
    maxDepth = 2
): string {
    const lines: string[] = [];

    function walk(node: any, depth: number, label: string) {
        if (!node || depth > maxDepth) return;

        const children = node.children ?? {};
        const keys = Object.keys(children);

        const name = node.name ?? label ?? "root";
        lines.push(`${"  ".repeat(depth)}- ${name} (${keys.join(", ")})`);

        if (depth === maxDepth) return;

        for (const key of keys) {
            const arr = children[key];
            if (!Array.isArray(arr)) continue;
            const child = arr[0];
            if (child && typeof child === "object" && "children" in child) {
                walk(child, depth + 1, key);
            }
        }
    }

    walk(cst as any, 0, "compilationUnit");
    return lines.join("\n");
}


// Extract name package
function extractPackageName(ordinary: any): string | undefined {
    const pkgArr = ordinary.children?.packageDeclaration;
    if (!pkgArr || pkgArr.length === 0) return undefined;

    const pkgNode = pkgArr[0];
    const ids = pkgNode.children?.Identifier ?? [];
    const parts = ids.map((t: any) => t.image).filter(Boolean);

    if (parts.length === 0) return undefined;
    return parts.join(".");
}

// Extract original imports
function extractImports(ordinary: any, source: string): string[] {
    const impNodes: any[] = ordinary.children?.importDeclaration ?? [];
    const result: string[] = [];

    for (const node of impNodes) {
        const text = sliceText(source, node);
        if (!text) continue;
        const line = text.trim();
        if (line.length > 0) {
            result.push(line);
        }
    }

    return result;
}


// Extract classes
function extractClasses(
    ordinary: any,
    source: string,
    filePath: string
): ParsedClass[] {
    const typeDecls: any[] = ordinary.children?.typeDeclaration ?? [];
    const classes: ParsedClass[] = [];

    for (const td of typeDecls) {
        const tdChildren = td.children ?? {};

        const classDecl = tdChildren.classDeclaration?.[0];
        if (!classDecl) continue;

        // In genere: classDeclaration → normalClassDeclaration
        const normal =
            classDecl.children?.normalClassDeclaration?.[0] ?? classDecl;

        // Proviamo prima a leggere un Identifier dal CST...
        let className: string | undefined;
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

        let methods: ParsedMethod[] = [];
        let locatorNames: string[] = [];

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

// Extract methods but no constructors
function extractMethodsFromClassBody(body: any): ParsedMethod[] {
    const result: ParsedMethod[] = [];
    const bodyDecls: any[] = body.children?.classBodyDeclaration ?? [];

    for (const cbd of bodyDecls) {
        const member = cbd.children?.classMemberDeclaration?.[0];
        if (!member) continue;

        const mChildren = member.children ?? {};
        const methodDecl = mChildren.methodDeclaration?.[0];
        if (!methodDecl) {
            continue;
        }

        const header = methodDecl.children?.methodHeader?.[0];
        const declarator = header?.children?.methodDeclarator?.[0];

        const idToken = declarator?.children?.Identifier?.[0];
        const name: string = idToken?.image ?? "anonymous";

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

// Extract locators (via "By...")
function extractLocatorsFromClassBody(
    body: any,
    source: string
): string[] {
    const names: string[] = [];
    const bodyDecls: any[] = body.children?.classBodyDeclaration ?? [];

    for (const cbd of bodyDecls) {
        const member = cbd.children?.classMemberDeclaration?.[0];
        if (!member) continue;

        const mChildren = member.children ?? {};
        const fieldDecl = mChildren.fieldDeclaration?.[0];
        if (!fieldDecl) continue;

        const fieldText = sliceText(source, fieldDecl) ?? "";
        // Simple heuristic: only locator with field "By."
        if (!/\bBy\s*\./.test(fieldText)) {
            continue;
        }

        const vdl = fieldDecl.children?.variableDeclaratorList?.[0];
        const varDecls: any[] = vdl?.children?.variableDeclarator ?? [];

        for (const vd of varDecls) {
            const vdi = vd.children?.variableDeclaratorId?.[0];
            const idTokens = vdi?.children?.Identifier ?? [];
            const idToken = idTokens[0];
            const varName: string | undefined = idToken?.image;
            if (varName) {
                names.push(varName);
            }
        }
    }

    return names;
}

// Extracts the text covered by a CST node from the source using its location (startOffset / endOffset)
function sliceText(source: string, node: any): string | undefined {
    if (!node || typeof node !== "object") return undefined;
    const loc = node.location;
    if (!loc) return undefined;

    const { startOffset, endOffset } = loc;
    if (
        typeof startOffset !== "number" ||
        typeof endOffset !== "number" ||
        startOffset < 0 ||
        endOffset < startOffset ||
        endOffset > source.length
    ) {
        return undefined;
    }

    return source.slice(startOffset, endOffset + 1);
}
