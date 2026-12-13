// Unit tests for the Page Object context sent to the model (Direction 2).
// Fixtures: real Page Objects made by POMify (14B) in the Bludit suite baseline (fixtures/suite/pages).
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { buildPageContext, summarizePage, isPageObjectFile } from "../../suite/pageContext.js";
import { buildUserE2E } from "../../prompts/prompts.js";
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..", "fixtures", "suite");
const PAGES = path.join(ROOT, "pages");
function suiteProject() {
    const p = new Project();
    for (const dir of [ROOT, PAGES]) {
        for (const f of readdirSync(dir)) {
            if (f.endsWith(".java")) {
                p.add(readClasses(readFileSync(path.join(dir, f), "utf8"), path.join(dir, f)));
            }
        }
    }
    return p;
}
suite("suite: Page Object context", () => {
    test("a method is described by the UI steps it really does", () => {
        const s = summarizePage(suiteProject(), "LoginPage", ROOT);
        const login = s.methods.find((m) => m.name === "login");
        assert.strictEqual(login.signature, "void login(String username, String password)");
        assert.deepStrictEqual(login.does, [
            'type "{username}" into id:jsusername',
            'type "{password}" into id:jspassword',
            "click name:save",
        ]);
        assert.ok(s.locators.some((l) => l.name === "alertLocator" && l.loc === "id:alert"));
        assert.strictEqual(s.file, "pages/LoginPage.java");
    });
    test("same name, other meaning is visible: clickContentLink clicks the Content menu", () => {
        const s = summarizePage(suiteProject(), "ContentPage", ROOT);
        assert.deepStrictEqual(s.methods.find((m) => m.name === "clickContentLink").does, ["click linkText:Content"]);
    });
    test("a negated check is visible in what the method returns", () => {
        const s = summarizePage(suiteProject(), "ContentPage", ROOT);
        const m = s.methods.find((x) => x.name === "isPostDeleted");
        assert.match(m.returns ?? "", /^true when text of id:pages NOT contains "\{postTitle\}"$/);
    });
    test("context lists each Page Object once, no test classes, and the test base class", () => {
        const { text, pages } = buildPageContext(suiteProject(), ROOT, PAGES, "DeletePostTest");
        assert.deepStrictEqual(pages.map((p) => p.className), ["ContentPage", "LoginPage"]);
        assert.strictEqual(text.match(/^pages\.LoginPage /gm)?.length, 1);
        assert.ok(!/DeletePostTest/.test(text), "test classes are not listed");
        assert.match(text, /^Test base class: tests\.BaseTest \(BaseTest\.java\) — fields: .*username/m);
        assert.match(text, /lifecycle: setUp\(\), tearDown\(\)/);
    });
    test("only files in the Page Object folder count", () => {
        assert.ok(isPageObjectFile(path.join(PAGES, "LoginPage.java"), PAGES));
        assert.ok(!isPageObjectFile(path.join(ROOT, "BaseTest.java"), PAGES));
    });
    test("prompt: the context replaces the JSON index; without it the original prompt is kept", () => {
        const ctx = buildPageContext(suiteProject(), ROOT, PAGES, "DeletePostTest").text;
        const withCtx = buildUserE2E('{"classes":{}}', "class X {}", "X", "pages", "tests", "", ctx);
        assert.ok(withCtx.includes("EXISTING_PAGE_OBJECTS"));
        assert.ok(withCtx.includes("Never write a new version of an existing method"));
        assert.ok(!withCtx.includes('{"classes":{}}'));
        const original = buildUserE2E('{"classes":{}}', "class X {}", "X", "pages", "tests");
        assert.ok(original.includes('PO_INDEX (JSON of existing POMs and tests)'));
        assert.ok(original.includes('{"classes":{}}'));
    });
});
//# sourceMappingURL=pageContext.test.js.map