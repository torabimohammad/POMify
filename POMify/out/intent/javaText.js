// src/intent/javaText.ts
// A small, error-tolerant reader for Java source text.
// It finds classes, fields, methods and statements. It works on text (not a full parser),
// so it also works on generated code that does not compile yet.
// Replace comments with spaces. Offsets and line numbers stay the same.
export function blankComments(src) {
    const out = src.split("");
    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        const next = src[i + 1];
        if (ch === '"' || ch === "'") {
            i = skipString(src, i);
            continue;
        }
        if (ch === "/" && next === "/") {
            while (i < src.length && src[i] !== "\n") {
                out[i++] = " ";
            }
            continue;
        }
        if (ch === "/" && next === "*") {
            while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
                if (src[i] !== "\n") {
                    out[i] = " ";
                }
                i++;
            }
            if (i < src.length) {
                out[i] = " ";
                out[i + 1] = " ";
                i += 2;
            }
            continue;
        }
        i++;
    }
    return out.join("");
}
// Returns the index after the closing quote of the string/char that starts at i.
function skipString(src, i) {
    const quote = src[i];
    // Java text block """ ... """
    if (quote === '"' && src.startsWith('"""', i)) {
        const end = src.indexOf('"""', i + 3);
        return end === -1 ? src.length : end + 3;
    }
    i++;
    while (i < src.length) {
        if (src[i] === "\\") {
            i += 2;
            continue;
        }
        if (src[i] === quote || src[i] === "\n") {
            return i + 1;
        }
        i++;
    }
    return i;
}
// Index of the bracket that closes the one at `open` (works for (), {}, []). -1 if not found.
export function matchBracket(src, open) {
    const pairs = { "(": ")", "{": "}", "[": "]" };
    const openCh = src[open];
    const closeCh = pairs[openCh];
    if (!closeCh) {
        return -1;
    }
    let depth = 0;
    let i = open;
    while (i < src.length) {
        const ch = src[i];
        if (ch === '"' || ch === "'") {
            i = skipString(src, i);
            continue;
        }
        if (ch === openCh) {
            depth++;
        }
        else if (ch === closeCh) {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
        i++;
    }
    return -1;
}
// Split text on a separator char, but only at depth 0 (not inside (), {}, [], <>, strings).
export function splitTopLevel(text, sep, angle = false) {
    const parts = [];
    let depth = 0;
    let start = 0;
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            i = skipString(text, i);
            continue;
        }
        if (ch === "(" || ch === "{" || ch === "[" || (angle && ch === "<")) {
            depth++;
        }
        else if (ch === ")" || ch === "}" || ch === "]" || (angle && ch === ">")) {
            depth--;
        }
        else if (ch === sep && depth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
        i++;
    }
    parts.push(text.slice(start));
    return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}
