// src/intent/expr.ts
// A small parser for Java expressions (enough for Selenium test code).
// Anything it does not understand becomes a "raw" node; it never throws.
const OPS = [
    ">>>=", "<<=", ">>=", "...", "->", "::", "==", "!=", "<=", ">=", "&&", "||", "++", "--",
    "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
    "(", ")", "[", "]", "{", "}", ".", ",", ";", "?", ":", "=", "<", ">", "+", "-", "*", "/", "%", "!", "~", "&", "|", "^", "@",
];
function tokenize(text) {
    const toks = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
            let j = i + 1;
            while (j < text.length && /[\w$]/.test(text[j])) {
                j++;
            }
            toks.push({ k: "id", v: text.slice(i, j) });
            i = j;
            continue;
        }
        if (/[0-9]/.test(ch)) {
            let j = i + 1;
            while (j < text.length && /[\w.]/.test(text[j])) {
                j++;
            }
            toks.push({ k: "num", v: text.slice(i, j).replace(/[lLfFdD]$/, "") });
            i = j;
            continue;
        }
        if (ch === '"' || ch === "'") {
            let j = i + 1;
            let val = "";
            while (j < text.length && text[j] !== ch) {
                if (text[j] === "\\" && j + 1 < text.length) {
                    const e = text[j + 1];
                    val += e === "n" ? "\n" : e === "t" ? "\t" : e;
                    j += 2;
                    continue;
                }
                val += text[j];
                j++;
            }
            toks.push({ k: ch === '"' ? "str" : "chr", v: val });
            i = j + 1;
            continue;
        }
        const op = OPS.find((o) => text.startsWith(o, i));
        if (op) {
            toks.push({ k: "op", v: op });
            i += op.length;
            continue;
        }
        i++; // unknown char
    }
    return toks;
}
class Parser {
    toks;
    p = 0;
    constructor(toks) {
        this.toks = toks;
    }
    peek(o = 0) {
        return this.toks[this.p + o];
    }
    isOp(v, o = 0) {
        const t = this.peek(o);
        return !!t && t.k === "op" && t.v === v;
    }
    eat(v) {
        if (this.isOp(v)) {
            this.p++;
            return true;
        }
        return false;
    }
    expect(v) {
        if (!this.eat(v)) {
            throw new Error(`expected ${v}`);
        }
    }
    atEnd() {
        return this.p >= this.toks.length;
    }
    parseExpr() {
        return this.parseAssign();
    }
    parseAssign() {
        // lambda: x -> ..., (a, b) -> ...
        const lam = this.tryLambda();
        if (lam) {
            return lam;
        }
        const left = this.parseCond();
        if (this.isOp("=") || /^[-+*/%&|^]=$/.test(this.peek()?.v ?? "") && this.peek()?.k === "op") {
            const op = this.peek().v;
            this.p++;
            const value = this.parseAssign();
            if (op === "=") {
                return { t: "assign", target: left, value };
            }
            return { t: "assign", target: left, value: { t: "binary", op: op[0], left, right: value } };
        }
        return left;
    }
    tryLambda() {
        const t = this.peek();
        if (t?.k === "id" && this.isOp("->", 1)) {
            this.p += 2;
            return { t: "lambda", params: [t.v], body: this.lambdaBody() };
        }
        if (this.isOp("(")) {
            // find matching ")" and check for "->"
            let depth = 0;
            let j = this.p;
            for (; j < this.toks.length; j++) {
                const tk = this.toks[j];
                if (tk.k === "op" && tk.v === "(") {
                    depth++;
                }
                else if (tk.k === "op" && tk.v === ")") {
                    depth--;
                    if (depth === 0) {
                        break;
                    }
                }
            }
            const after = this.toks[j + 1];
            if (after && after.k === "op" && after.v === "->") {
                const params = [];
                for (let k = this.p + 1; k < j; k++) {
                    const tk = this.toks[k];
                    const nxt = this.toks[k + 1];
                    if (tk.k === "id" && (!nxt || (nxt.k === "op" && (nxt.v === "," || nxt.v === ")")) || k + 1 === j)) {
                        params.push(tk.v);
                    }
                }
                this.p = j + 2;
                return { t: "lambda", params, body: this.lambdaBody() };
            }
        }
        return null;
    }
    lambdaBody() {
        if (this.isOp("{")) {
            // keep block as tokens joined back (approximate); evaluated later by text
            let depth = 0;
            const parts = [];
            for (; this.p < this.toks.length; this.p++) {
                const tk = this.toks[this.p];
                if (tk.k === "op" && tk.v === "{") {
                    depth++;
                }
                if (tk.k === "op" && tk.v === "}") {
                    depth--;
                    if (depth === 0) {
                        this.p++;
                        break;
                    }
                }
                if (!(depth === 1 && tk.k === "op" && tk.v === "{" && parts.length === 0)) {
                    parts.push(tokText(tk));
                }
            }
            return { block: parts.join(" ") };
        }
        return this.parseAssign();
    }
    parseCond() {
        const test = this.parseBinary(0);
        if (this.eat("?")) {
            const yes = this.parseAssign();
            this.expect(":");
            const no = this.parseAssign();
            return { t: "cond", test, yes, no };
        }
        return test;
    }
    static PREC = {
        "||": 1, "&&": 2, "|": 3, "^": 4, "&": 5, "==": 6, "!=": 6,
        "<": 7, ">": 7, "<=": 7, ">=": 7, instanceof: 7, "+": 9, "-": 9, "*": 10, "/": 10, "%": 10,
    };
    parseBinary(minPrec) {
        let left = this.parseUnary();
        for (;;) {
            const t = this.peek();
            if (!t) {
                break;
            }
            const op = t.v;
            const prec = (t.k === "op" || op === "instanceof") ? Parser.PREC[op] : undefined;
            if (prec === undefined || prec <= minPrec - 1 || prec < minPrec) {
                break;
            }
            this.p++;
            if (op === "instanceof") {
                const type = this.parseTypeName();
                left = { t: "binary", op, left, right: { t: "name", id: type } };
                continue;
            }
            const right = this.parseBinary(prec + 1);
            left = { t: "binary", op, left, right };
        }
        return left;
    }
    parseUnary() {
        if (this.isOp("!") || this.isOp("-") || this.isOp("+") || this.isOp("~") || this.isOp("++") || this.isOp("--")) {
            const op = this.peek().v;
            this.p++;
            return { t: "unary", op, arg: this.parseUnary() };
        }
        // cast: (Type) expr
        if (this.isOp("(")) {
            const save = this.p;
            this.p++;
            const t = this.peek();
            if (t?.k === "id" && /^[A-Z]/.test(t.v)) {
                try {
                    this.parseTypeName();
                    if (this.eat(")")) {
                        const nx = this.peek();
                        if (nx && (nx.k !== "op" || nx.v === "(" || nx.v === "!")) {
                            return this.parseUnary(); // ignore the cast
                        }
                    }
                }
                catch {
                    // not a cast
                }
            }
            this.p = save;
        }
        return this.parsePostfix(this.parsePrimary());
    }
    parseTypeName() {
        let name = "";
        const t = this.peek();
        if (!t || t.k !== "id") {
            throw new Error("type");
        }
        name = t.v;
        this.p++;
        for (;;) {
            if (this.isOp(".") && this.peek(1)?.k === "id") {
                name += "." + this.peek(1).v;
                this.p += 2;
                continue;
            }
            if (this.isOp("<")) {
                this.skipGenerics();
                continue;
            }
            if (this.isOp("[") && this.isOp("]", 1)) {
                this.p += 2;
                name += "[]";
                continue;
            }
            break;
        }
        return name;
    }
    skipGenerics() {
        let depth = 0;
        for (; this.p < this.toks.length; this.p++) {
            const tk = this.toks[this.p];
            if (tk.k !== "op") {
                continue;
            }
            if (tk.v === "<") {
                depth++;
            }
            else if (tk.v === ">") {
                depth--;
            }
            else if (tk.v === ">>") {
                depth -= 2;
            }
            if (depth <= 0) {
                this.p++;
                return;
            }
        }
    }
    parseArgs() {
        this.expect("(");
        const args = [];
        if (this.eat(")")) {
            return args;
        }
        for (;;) {
            args.push(this.parseExpr());
            if (this.eat(",")) {
                continue;
            }
            this.expect(")");
            return args;
        }
    }
    parsePrimary() {
        const t = this.peek();
        if (!t) {
            throw new Error("eof");
        }
        if (t.k === "str") {
            this.p++;
            return { t: "lit", kind: "string", value: t.v };
        }
        if (t.k === "chr") {
            this.p++;
            return { t: "lit", kind: "char", value: t.v };
        }
        if (t.k === "num") {
            this.p++;
            return { t: "lit", kind: "number", value: t.v };
        }
        if (t.k === "op" && t.v === "(") {
            this.p++;
            const e = this.parseExpr();
            this.expect(")");
            return e;
        }
        if (t.k === "id") {
            if (t.v === "true" || t.v === "false") {
                this.p++;
                return { t: "lit", kind: "bool", value: t.v };
            }
            if (t.v === "null") {
                this.p++;
                return { t: "lit", kind: "null", value: "null" };
            }
            if (t.v === "new") {
                this.p++;
                const type = this.parseTypeName();
                if (this.isOp("[")) {
                    // array creation: new T[] {...} / new T[n]
                    while (this.isOp("[")) {
                        this.p++;
                        if (!this.isOp("]")) {
                            this.parseExpr();
                        }
                        this.expect("]");
                    }
                    if (this.isOp("{")) {
                        this.skipBlock();
                    }
                    return { t: "raw", text: `new ${type}[]` };
                }
                const args = this.parseArgs();
                if (this.isOp("{")) {
                    this.skipBlock();
                } // anonymous class
                return { t: "new", type: type.split(".").pop(), args };
            }
            this.p++;
            if (this.isOp("(")) {
                return { t: "call", name: t.v, args: this.parseArgs() };
            }
            return { t: "name", id: t.v };
        }
        if (t.k === "op" && t.v === "{") {
            this.skipBlock();
            return { t: "raw", text: "{...}" };
        }
        throw new Error(`unexpected ${t.v}`);
    }
    skipBlock() {
        let depth = 0;
        for (; this.p < this.toks.length; this.p++) {
            const tk = this.toks[this.p];
            if (tk.k === "op" && tk.v === "{") {
                depth++;
            }
            if (tk.k === "op" && tk.v === "}") {
                depth--;
                if (depth === 0) {
                    this.p++;
                    return;
                }
            }
        }
    }
    parsePostfix(e) {
        for (;;) {
            if (this.isOp(".")) {
                this.p++;
                if (this.isOp("<")) {
                    this.skipGenerics();
                } // obj.<T>method()
                const t = this.peek();
                if (!t || t.k !== "id") {
                    throw new Error("member");
                }
                this.p++;
                if (this.isOp("(")) {
                    e = { t: "call", target: e, name: t.v, args: this.parseArgs() };
                }
                else {
                    e = { t: "field", target: e, id: t.v };
                }
                continue;
            }
            if (this.isOp("::")) {
                this.p++;
                const t = this.peek();
                this.p++;
                e = { t: "raw", text: `methodRef:${t?.v ?? ""}` };
                continue;
            }
            if (this.isOp("[")) {
                this.p++;
                const index = this.parseExpr();
                this.expect("]");
                e = { t: "index", target: e, index };
                continue;
            }
            if (this.isOp("++") || this.isOp("--")) {
                this.p++;
                continue;
            }
            return e;
        }
    }
}
function tokText(t) {
    if (t.k === "str") {
        return JSON.stringify(t.v);
    }
    if (t.k === "chr") {
        return `'${t.v}'`;
    }
    return t.v;
}
// Parse an expression. Never throws: unknown text becomes { t: "raw" }.
export function parseExpr(text) {
    try {
        const p = new Parser(tokenize(text));
        const e = p.parseExpr();
        if (!p.atEnd()) {
            return { t: "raw", text };
        }
        return e;
    }
    catch {
        return { t: "raw", text };
    }
}
// Parse one statement text (without the final ";").
export function parseStmt(text) {
    const s = text.trim();
    if (/^return\b/.test(s)) {
        const rest = s.slice(6).trim();
        return { t: "return", value: rest ? parseExpr(rest) : undefined };
    }
    if (/^(throw|break|continue|assert)\b/.test(s)) {
        return { t: "other", text: s };
    }
    // local variable: [final] Type<..>[] name [= init]
    const decl = s.match(/^(?:final\s+)?((?:[A-Za-z_][\w.]*)(?:\s*<[^=;()]*>)?(?:\s*\[\s*\])*)\s+([A-Za-z_]\w*)\s*(?:=\s*([\s\S]+))?$/);
    if (decl && !/^(new|return)$/.test(decl[1])) {
        return { t: "decl", type: decl[1].replace(/\s+/g, ""), name: decl[2], init: decl[3] ? parseExpr(decl[3]) : undefined };
    }
    return { t: "expr", expr: parseExpr(s) };
}
//# sourceMappingURL=expr.js.map