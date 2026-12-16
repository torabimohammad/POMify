// src/suite/javaFixes.ts
// Direction 2: fix small, mechanical Java mistakes in written files, without a model call.
//
// Experiments 01, 04 and 05 showed that most compile errors of generated code are always the same few kinds:
//   - old Selenium 3 wait code: new WebDriverWait(driver, 10)  -> Selenium 4 needs a Duration,
//   - a Selenium class is used but not imported (By, Select, WebElement, ...),
//   - a JUnit 5 assert is used but not imported (assertEquals, ...),
//   - a project class is imported from the wrong package (import pages.BaseTest; but BaseTest is in tests).
// One such error in a shared Page Object stops the whole suite from compiling. These fixes do not change what
// the code does, so they are safe to apply to every file POMify writes (never to the original test).
import { blankComments } from "../intent/javaText.js";
// Known library classes: simple name -> full name.
const KNOWN_TYPES = {
    By: "org.openqa.selenium.By",
    WebElement: "org.openqa.selenium.WebElement",
    WebDriver: "org.openqa.selenium.WebDriver",
    Keys: "org.openqa.selenium.Keys",
    JavascriptExecutor: "org.openqa.selenium.JavascriptExecutor",
    Select: "org.openqa.selenium.support.ui.Select",
    WebDriverWait: "org.openqa.selenium.support.ui.WebDriverWait",
    ExpectedConditions: "org.openqa.selenium.support.ui.ExpectedConditions",
    Actions: "org.openqa.selenium.interactions.Actions",
    Duration: "java.time.Duration",
    List: "java.util.List",
};
const JUNIT5_ASSERTS = ["assertEquals", "assertNotEquals", "assertTrue", "assertFalse", "assertNull", "assertNotNull", "assertThrows"];
// Code without comments, string contents and import/package lines: used to see what the file really uses.
function bodyCode(source) {
    return blankComments(source)
        .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
        .replace(/^\s*(?:import|package)\s[^;]*;/gm, "");
}
function insertImports(source, lines) {
    if (!lines.length) {
        return source;
    }
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const text = lines.join(eol);
    const lastImport = [...source.matchAll(/^[ \t]*import\s+[^;]+;[ \t]*$/gm)].pop();
    if (lastImport) {
        const at = lastImport.index + lastImport[0].length;
        return source.slice(0, at) + eol + text + source.slice(at);
    }
    const pk = source.match(/^[ \t]*package\s+[^;]+;[ \t]*$/m);
    if (pk) {
        const at = pk.index + pk[0].length;
        return source.slice(0, at) + eol + eol + text + source.slice(at);
    }
    return text + eol + source;
}
// `projectClasses`: simple class name -> packages where the project has a class with that name.
export function fixMechanicalJava(source, projectClasses = new Map()) {
    const fixes = [];
    let src = source;
    const pkg = blankComments(src).match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? "";
    // 1. a project class imported from a package where it does not exist -> fix the package (or drop the line
    //    when the class is in the file's own package)
    src = src.replace(/^([ \t]*)import\s+([\w.]+)\.(\w+)\s*;[ \t]*(\r?\n)?/gm, (line, indent, from, name, nl) => {
        const where = projectClasses.get(name);
        if (!where || where.has(from) || where.size !== 1 || KNOWN_TYPES[name] === `${from}.${name}`) {
            return line;
        }
        const real = [...where][0];
        if (real === pkg) {
            fixes.push(`removed wrong import ${from}.${name} (class is in the same package)`);
            return "";
        }
        fixes.push(`import ${from}.${name} -> ${real}.${name}`);
        return `${indent}import ${real}.${name};${nl ?? ""}`;
    });
    // 2. Selenium 3 wait: new WebDriverWait(driver, 10) -> new WebDriverWait(driver, Duration.ofSeconds(10))
    src = src.replace(/\bnew\s+WebDriverWait\s*\(\s*([^,()]+?)\s*,\s*(\d+)L?\s*\)/g, (_m, drv, secs) => {
        fixes.push(`WebDriverWait(${drv}, ${secs}) -> Duration.ofSeconds(${secs})`);
        return `new WebDriverWait(${drv}, Duration.ofSeconds(${secs}))`;
    });
    // 3. missing imports of known library classes
    const code = blankComments(src);
    const body = bodyCode(src);
    const imported = new Set();
    const wildcard = new Set();
    const staticImports = [];
    for (const m of code.matchAll(/^\s*import\s+(static\s+)?([\w.]+(?:\.\*)?)\s*;/gm)) {
        if (m[1]) {
            staticImports.push(m[2]);
            continue;
        }
        const parts = m[2].split(".");
        const last = parts.pop();
        if (last === "*") {
            wildcard.add(parts.join("."));
        }
        else {
            imported.add(last);
        }
    }
    const ownTypes = new Set([...code.matchAll(/\b(?:class|interface|enum|record)\s+(\w+)/g)].map((m) => m[1]));
    const add = [];
    for (const [name, full] of Object.entries(KNOWN_TYPES)) {
        const from = full.slice(0, full.lastIndexOf("."));
        if (imported.has(name) || wildcard.has(from) || ownTypes.has(name) || projectClasses.get(name)?.has(pkg)) {
            continue;
        }
        if (!new RegExp(`(?<![\\w.])${name}\\b`).test(body)) {
            continue;
        }
        add.push(`import ${full};`);
        fixes.push(`added import ${full}`);
    }
    // 4. missing static imports of JUnit 5 asserts (only in JUnit 5 files, never next to JUnit 4 asserts)
    const junit5 = /org\.junit\.jupiter/.test(code) && !/org\.junit\.Assert\b/.test(code);
    const allAsserts = staticImports.some((s) => s === "org.junit.jupiter.api.Assertions.*");
    if (junit5 && !allAsserts) {
        const ownMethods = new Set([...code.matchAll(/\b\w+\s+(\w+)\s*\([^)]*\)\s*(?:throws[\w\s,.]+)?\{/g)].map((m) => m[1]));
        for (const a of JUNIT5_ASSERTS) {
            if (ownMethods.has(a) || staticImports.some((s) => s.endsWith(`.${a}`))) {
                continue;
            }
            if (!new RegExp(`(?<![\\w.])${a}\\s*\\(`).test(body)) {
                continue;
            }
            add.push(`import static org.junit.jupiter.api.Assertions.${a};`);
            fixes.push(`added import static org.junit.jupiter.api.Assertions.${a}`);
        }
    }
    src = insertImports(src, add);
    return { source: src, fixes };
}
// The class-level @Order of a test class (its number), and where the class declaration starts (modifiers included).
function classOrder(source) {
    const code = blankComments(source).replace(/"(?:[^"\\\n]|\\.)*"/g, (s) => `"${" ".repeat(s.length - 2)}"`);
    const decl = /^[ \t]*((?:(?:public|final|abstract)\s+)*class\s+\w+)/m.exec(code);
    if (!decl) {
        return undefined;
    }
    const declaration = decl.index + decl[0].length - decl[1].length;
    // annotations can also be on the same line as "public class", so look at everything between the imports and "class"
    const from = Math.max(0, code.lastIndexOf(";", declaration), code.lastIndexOf("}", declaration));
    const m = /@(?:org\.junit\.jupiter\.api\.)?Order\s*\(\s*([^()]*?)\s*\)/.exec(code.slice(from, declaration));
    if (!m) {
        return { declaration };
    }
    return { value: m[1], annotation: { start: from + m.index, end: from + m.index + m[0].length }, declaration };
}
// Keep the place of the test in the suite: the class-level @Order of the original test (JUnit 5).
// Runs 04-09: the model dropped it in 1 to 7 of 26 tests. JUnit then runs these tests last, with other data in the app.
export function keepTestOrder(originalSource, testSource) {
    const none = { source: testSource, fixes: [] };
    if (!/@(Test|ParameterizedTest|RepeatedTest)\b/.test(blankComments(testSource))) {
        return none;
    }
    if (!/org\.junit\.jupiter\.api\.(?:Order|\*)\s*;|@org\.junit\.jupiter\.api\.Order\b/.test(blankComments(originalSource))) {
        return none;
    }
    const want = classOrder(originalSource)?.value;
    const now = classOrder(testSource);
    if (want === undefined || !/^-?\d+$/.test(want) || !now || now.value === want) {
        return none;
    }
    let src;
    let fix;
    if (now.annotation) {
        src = `${testSource.slice(0, now.annotation.start)}@Order(${want})${testSource.slice(now.annotation.end)}`;
        fix = `@Order(${now.value}) -> @Order(${want}) (as in the original test)`;
    }
    else {
        const eol = testSource.includes("\r\n") ? "\r\n" : "\n";
        src = `${testSource.slice(0, now.declaration)}@Order(${want})${eol}${testSource.slice(now.declaration)}`;
        fix = `added @Order(${want}) from the original test`;
    }
    if (!/^\s*import\s+org\.junit\.jupiter\.api\.(?:Order|\*)\s*;/m.test(blankComments(src))) {
        src = insertImports(src, ["import org.junit.jupiter.api.Order;"]);
    }
    return { source: src, fixes: [fix] };
}
// Read package + top-level class names of one Java file (for the projectClasses map).
export function declaredClasses(source) {
    const code = blankComments(source);
    const pkg = code.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? "";
    const names = [...code.matchAll(/^(?:public\s+)?(?:abstract\s+|final\s+)*(?:class|interface|enum|record)\s+(\w+)/gm)].map((m) => m[1]);
    return { pkg, names };
}
//# sourceMappingURL=javaFixes.js.map