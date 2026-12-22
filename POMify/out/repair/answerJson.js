// src/repair/answerJson.ts
// Direction 3: read the JSON of a model answer, and repair the usual small JSON mistakes WITHOUT a model call.
//
// Run 07: 2 of 26 answers were lost because of one bad escape: the model wrote \' (Java code inside a JSON string,
// "//option[text()='{category}\']"). JSON does not know \'. Run 05: one answer had a " inside a string that was not
// escaped. Both are mechanical: the meaning of the answer is clear, only the JSON text is wrong.
// The JSON object in a model answer (inside a ```json fence, or from the first "{" to the last "}").
export function jsonText(text) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
        text = fenced[1];
    }
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) {
        throw new Error("Model response does not contain a JSON object");
    }
    return text.slice(start, end + 1);
}
// The old POMify behaviour: parse or throw.
export function extractJSON(text) {
    return JSON.parse(jsonText(text));
}
const VALID_ESCAPE = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);
// Repair the JSON text: walk through it and fix only what is inside strings.
//   \'  -> '         (a Java/JS habit, not valid JSON)
//   \x  -> \\x       (any other unknown escape: keep the backslash as a character)
//   a raw line break or tab inside a string -> \n / \t
//   a " inside a string that is not followed by , } or : (in a list: , or ]) -> \"   (the string goes on)
export function repairJsonText(json) {
    const out = [];
    const fixes = new Set();
    let inString = false;
    const open = []; // the { and [ around this place
    for (let i = 0; i < json.length; i++) {
        const ch = json[i];
        if (!inString) {
            out.push(ch);
            if (ch === '"') {
                inString = true;
            }
            if (ch === "{" || ch === "[") {
                open.push(ch);
            }
            if (ch === "}" || ch === "]") {
                open.pop();
            }
            continue;
        }
        if (ch === "\\") {
            const next = json[i + 1];
            if (next === "'") {
                out.push("'");
                fixes.add("\\' -> '");
                i++;
            }
            else if (next !== undefined && VALID_ESCAPE.has(next)) {
                if (next === "u" && !/^[0-9a-fA-F]{4}$/.test(json.slice(i + 2, i + 6))) {
                    out.push("\\\\");
                    fixes.add("bad \\u escape");
                    continue;
                }
                out.push(ch, next);
                i++;
            }
            else {
                out.push("\\\\");
                fixes.add("unknown escape \\" + (next ?? ""));
            }
            continue;
        }
        if (ch === "\n" || ch === "\r" || ch === "\t") {
            out.push(ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t");
            fixes.add("raw line break in a string");
            continue;
        }
        if (ch === '"') {
            // end of the string only if JSON goes on after it
            let j = i + 1;
            while (j < json.length && /\s/.test(json[j])) {
                j++;
            }
            const after = json[j];
            const inList = open[open.length - 1] === "["; // Java code like "tr[" + i + "]" has a quote before a ]
            if (after === undefined || after === "," || (inList ? after === "]" : after === "}" || after === ":")) {
                out.push(ch);
                inString = false;
            }
            else {
                out.push('\\"');
                fixes.add('unescaped " in a string');
            }
            continue;
        }
        out.push(ch);
    }
    return { text: out.join(""), fixes: [...fixes] };
}
// Parse a model answer; if the JSON is broken, try the mechanical repair. `fixes` is empty when nothing was repaired.
export function parseAnswer(raw) {
    const text = jsonText(raw);
    try {
        return { data: JSON.parse(text), fixes: [] };
    }
    catch (first) {
        const r = repairJsonText(text);
        if (!r.fixes.length) {
            throw first;
        }
        try {
            return { data: JSON.parse(r.text), fixes: r.fixes };
        }
        catch {
            throw first;
        }
    }
}
//# sourceMappingURL=answerJson.js.map