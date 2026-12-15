// Unit tests for the merge: inner classes stay whole, and Page Objects of different screens are not joined.
// Run: npm run test:unit
import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import { promises as fsp } from "fs";
import { mergeJavaNonDestructive } from "../../materializer/mergeJava.js";
import { materializeGeneratedFiles } from "../../materializer/index.js";
const src = (name, body, after = "") => `package pages;\n\nimport org.openqa.selenium.By;\nimport org.openqa.selenium.WebDriver;\n\npublic class ${name} {\n\n  private final WebDriver driver;\n\n  public ${name}(WebDriver driver) {\n    this.driver = driver;\n  }\n\n${body}\n}\n${after}`;
const ROW = (more = "") => `  public static class Row {\n    private final String title;\n\n    public Row(String title) {\n      this.title = title;\n    }\n\n    public String getTitle() {\n      return title;\n    }\n${more}  }\n`;
const GET = "  public Row getRow() {\n    return new Row(\"x\");\n  }\n";
const SAVE = "  public void save() {\n    driver.findElement(By.id(\"s\")).click();\n  }\n";
const count = (s, re) => [...s.matchAll(re)].length;
suite("merge: inner classes", () => {
    test("a new inner class is added as one block; its members do not land in the outer class", () => {
        const { merged } = mergeJavaNonDestructive(src("APage", SAVE), src("APage", `${GET}\n${ROW()}`));
        assert.match(merged, /public static class Row \{\s*private final String title;\s*public Row\(String title\) \{\s*this\.title = title;\s*\}\s*public String getTitle\(\) \{\s*return title;\s*\}\s*\}/);
        assert.strictEqual(count(merged, /getTitle\(\)/g), 1);
        assert.strictEqual(count(merged, /public Row\(String title\)/g), 1);
        assert.strictEqual(count(merged, /getRow\(\)/g), 1);
        assert.match(merged, /save\(\)/);
    });
    test("an inner class that exists already only gets its new members", () => {
        const more = "\n    public String getUrl() {\n      return title;\n    }\n";
        const { merged } = mergeJavaNonDestructive(src("APage", `${GET}\n${ROW()}`), src("APage", `${GET}\n${ROW(more)}\n${SAVE}`));
        assert.strictEqual(count(merged, /class Row/g), 1);
        assert.strictEqual(count(merged, /getTitle\(\)/g), 1);
        const inner = merged.slice(merged.indexOf("class Row"), merged.indexOf("save()"));
        assert.match(inner, /getUrl\(\)/);
    });
    test("new methods go into the main class, not into a helper class at the end of the file", () => {
        const helper = "\nclass Helper {\n  int n() {\n    return 1;\n  }\n}\n";
        const { merged } = mergeJavaNonDestructive(src("APage", GET, helper), src("APage", SAVE, "\nclass Other {\n  int m() {\n    return 2;\n  }\n}\n"));
        assert.ok(merged.indexOf("save()") < merged.indexOf("class Helper"));
        assert.strictEqual(count(merged, /int m\(\)/g), 1);
        assert.ok(merged.indexOf("class Other") > merged.indexOf("class Helper"));
    });
});
suite("materializer: Page Objects with similar names", () => {
    const methods = "  public void setPassword(String p) {\n  }\n\n  public void clickSave() {\n  }\n";
    const run = async (name, opts = {}) => {
        const existing = opts.existing ?? "UsersDetail2Page";
        const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pomify-"));
        const out = path.join(root, "src", "test", "java");
        await fsp.mkdir(path.join(out, "pages"), { recursive: true });
        await fsp.writeFile(path.join(out, "pages", `${existing}.java`), src(existing, "  public void clickSave() {\n  }\n"), "utf8");
        const info = { className: existing, filePath: `src/test/java/pages/${existing}.java`, methods: [{ name: "clickSave" }], locatorNames: [] };
        await materializeGeneratedFiles({ files: [
                { path: `src/test/java/pages/${name}.java`, content: src(name, methods) },
                { path: "src/test/java/tests/ATest.java", content: `package tests;\n\nimport org.junit.jupiter.api.Test;\nimport pages.${name};\n\npublic class ATest {\n  @Test\n  public void a() {\n    ${name} p = new ${name}(driver);\n    p.clickSave();\n  }\n}\n` },
            ] }, { outAbsPages: out, outAbsTests: out, poIndex: { classes: { [existing]: info } }, screenNames: opts.screenNames });
        const read = async (f) => fsp.readFile(path.join(out, f), "utf8").catch(() => "");
        return { page: await read(`pages/${name}.java`), old: await read(`pages/${existing}.java`), test: await read("tests/ATest.java") };
    };
    test("a class with the name of a screen keeps its own file", async () => {
        const r = await run("UsersDetail3Page", { screenNames: new Set(["UsersDetail2Page", "UsersDetail3Page"]) });
        assert.match(r.page, /class UsersDetail3Page/);
        assert.ok(!/setPassword/.test(r.old));
        assert.match(r.test, /new UsersDetail3Page\(driver\)/);
    });
    test("a redirected class gets its new name everywhere: constructor, import and test", async () => {
        const r = await run("UsersDetailsPage", { existing: "UsersDetailPage" });
        assert.strictEqual(r.page, "");
        assert.match(r.old, /setPassword/);
        assert.ok(!/UsersDetailsPage/.test(r.old + r.test));
        assert.match(r.test, /import pages\.UsersDetailPage;/);
    });
});
//# sourceMappingURL=mergeJava.test.js.map