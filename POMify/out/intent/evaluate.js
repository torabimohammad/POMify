// src/intent/evaluate.ts
// "Walks" a test like a fake browser. It does not run anything: it reads the code and records
// every UI action (click, type, select, open URL) and every check (assertion).
// Calls into Page Objects are followed, so a refactored test gives the same kind of list
// as the original test.
import { parseExpr, parseStmt } from "./expr.js";
import { lineOf, readStatements, splitTopLevel } from "./javaText.js";
// ---------- project ----------
export class Project {
    classes = new Map();
    add(classes) {
        for (const c of classes) {
            // Keep the first non-empty definition; later files with the same name replace only empty ones.
            const old = this.classes.get(c.name);
            if (!old || old.methods.length + old.fields.length === 0) {
                this.classes.set(c.name, c);
            }
        }
    }
    get(name) {
        return this.classes.get(name);
    }
    // Class and all its superclasses that we know.
    chain(name) {
        const out = [];
        let c = this.get(name);
        const seen = new Set();
        while (c && !seen.has(c.name)) {
            seen.add(c.name);
            out.push(c);
            c = c.superName ? this.get(c.superName) : undefined;
        }
        return out;
    }
    findMethod(cls, name, argc) {
        for (const c of this.chain(cls)) {
            const m = c.methods.find((x) => !x.isConstructor && x.name === name && x.params.length === argc);
            if (m) {
                return { cls: c, m };
            }
        }
        return undefined;
    }
}
// ---------- locators ----------
const BY_KIND = {
    id: "id", name: "name", xpath: "xpath", cssSelector: "css", linkText: "linkText",
    partialLinkText: "partialLinkText", className: "className", tagName: "tagName",
};
// Normalize a locator so that equal locators get the same key.
export function normLocator(kind, value) {
    let v = value.trim();
    if (kind === "xpath" || kind === "css") {
        v = v.replace(/"/g, "'").replace(/\s+/g, " ");
    }
    if (kind === "css") {
        const id = v.match(/^#([\w-]+)$/);
        if (id) {
            return `id:${id[1]}`;
        }
        const nm = v.match(/^\[name='([^']+)'\]$/);
        if (nm) {
            return `name:${nm[1]}`;
        }
    }
    if (kind === "xpath") {
        const id = v.match(/^\/\/\*\[@id='([^']+)'\]$/);
        if (id) {
            return `id:${id[1]}`;
        }
    }
    return `${kind}:${v}`;
}
// Child locator inside a parent element.
function composeLoc(parent, child) {
    if (parent.startsWith("xpath:") && child.startsWith("xpath:")) {
        const c = child.slice(6);
        if (c.startsWith("./")) {
            return parent + c.slice(1);
        }
        if (c.startsWith(".//")) {
            return parent + c.slice(1);
        }
        if (!c.startsWith("/") && !c.startsWith("(")) {
            return `${parent}/${c}`;
        }
        return child; // absolute xpath ignores parent
    }
    if (parent.startsWith("css:") && child.startsWith("css:")) {
        return `${parent} ${child.slice(4)}`;
    }
    return `${parent} >> ${child}`;
}
// Element at position i (0-based) of a list.
function indexLoc(list, i) {
    const n = Number(i);
    if (list.startsWith("xpath:") && Number.isFinite(n)) {
        const xp = list.slice(6);
        const last = xp.split("/").pop() ?? "";
        return last.includes("[") ? `xpath:(${xp})[${n + 1}]` : `xpath:${xp}[${n + 1}]`;
    }
    return `${list}[${i}]`;
}
// ---------- helpers ----------
export function valText(v) {
    if (!v) {
        return "";
    }
    switch (v.k) {
        case "lit": return v.v;
        case "sym": return `{${v.name}}`;
        case "obs": return `{${v.acc} of ${v.loc}}`;
        case "unknown": return `{${v.text}}`;
        default: return `{${v.k}}`;
    }
}
const ASSERT_NAMES = new Set([
    "assertEquals", "assertNotEquals", "assertTrue", "assertFalse", "assertNull", "assertNotNull",
    "assertThat", "assertSame", "assertNotSame", "assertArrayEquals", "assertIterableEquals", "assertLinesMatch",
]);
const DRIVER_NAMES = new Set(["driver", "webDriver", "wd", "browser"]);
function isPageValue(v) {
    return v.k === "obs" || v.k === "cmp" || v.k === "el" || v.k === "els";
}
function negate(c) {
    return { ...c, negated: !c.negated };
}
const MAX_DEPTH = 12;
// ---------- evaluator ----------
export class Evaluator {
    project;
    junit4;
    events = [];
    waits = [];
    where = { cls: "", method: "", line: 0, text: "" };
    conditional = false;
    depth = 0;
    constructor(project, junit4) {
        this.project = project;
        this.junit4 = junit4;
    }
    // Walk all statements of a top-level method (test or lifecycle method).
    runTopMethod(cls, m, self) {
        const env = new Map();
        for (const p of m.params) {
            env.set(p, { k: "sym", name: p });
        }
        const frame = { env, self, clsName: cls.name, via: [] };
        for (const st of readStatements(m.body, m.bodyOffset)) {
            this.where = { cls: cls.name, method: m.name, line: lineOf(cls.source, st.offset), text: st.text.replace(/\s+/g, " ") };
            this.conditional = st.conditional;
            this.execStmt(st.text, frame);
        }
    }
    // Create an object of a known class: run field initializers and the constructor.
    construct(clsName, args, caller) {
        const chain = this.project.chain(clsName);
        if (!chain.length) {
            return { k: "unknown", text: `new ${clsName}` };
        }
        const fields = new Map();
        const obj = { k: "obj", cls: clsName, fields };
        // superclass fields first
        for (const c of [...chain].reverse()) {
            for (const f of c.fields) {
                let v;
                const fb = f.annotations.match(/@FindBy\s*\(([^)]*)\)/);
                if (fb) {
                    v = this.findByToVal(fb[1], f.type);
                }
                else if (f.initializer) {
                    v = this.withDepth(() => this.eval(parseExpr(f.initializer), { env: new Map(), self: obj, clsName: c.name, via: caller?.via ?? [] }));
                    if (v.k === "lit" && f.isStatic) {
                        v = { ...v, name: f.name };
                    }
                    else if (v.k === "lit") {
                        v = { ...v, name: v.name ?? f.name };
                    }
                }
                else if (/\bWebDriver\b/.test(f.type)) {
                    v = { k: "driver" };
                }
                else {
                    v = { k: "sym", name: f.name };
                }
                fields.set(f.name, v);
            }
        }
        // constructor
        const own = chain[0];
        const ctor = own.methods.find((m) => m.isConstructor && m.params.length === args.length);
        if (ctor) {
            const env = new Map();
            ctor.params.forEach((p, i) => env.set(p, args[i]));
            const fr = { env, self: obj, clsName: own.name, via: [...(caller?.via ?? []), `${own.name}()`] };
            this.withDepth(() => this.execBody(ctor, fr));
        }
        return obj;
    }
    findByToVal(args, type) {
        const many = /\bList\b/.test(type);
        let kind = "";
        let value = "";
        for (const part of splitTopLevel(args, ",")) {
            const m = part.match(/^(\w+)\s*=\s*([\s\S]+)$/);
            if (!m) {
                continue;
            }
            // the value may be a constant from another class (e.g. linkText = Strings.manage)
            const v = this.eval(parseExpr(m[2]), { env: new Map(), clsName: "", via: [] });
            const s = v.k === "lit" ? v.v : v.k === "sym" ? v.name.split(".").pop() ?? "" : "";
            if (m[1] === "how") {
                kind = s.toLowerCase();
            }
            else if (m[1] === "using") {
                value = s;
            }
            else {
                kind = m[1];
                value = s;
            }
        }
        const map = { css: "css", cssselector: "css", css_selector: "css", link_text: "linkText", linktext: "linkText", partial_link_text: "partialLinkText", class_name: "className", classname: "className", tag_name: "tagName", tagname: "tagName" };
        const k = BY_KIND[kind] ?? map[kind.toLowerCase()] ?? kind;
        const loc = normLocator(k, value).replace(/^xpath:\.\//, "xpath:/");
        return many ? { k: "els", loc } : { k: "el", loc };
    }
    withDepth(fn) {
        if (this.depth > MAX_DEPTH) {
            return { k: "unknown", text: "too deep" };
        }
        this.depth++;
        try {
            return fn();
        }
        finally {
            this.depth--;
        }
    }
    execBody(m, frame) {
        for (const st of readStatements(m.body, m.bodyOffset)) {
            const before = this.conditional;
            if (st.conditional) {
                this.conditional = true;
            }
            this.execStmt(st.text, frame);
            this.conditional = before;
            if (frame.returned) {
                break;
            }
        }
        return frame.returned;
    }
    execStmt(text, frame) {
        const st = parseStmt(text);
        if (st.t === "decl") {
            frame.env.set(st.name, st.init ? this.eval(st.init, frame) : { k: "sym", name: st.name });
        }
        else if (st.t === "return") {
            frame.returned = st.value ? this.eval(st.value, frame) : { k: "unknown", text: "void" };
        }
        else if (st.t === "expr") {
            this.eval(st.expr, frame);
        }
    }
    addWait(kind, frame, arg) {
        let ms;
        if (arg) {
            const v = this.eval(arg, frame);
            const n = v.k === "lit" ? Number(String(v.v).replace(/[lL]$/, "")) : NaN;
            if (Number.isFinite(n)) {
                ms = n;
            }
        }
        this.waits.push({ kind, ms, where: { ...this.where }, via: [...frame.via] });
    }
    emit(e, frame) {
        this.events.push({ ...e, where: { ...this.where }, via: [...frame.via], conditional: this.conditional });
    }
    lookup(id, frame) {
        if (frame.env.has(id)) {
            return frame.env.get(id);
        }
        if (frame.self?.k === "obj" && frame.self.fields.has(id)) {
            return frame.self.fields.get(id);
        }
        if (DRIVER_NAMES.has(id)) {
            return { k: "driver" };
        }
        if (id === "this" && frame.self) {
            return frame.self;
        }
        // static constant of a known class? (e.g. Constants.URL is handled in field access)
        return { k: "sym", name: id };
    }
    eval(e, frame) {
        switch (e.t) {
            case "lit":
                return { k: "lit", v: e.value, origin: frame.clsName };
            case "name":
                return this.lookup(e.id, frame);
            case "field": {
                if (e.target.t === "name" && e.target.id === "this") {
                    return frame.self?.k === "obj" ? frame.self.fields.get(e.id) ?? { k: "sym", name: e.id } : { k: "sym", name: e.id };
                }
                // static field of a known class: Cls.NAME
                if (e.target.t === "name" && this.project.get(e.target.id)) {
                    const f = this.project.chain(e.target.id).flatMap((c) => c.fields).find((x) => x.name === e.id);
                    if (f?.initializer) {
                        const v = this.eval(parseExpr(f.initializer), { env: new Map(), clsName: e.target.id, via: frame.via });
                        return v.k === "lit" ? { ...v, name: e.id } : v;
                    }
                    return { k: "sym", name: `${e.target.id}.${e.id}` };
                }
                const target = this.eval(e.target, frame);
                if (target.k === "obj") {
                    return target.fields.get(e.id) ?? { k: "sym", name: e.id };
                }
                return { k: "sym", name: e.id };
            }
            case "assign": {
                const value = this.eval(e.value, frame);
                if (e.target.t === "name") {
                    if (frame.env.has(e.target.id)) {
                        frame.env.set(e.target.id, value);
                    }
                    else if (frame.self?.k === "obj" && frame.self.fields.has(e.target.id)) {
                        frame.self.fields.set(e.target.id, value);
                    }
                    else {
                        frame.env.set(e.target.id, value);
                    }
                }
                else if (e.target.t === "field" && e.target.target.t === "name" && e.target.target.id === "this" && frame.self?.k === "obj") {
                    frame.self.fields.set(e.target.id, value);
                }
                return value;
            }
            case "new":
                return this.evalNew(e.type, e.args.map((a) => this.eval(a, frame)), frame);
            case "call":
                return this.evalCall(e, frame);
            case "lambda":
                return { k: "lambda", params: e.params, body: e.body, env: new Map(frame.env), self: frame.self };
            case "unary": {
                const v = this.eval(e.arg, frame);
                if (e.op === "!") {
                    if (v.k === "cmp") {
                        return { k: "cmp", check: negate(v.check) };
                    }
                    if (v.k === "obs") {
                        return { k: "cmp", check: { op: "isTrue", negated: true, obs: { loc: v.loc, acc: v.acc } } };
                    }
                }
                if (e.op === "-" && v.k === "lit") {
                    return { ...v, v: "-" + v.v };
                }
                return v;
            }
            case "binary":
                return this.evalBinary(e.op, this.eval(e.left, frame), this.eval(e.right, frame));
            case "cond": {
                this.eval(e.test, frame);
                return this.eval(e.yes, frame);
            }
            case "index":
                return { k: "unknown", text: "index" };
            case "raw":
                return { k: "unknown", text: e.text };
        }
    }
    evalBinary(op, l, r) {
        if (op === "+") {
            if (l.k === "lit" && r.k === "lit") {
                const a = Number(l.v), b = Number(r.v);
                if (Number.isFinite(a) && Number.isFinite(b) && l.v !== "" && r.v !== "" && !/[^\d.-]/.test(l.v + r.v)) {
                    return { k: "lit", v: String(a + b) };
                }
            }
            if (!isPageValue(l) && !isPageValue(r)) {
                return { k: "lit", v: valText(l) + valText(r) };
            }
            return { k: "unknown", text: "concat" };
        }
        if (op === "-" && l.k === "lit" && r.k === "lit" && Number.isFinite(Number(l.v)) && Number.isFinite(Number(r.v))) {
            return { k: "lit", v: String(Number(l.v) - Number(r.v)) };
        }
        if (op === "==" || op === "!=") {
            const [obs, other] = l.k === "obs" ? [l, r] : r.k === "obs" ? [r, l] : [undefined, undefined];
            if (obs && obs.k === "obs" && other) {
                if (obs.acc === "count") {
                    const zero = other.k === "lit" && other.v === "0";
                    if (zero) {
                        return { k: "cmp", check: { op: "exists", negated: op === "==", obs: { loc: obs.loc, acc: "count" } } };
                    }
                    return { k: "cmp", check: { op: "count", negated: op === "!=", obs: { loc: obs.loc, acc: "count" }, expected: other } };
                }
                return { k: "cmp", check: { op: "equals", negated: op === "!=", obs: { loc: obs.loc, acc: obs.acc }, expected: other } };
            }
            return { k: "unknown", text: op };
        }
        if ((op === ">" || op === ">=" || op === "<" || op === "<=")) {
            const obs = l.k === "obs" ? l : r.k === "obs" ? r : undefined;
            if (obs && obs.k === "obs" && obs.acc === "count") {
                return { k: "cmp", check: { op: "exists", negated: op === "<" || op === "<=", obs: { loc: obs.loc, acc: "count" } } };
            }
        }
        if (op === "&&" || op === "||") {
            return l.k === "cmp" ? l : r.k === "cmp" ? r : { k: "unknown", text: op };
        }
        return { k: "unknown", text: op };
    }
    evalNew(type, args, frame) {
        if (type === "Select") {
            const a = args[0];
            if (a && (a.k === "el")) {
                return { k: "select", loc: a.loc };
            }
            return { k: "select", loc: "?" };
        }
        if (type === "WebDriverWait" || type === "FluentWait") {
            return { k: "wait" };
        }
        if (type === "Actions") {
            return { k: "actions", pending: [] };
        }
        if (/Driver$/.test(type)) {
            return { k: "driver" };
        }
        if (this.project.get(type)) {
            return this.construct(type, args, frame);
        }
        return { k: "unknown", text: `new ${type}` };
    }
    callUserMethod(owner, m, self, args, frame) {
        const env = new Map();
        m.params.forEach((p, i) => env.set(p, args[i]));
        // Page Object method, or a helper of a base class (e.g. BaseTest.goToAdminHome): the step is not in the test itself.
        const isPO = (self?.k === "obj" && self.cls !== this.testClassName) || owner.name !== this.testClassName;
        const label = `${owner.name}.${m.name}`;
        const fr = { env, self, clsName: owner.name, via: isPO ? [...frame.via, label] : frame.via };
        const r = this.withDepth(() => this.execBody(m, fr));
        return r ?? { k: "unknown", text: "void" };
    }
    testClassName = "";
    // Direction 2: run one method of an object with unknown parameter values ({name}) and return what it returns.
    // The UI actions it does are collected in this.events (used to describe existing Page Objects to the model).
    runMethod(cls, m, self) {
        const env = new Map();
        for (const p of m.params) {
            env.set(p, { k: "sym", name: p });
        }
        const frame = { env, self, clsName: cls.name, via: [] };
        this.where = { cls: cls.name, method: m.name, line: 0, text: "" };
        return this.withDepth(() => this.execBody(m, frame));
    }
    evalCall(e, frame) {
        const name = e.name;
        // --- assertions ---
        if (ASSERT_NAMES.has(name) && (!e.target || (e.target.t === "name" && /^(Assert|Assertions)$/.test(e.target.id)))) {
            this.evalAssert(name, e.args, frame);
            return { k: "unknown", text: "assert" };
        }
        if (!e.target) {
            if (name === "sleep") {
                this.addWait("sleep", frame, e.args[0]);
                return { k: "unknown", text: "sleep" };
            }
            // method of the current class (or its superclasses)
            const cls = frame.self?.k === "obj" ? frame.self.cls : frame.clsName;
            const found = this.project.findMethod(cls, name, e.args.length);
            if (found) {
                return this.callUserMethod(found.cls, found.m, frame.self, e.args.map((a) => this.eval(a, frame)), frame);
            }
            return { k: "unknown", text: `${name}()` };
        }
        // static helpers
        if (e.target.t === "name") {
            const tid = e.target.id;
            if (tid === "By") {
                const kind = BY_KIND[name] ?? name;
                const a = e.args[0] ? this.eval(e.args[0], frame) : undefined;
                return { k: "by", loc: normLocator(kind, valText(a)) };
            }
            if (tid === "Thread" || tid === "TimeUnit") {
                if (name === "sleep") {
                    this.addWait("sleep", frame, e.args[0]);
                }
                return { k: "unknown", text: "sleep" };
            }
            if (tid === "ExpectedConditions") {
                const args = e.args.map((a) => this.eval(a, frame));
                const a0 = args[0];
                const loc = a0 && (a0.k === "by" || a0.k === "el" || a0.k === "els") ? a0.loc : "?";
                if (/^textToBePresentIn/.test(name)) {
                    return { k: "cmp", check: { op: "contains", negated: false, obs: { loc, acc: name.includes("Value") ? "attr:value" : "text" }, expected: args[1] } };
                }
                return { k: "cond", loc, many: /AllElements|Elements/.test(name) };
            }
            if (tid === "String" && name === "valueOf" && e.args[0]) {
                return this.eval(e.args[0], frame);
            }
            if (tid === "String" && name === "format" && e.args[0]) {
                // String.format("//tr[%d]/td[%s]", row, col): fill in the values so the locator can be compared
                const fmt = this.eval(e.args[0], frame);
                if (fmt.k === "lit") {
                    const args = e.args.slice(1).map((a) => this.eval(a, frame));
                    let i = 0;
                    const text = fmt.v.replace(/%(\d+\$)?[-#+ 0,(]*\d*(\.\d+)?[sdfbcxX]/g, () => valText(args[i++]));
                    return { k: "lit", v: text.replace(/%%/g, "%"), origin: frame.clsName };
                }
            }
            if (tid === "Integer" && name === "parseInt" && e.args[0]) {
                return this.eval(e.args[0], frame);
            }
            if (tid === "PageFactory") {
                return { k: "unknown", text: "PageFactory" };
            }
            // static method of a known class
            if (!frame.env.has(tid) && this.project.get(tid) && !(frame.self?.k === "obj" && frame.self.fields.has(tid))) {
                const found = this.project.findMethod(tid, name, e.args.length);
                if (found) {
                    return this.callUserMethod(found.cls, found.m, undefined, e.args.map((a) => this.eval(a, frame)), frame);
                }
            }
        }
        const target = this.eval(e.target, frame);
        const args = e.args.map((a) => this.eval(a, frame));
        return this.callOn(target, name, args, e, frame);
    }
    callOn(target, name, args, e, frame) {
        const a0 = args[0];
        switch (target.k) {
            case "driver":
                // from the driver, ".//x" means the same as "//x"
                if (name === "findElement" && a0?.k === "by") {
                    return { k: "el", loc: a0.loc.replace(/^xpath:\.\//, "xpath:/") };
                }
                if (name === "findElements" && a0?.k === "by") {
                    return { k: "els", loc: a0.loc.replace(/^xpath:\.\//, "xpath:/") };
                }
                if (name === "get") {
                    this.emit({ type: "action", act: "navigate", value: a0 }, frame);
                    return { k: "unknown", text: "void" };
                }
                if (name === "navigate" || name === "manage" || name === "switchTo" || name === "timeouts" || name === "window") {
                    return { k: "driver" };
                }
                if (name === "to") {
                    this.emit({ type: "action", act: "navigate", value: a0 }, frame);
                    return { k: "unknown", text: "void" };
                }
                if (name === "refresh" || name === "back" || name === "forward") {
                    this.emit({ type: "action", act: "navigate", value: { k: "lit", v: name } }, frame);
                    return { k: "unknown", text: "void" };
                }
                if (name === "getTitle") {
                    return { k: "obs", loc: "page", acc: "title" };
                }
                if (name === "getCurrentUrl") {
                    return { k: "obs", loc: "page", acc: "url" };
                }
                if (name === "getPageSource") {
                    return { k: "obs", loc: "page", acc: "source" };
                }
                if (name === "executeScript") {
                    const el = args.find((a) => a.k === "el");
                    this.emit({ type: "action", act: "script", loc: el?.k === "el" ? el.loc : undefined, value: a0 }, frame);
                    return { k: "unknown", text: "script" };
                }
                if (name === "quit" || name === "close") {
                    return { k: "unknown", text: "void" };
                }
                return { k: "driver" };
            case "el":
                switch (name) {
                    case "click":
                    case "clear":
                    case "submit":
                        this.emit({ type: "action", act: name, loc: target.loc }, frame);
                        return { k: "unknown", text: "void" };
                    case "sendKeys":
                        this.emit({ type: "action", act: "type", loc: target.loc, value: args.length === 1 ? a0 : { k: "lit", v: args.map(valText).join("") } }, frame);
                        return { k: "unknown", text: "void" };
                    case "getText":
                        return { k: "obs", loc: target.loc, acc: "text" };
                    case "getAttribute":
                    case "getDomAttribute":
                    case "getDomProperty":
                    case "getCssValue":
                        return { k: "obs", loc: target.loc, acc: `attr:${valText(a0)}` };
                    case "isDisplayed":
                    case "isEnabled":
                    case "isSelected":
                        return { k: "obs", loc: target.loc, acc: name };
                    case "findElement":
                        return a0?.k === "by" ? { k: "el", loc: composeLoc(target.loc, a0.loc) } : { k: "unknown", text: "findElement" };
                    case "findElements":
                        return a0?.k === "by" ? { k: "els", loc: composeLoc(target.loc, a0.loc) } : { k: "unknown", text: "findElements" };
                    case "getTagName":
                        return { k: "obs", loc: target.loc, acc: "tag" };
                }
                return { k: "unknown", text: name };
            case "els":
                if (name === "get" && a0?.k === "lit") {
                    return { k: "el", loc: indexLoc(target.loc, a0.v) };
                }
                if (name === "get") {
                    return { k: "el", loc: `${target.loc}[*]` };
                }
                if (name === "size") {
                    return { k: "obs", loc: target.loc, acc: "count" };
                }
                if (name === "isEmpty") {
                    return { k: "cmp", check: { op: "exists", negated: true, obs: { loc: target.loc, acc: "count" } } };
                }
                if (name === "stream") {
                    return { k: "stream", loc: target.loc };
                }
                if (name === "forEach") {
                    return { k: "unknown", text: "forEach" };
                }
                return { k: "unknown", text: name };
            case "stream":
                if ((name === "anyMatch" || name === "allMatch" || name === "noneMatch") && a0?.k === "lambda") {
                    const r = this.applyLambda(a0, [{ k: "el", loc: `${target.loc}[*]` }], frame);
                    if (r.k === "cmp") {
                        const op = r.check.op === "equals" ? "anyEquals" : r.check.op === "contains" ? "anyContains" : r.check.op;
                        const loc = target.loc;
                        return { k: "cmp", check: { ...r.check, op, negated: name === "noneMatch" ? !r.check.negated : r.check.negated, obs: { loc, acc: r.check.obs?.acc ?? "text" } } };
                    }
                    return { k: "unknown", text: name };
                }
                if (name === "count") {
                    return { k: "obs", loc: target.loc, acc: "count" };
                }
                return target; // filter/map/... keep stream
            case "select":
                if (/^selectBy/.test(name)) {
                    this.emit({ type: "action", act: "select", loc: target.loc, value: a0 }, frame);
                    return { k: "unknown", text: "void" };
                }
                if (/^deselect/.test(name)) {
                    this.emit({ type: "action", act: "select", loc: target.loc, value: { k: "lit", v: `deselect:${valText(a0)}` } }, frame);
                    return { k: "unknown", text: "void" };
                }
                if (name === "getFirstSelectedOption") {
                    return { k: "el", loc: `${target.loc}::selected` };
                }
                if (name === "getOptions" || name === "getAllSelectedOptions") {
                    return { k: "els", loc: `${target.loc}::options` };
                }
                return { k: "unknown", text: name };
            case "obs":
                switch (name) {
                    case "equals":
                    case "contentEquals":
                        return { k: "cmp", check: { op: "equals", negated: false, obs: { loc: target.loc, acc: target.acc }, expected: a0 } };
                    case "equalsIgnoreCase":
                        return { k: "cmp", check: { op: "equalsIgnoreCase", negated: false, obs: { loc: target.loc, acc: target.acc }, expected: a0 } };
                    case "contains":
                        return { k: "cmp", check: { op: "contains", negated: false, obs: { loc: target.loc, acc: target.acc }, expected: a0 } };
                    case "startsWith":
                    case "endsWith":
                        return { k: "cmp", check: { op: name, negated: false, obs: { loc: target.loc, acc: target.acc }, expected: a0 } };
                    case "isEmpty":
                    case "isBlank":
                        return { k: "cmp", check: { op: "equals", negated: false, obs: { loc: target.loc, acc: target.acc }, expected: { k: "lit", v: "" } } };
                    case "trim":
                    case "strip":
                    case "toString":
                        return target;
                    case "toLowerCase":
                    case "toUpperCase":
                        return { k: "obs", loc: target.loc, acc: `${target.acc}|${name}` };
                }
                return { k: "obs", loc: target.loc, acc: `${target.acc}.${name}` };
            case "lit":
                if (name === "equals" && a0 && a0.k === "obs") {
                    return this.callOn(a0, "equals", [target], e, frame);
                }
                if (name === "equalsIgnoreCase" && a0 && a0.k === "obs") {
                    return this.callOn(a0, "equalsIgnoreCase", [target], e, frame);
                }
                if (name === "trim" || name === "toString") {
                    return target;
                }
                return { k: "unknown", text: name };
            case "wait":
                if (name === "until") {
                    this.addWait("explicit", frame);
                    if (a0?.k === "cond") {
                        return a0.many ? { k: "els", loc: a0.loc } : { k: "el", loc: a0.loc };
                    }
                    if (a0?.k === "cmp") {
                        return a0;
                    }
                    if (a0?.k === "lambda") {
                        return this.applyLambda(a0, [{ k: "driver" }], frame);
                    }
                }
                return { k: "wait" };
            case "actions": {
                const el = args.find((a) => a.k === "el");
                const loc = el?.k === "el" ? el.loc : undefined;
                if (name === "click" || name === "doubleClick" || name === "contextClick") {
                    target.pending.push({ act: "click", loc });
                }
                else if (name === "moveToElement") {
                    target.pending.push({ act: "hover", loc });
                }
                else if (name === "sendKeys") {
                    target.pending.push({ act: "type", loc, value: args[args.length - 1] });
                }
                else if (name === "perform" || name === "build") {
                    if (name === "perform") {
                        for (const p of target.pending.splice(0)) {
                            this.emit({ type: "action", ...p }, frame);
                        }
                    }
                }
                return target;
            }
            case "obj": {
                const found = this.project.findMethod(target.cls, name, args.length);
                if (found) {
                    return this.callUserMethod(found.cls, found.m, target, args, frame);
                }
                // record accessor: name() returns the field
                if (args.length === 0 && target.fields.has(name)) {
                    return target.fields.get(name);
                }
                this.emit({ type: "unresolved", call: `${target.cls}.${name}/${args.length}` }, frame);
                return { k: "unknown", text: `${target.cls}.${name}` };
            }
            case "lambda":
                if (name === "apply" || name === "get" || name === "test" || name === "accept" || name === "run") {
                    return this.applyLambda(target, args, frame);
                }
                return { k: "unknown", text: name };
            case "cmp":
                if (name === "equals" && a0?.k === "lit") {
                    return a0.v === "false" ? { k: "cmp", check: negate(target.check) } : target;
                }
                return target;
        }
        // unknown receiver: maybe a variable of a Page Object type we could not create
        void e;
        return { k: "unknown", text: name };
    }
    applyLambda(fn, args, frame) {
        const env = new Map(fn.env);
        fn.params.forEach((p, i) => env.set(p, args[i] ?? { k: "unknown", text: p }));
        const fr = { env, self: fn.self, clsName: frame.clsName, via: frame.via };
        if ("block" in fn.body) {
            for (const st of readStatements(fn.body.block, 0)) {
                this.execStmt(st.text, fr);
                if (fr.returned) {
                    break;
                }
            }
            return fr.returned ?? { k: "unknown", text: "lambda" };
        }
        return this.withDepth(() => this.eval(fn.body, fr));
    }
    evalAssert(name, rawArgs, frame) {
        const args = rawArgs.map((a) => this.eval(a, frame));
        // drop message argument (JUnit 4: first; JUnit 5: last) when there is one too many
        const expectedCount = { assertEquals: 2, assertNotEquals: 2, assertSame: 2, assertNotSame: 2, assertTrue: 1, assertFalse: 1, assertNull: 1, assertNotNull: 1 };
        const want = expectedCount[name];
        let a = args;
        if (want !== undefined && args.length > want) {
            a = this.junit4 ? args.slice(args.length - want) : args.slice(0, want);
        }
        let check = { op: "unknown", negated: false };
        if (name === "assertEquals" || name === "assertNotEquals" || name === "assertSame" || name === "assertNotSame") {
            const negated = name === "assertNotEquals" || name === "assertNotSame";
            const [x, y] = a;
            const actual = y && isPageValue(y) ? y : x && isPageValue(x) ? x : y;
            const expected = actual === y ? x : y;
            if (actual?.k === "obs") {
                check = { op: actual.acc === "count" ? "count" : "equals", negated, obs: { loc: actual.loc, acc: actual.acc }, expected };
            }
            else if (actual?.k === "cmp") {
                const isFalse = expected?.k === "lit" && expected.v === "false";
                check = isFalse !== negated ? negate(actual.check) : actual.check;
            }
            else {
                check = { op: "unknown", negated, expected };
            }
        }
        else if (name === "assertTrue" || name === "assertFalse") {
            const v = a[0];
            const neg = name === "assertFalse";
            if (v?.k === "cmp") {
                check = neg ? negate(v.check) : v.check;
            }
            else if (v?.k === "obs") {
                check = { op: "isTrue", negated: neg, obs: { loc: v.loc, acc: v.acc } };
            }
            else {
                check = { op: "unknown", negated: neg };
            }
        }
        else if (name === "assertNull" || name === "assertNotNull") {
            const v = a[0];
            if (v?.k === "el" || v?.k === "obs") {
                check = { op: "exists", negated: name === "assertNull", obs: { loc: v.loc, acc: "count" } };
            }
        }
        this.emit({ type: "check", assert: name, check }, frame);
    }
}
// ---------- public API ----------
function isTestMethod(m) {
    return /@(Test|ParameterizedTest|RepeatedTest)\b/.test(m.annotations);
}
const BEFORE = /@(BeforeEach|Before)\b/;
const AFTER = /@(AfterEach|After)\b/;
// Build the trace of one test class: setup (@Before) + tests (@Test) + teardown (@After).
export function traceTestClass(project, testClassName, source) {
    const junit4 = /import\s+(static\s+)?org\.junit\.(Assert|Test|Before)\b/.test(source);
    const ev = new Evaluator(project, junit4);
    ev.testClassName = testClassName;
    const chain = project.chain(testClassName);
    const self = ev.construct(testClassName, []);
    ev.events = []; // field initializers of the test class are not steps
    const own = chain[0];
    const tests = own ? own.methods.filter(isTestMethod) : [];
    // lifecycle methods: superclass first
    const befores = [...chain].reverse().flatMap((c) => c.methods.filter((m) => BEFORE.test(m.annotations)).map((m) => ({ c, m })));
    const afters = chain.flatMap((c) => c.methods.filter((m) => AFTER.test(m.annotations)).map((m) => ({ c, m })));
    for (const t of tests) {
        for (const b of befores) {
            ev.runTopMethod(b.c, b.m, self);
        }
        ev.runTopMethod(own, t, self);
        for (const a of afters) {
            ev.runTopMethod(a.c, a.m, self);
        }
    }
    return {
        testClass: testClassName,
        testMethods: tests.map((t) => t.name),
        events: ev.events,
        waits: ev.waits,
        inheritsFrom: chain.slice(1).map((c) => c.name),
    };
}
//# sourceMappingURL=evaluate.js.map