// Line number (1-based) of an offset.
export function lineOf(src, offset) {
    let line = 1;
    for (let i = 0; i < offset && i < src.length; i++) {
        if (src[i] === "\n") {
            line++;
        }
    }
    return line;
}
const RE_TYPE_DECL = /\b(class|record|enum|interface)\s+([A-Za-z_]\w*)/g;
// Find all classes (also nested ones) in a file.
export function readClasses(rawSource, file) {
    const src = blankComments(rawSource);
    const result = [];
    RE_TYPE_DECL.lastIndex = 0;
    let m;
    while ((m = RE_TYPE_DECL.exec(src))) {
        // Skip "class" inside strings or ".class" literals.
        if (src[m.index - 1] === ".") {
            continue;
        }
        const kind = m[1];
        if (kind === "interface" || kind === "enum") {
            continue;
        }
        const name = m[2];
        const braceIdx = findBodyBrace(src, m.index + m[0].length);
        if (braceIdx === -1) {
            continue;
        }
        const header = src.slice(m.index, braceIdx);
        const end = matchBracket(src, braceIdx);
        if (end === -1) {
            continue;
        }
        const superMatch = header.match(/\bextends\s+([A-Za-z_][\w.]*)/);
        const cls = {
            name,
            superName: superMatch ? superMatch[1].split(".").pop() : undefined,
            file,
            source: src,
            fields: [],
            methods: [],
            isRecord: kind === "record",
        };
        if (cls.isRecord) {
            const p = header.indexOf("(");
            const q = p === -1 ? -1 : matchBracket(src, m.index + p);
            if (p !== -1 && q !== -1) {
                for (const param of splitTopLevel(src.slice(m.index + p + 1, q), ",", true)) {
                    const parts = param.split(/\s+/);
                    cls.fields.push({ name: parts[parts.length - 1], type: parts.slice(0, -1).join(" "), annotations: "", isStatic: false });
                }
            }
        }
        readMembers(src, braceIdx + 1, end, cls);
        result.push(cls);
    }
    return result;
}
// After "class Name", find the "{" that opens the body (skip generics, record params, extends ...).
function findBodyBrace(src, from) {
    let i = from;
    while (i < src.length) {
        const ch = src[i];
        if (ch === "(") {
            const close = matchBracket(src, i);
            if (close === -1) {
                return -1;
            }
            i = close + 1;
            continue;
        }
        if (ch === "{") {
            return i;
        }
        if (ch === ";") {
            return -1;
        }
        i++;
    }
    return -1;
}
// Read fields and methods that are directly inside a class body (depth 0).
function readMembers(src, start, end, cls) {
    let i = start;
    let segStart = start;
    while (i < end) {
        const ch = src[i];
        if (ch === '"' || ch === "'") {
            i = skipString(src, i);
            continue;
        }
        if (ch === "(" || ch === "[") {
            // annotations like @FindBy(...) or parameter lists
            const close = matchBracket(src, i);
            i = close === -1 ? end : close + 1;
            continue;
        }
        if (ch === ";") {
            handleField(src.slice(segStart, i), cls);
            i++;
            segStart = i;
            continue;
        }
        if (ch === "{") {
            const close = matchBracket(src, i);
            const head = src.slice(segStart, i);
            const headNoAnn = stripAnnotations(head);
            if (/\b(class|record|enum|interface)\b/.test(headNoAnn)) {
                // nested type: it is read by the global scan
            }
            else if (/=\s*$/.test(headNoAnn) || /=\s*new\s+[\w.<>\[\]]+\s*\[\s*\]\s*$/.test(headNoAnn)) {
                // field with array initializer: read until ";"
                const semi = src.indexOf(";", close === -1 ? i : close);
                handleField(src.slice(segStart, semi === -1 ? end : semi), cls);
                i = semi === -1 ? end : semi + 1;
                segStart = i;
                continue;
            }
            else {
                const mm = headNoAnn.match(/([A-Za-z_]\w*)\s*\(([\s\S]*)\)\s*(throws\s+[\w.,\s]+)?\s*$/);
                if (mm && close !== -1) {
                    const name = mm[1];
                    const params = splitTopLevel(mm[2], ",", true)
                        .map((p) => p.replace(/@\w+(\([^)]*\))?/g, "").trim())
                        .map((p) => {
                        const parts = p.split(/[\s.]+/).filter(Boolean);
                        return parts[parts.length - 1] ?? "";
                    })
                        .filter(Boolean);
                    cls.methods.push({
                        name,
                        params,
                        body: src.slice(i + 1, close),
                        bodyOffset: i + 1,
                        annotations: splitAnnotations(head).annotations,
                        isConstructor: name === cls.name,
                    });
                }
                // else: initializer block or compact record constructor -> ignore
            }
            i = close === -1 ? end : close + 1;
            segStart = i;
            continue;
        }
        i++;
    }
}
// Remove @Annotation(...) and @Annotation (not inside strings). Returns the clean text and the annotations.
function splitAnnotations(text) {
    let clean = "";
    const found = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"' || ch === "'") {
            const end = skipString(text, i);
            clean += text.slice(i, end);
            i = end;
            continue;
        }
        if (ch === "@" && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
            let j = i + 1;
            while (j < text.length && /[\w.]/.test(text[j])) {
                j++;
            }
            let k = j;
            while (k < text.length && /\s/.test(text[k])) {
                k++;
            }
            if (text[k] === "(") {
                const close = matchBracket(text, k);
                j = close === -1 ? text.length : close + 1;
            }
            found.push(text.slice(i, j));
            clean += " ".repeat(j - i);
            i = j;
            continue;
        }
        clean += ch;
        i++;
    }
    return { clean, annotations: found.join(" ") };
}
function stripAnnotations(text) {
    return splitAnnotations(text).clean;
}
function handleField(segment, cls) {
    const { clean: stripped, annotations } = splitAnnotations(segment);
    const text = stripped.trim();
    if (!text || /^(import|package|return)\b/.test(text)) {
        return;
    }
    if (/\(/.test(text.split("=")[0])) {
        return;
    } // abstract method or call
    const firstEq = text.indexOf("=");
    const head = firstEq === -1 ? text : text.slice(0, firstEq);
    const isStatic = /\bstatic\b/.test(head);
    // remove modifiers only before the first "=" (never inside string values)
    const clean = (head.replace(/\b(public|private|protected|static|final|transient|volatile)\b/g, " ") + (firstEq === -1 ? "" : text.slice(firstEq))).trim();
    for (const decl of splitTopLevel(clean, ",", true)) {
        const eq = decl.indexOf("=");
        const left = (eq === -1 ? decl : decl.slice(0, eq)).trim();
        const parts = left.split(/\s+/);
        const name = parts[parts.length - 1];
        if (!/^[A-Za-z_]\w*$/.test(name)) {
            continue;
        }
        const type = parts.slice(0, -1).join(" ") || (cls.fields[cls.fields.length - 1]?.type ?? "");
        cls.fields.push({
            name,
            type,
            initializer: eq === -1 ? undefined : decl.slice(eq + 1).trim(),
            annotations,
            isStatic,
        });
    }
}
// Split a method body into statements. Blocks of if/for/while/try are flattened.
export function readStatements(body, bodyOffset, conditional = false) {
    const out = [];
    let i = 0;
    const n = body.length;
    const skipWs = () => {
        while (i < n && /\s/.test(body[i])) {
            i++;
        }
    };
    // Reads one statement starting at i, pushes it to out.
    const readOne = (cond) => {
        skipWs();
        if (i >= n) {
            return;
        }
        const rest = body.slice(i);
        const kw = rest.match(/^(if|for|while|switch|synchronized|try|catch|finally|else|do)\b/);
        if (body[i] === "{") {
            const close = matchBracket(body, i);
            const end = close === -1 ? n : close;
            out.push(...readStatements(body.slice(i + 1, end), bodyOffset + i + 1, cond));
            i = end + 1;
            return;
        }
        if (kw) {
            const word = kw[1];
            i += word.length;
            skipWs();
            if (body[i] === "(") {
                const close = matchBracket(body, i);
                i = close === -1 ? n : close + 1;
            }
            const inner = word === "try" || word === "finally" || word === "synchronized" ? cond : true;
            if (word === "catch") {
                // skip the catch block: it runs only on errors
                skipWs();
                if (body[i] === "{") {
                    const close = matchBracket(body, i);
                    i = close === -1 ? n : close + 1;
                }
                return;
            }
            readOne(inner);
            return;
        }
        // simple statement: until ";" at depth 0
        let j = i;
        let depth = 0;
        while (j < n) {
            const ch = body[j];
            if (ch === '"' || ch === "'") {
                j = skipString(body, j);
                continue;
            }
            if (ch === "(" || ch === "{" || ch === "[") {
                depth++;
            }
            else if (ch === ")" || ch === "}" || ch === "]") {
                depth--;
            }
            else if (ch === ";" && depth <= 0) {
                break;
            }
            j++;
        }
        const text = body.slice(i, j).trim();
        if (text) {
            out.push({ text, offset: bodyOffset + i, conditional: cond });
        }
        i = j + 1;
    };
    while (i < n) {
        const before = i;
        readOne(conditional);
        if (i === before) {
            i++;
        }
    }
    return out;
}
//# sourceMappingURL=javaText.js.map