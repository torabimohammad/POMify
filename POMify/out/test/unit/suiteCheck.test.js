// Unit tests for the suite check of a model answer (Direction 2, fix 2).
// Base project: real Page Objects from the Bludit suite baseline (fixtures/suite). Original test: DeletePostTest.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { checkAnswer, problemScore, buildFollowUp, classesInProblems, addMissingPageImports, mergeAnswerIntoProject, pageClassOf, existingCalledOnLine } from "../../suite/suiteCheck.js";
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..", "fixtures", "suite");
const PAGES = path.join(ROOT, "pages");
const ORIGINAL = readFileSync(path.join(ROOT, "DeletePostTest.java"), "utf8");
function baseProject() {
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
function testFile(body) {
    return {
        path: "src/test/java/tests/DeletePostTestPOMTest.java",
        content: `package tests;
import static org.junit.jupiter.api.Assertions.assertFalse;
import org.junit.jupiter.api.Test;
import pages.LoginPage;
import pages.ContentPage;
public class DeletePostTestPOMTest extends BaseTest {
  @Test
  public void deletePost() throws InterruptedException {
    LoginPage loginPage = new LoginPage(driver);
    loginPage.login(username, password);
    ContentPage contentPage = new ContentPage(driver);
${body}
  }
}`,
    };
}
// ContentPage with extra methods, as the model would send it (existing methods are not repeated here).
function contentPageFile(methods) {
    return {
        path: "src/test/java/pages/ContentPage.java",
        content: `package pages;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
public class ContentPage {
  private final WebDriver driver;
  public ContentPage(WebDriver driver) { this.driver = driver; }
${methods}
}`,
    };
}
const GET_PAGES_TEXT = `  public String getPagesText() { return driver.findElement(By.id("pages")).getText(); }`;
suite("suite: check of a model answer", () => {
    test("a complete answer that reuses correct methods has no problems", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.deletePost();
    Thread.sleep(500);
    Thread.sleep(500);
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`),
            contentPageFile(GET_PAGES_TEXT),
        ]);
        assert.deepStrictEqual(c.problems, []);
        assert.strictEqual(c.report?.verdict, "preserved");
        assert.strictEqual(problemScore(c), 0);
    });
    test("a called method that nobody wrote is reported (and its steps as skipped)", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.deleteThirdPost();
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`),
            contentPageFile(GET_PAGES_TEXT),
        ]);
        const missing = c.problems.filter((p) => p.kind === "missing-method");
        assert.strictEqual(missing.length, 1);
        assert.match(missing[0].message, /ContentPage\.deleteThirdPost \(with 0 parameters\)/);
        assert.ok(c.problems.some((p) => p.kind === "skipped-step" && /tr\[3\]/.test(p.message)));
    });
    test("reusing an existing getter that reads another element in a check is 'wrong-reuse'", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.deletePost();
    assertFalse(contentPage.getContentFromDraftTable().contains("Follow Bludit"));`),
        ]);
        const wrong = c.problems.filter((p) => p.kind === "wrong-reuse");
        assert.strictEqual(wrong.length, 1, JSON.stringify(c.problems));
        assert.match(wrong[0].message, /C1 must be: .*id:pages.*You reused ContentPage\.getContentFromDraftTable/);
    });
    test("existingCalledOnLine finds the class from the variable declaration or from new X(...)", () => {
        const src = "class T { void t() { ContentPage contentPage = new ContentPage(driver); } }";
        const existing = new Set(["ContentPage.getFirstContentTitle", "LoginPage.login"]);
        assert.deepStrictEqual(existingCalledOnLine(`assertEquals("x", contentPage.getFirstContentTitle())`, src, existing), ["ContentPage.getFirstContentTitle"]);
        assert.deepStrictEqual(existingCalledOnLine(`new LoginPage(driver).login(u, p)`, src, existing), ["LoginPage.login"]);
        assert.deepStrictEqual(existingCalledOnLine(`assertEquals("x", contentPage.newGetter())`, src, existing), []);
    });
    test("reusing an existing method that clicks another element is 'wrong-reuse'", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.clickFirstContentRowOptions();
    contentPage.confirmDelete();
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`),
            contentPageFile(`${GET_PAGES_TEXT}
  public void confirmDelete() { driver.findElement(By.xpath("//*[@id='jsdeletePageModal']/div/div/div[2]/button[2]")).click(); }`),
        ]);
        const wrong = c.problems.filter((p) => p.kind === "wrong-reuse");
        assert.strictEqual(wrong.length, 1);
        assert.match(wrong[0].message, /S\d+ must be: click xpath:.*tr\[3\].*You reused ContentPage\.clickFirstContentRowOptions/);
    });
    test("a new version of an existing method is a conflict: the old version stays in the merged project", () => {
        const files = [contentPageFile(`  public void clickContentLink() { driver.findElement(By.id("other")).click(); }`)];
        const { project, conflicts } = mergeAnswerIntoProject(baseProject(), files);
        assert.strictEqual(conflicts.length, 1);
        assert.match(conflicts[0].message, /ContentPage\.clickContentLink\(\) already exists/);
        const m = project.get("ContentPage").methods.find((x) => x.name === "clickContentLink");
        assert.match(m.body, /contentLinkLocator/);
        // new methods of an existing class are added, existing ones are kept
        assert.ok(project.get("ContentPage").methods.some((x) => x.name === "deletePost"));
    });
    test("a conflict is a problem only when the new test uses that method", () => {
        const changed = `${GET_PAGES_TEXT}
  public void clickContentLink() { driver.findElement(By.id("other")).click(); }
  public void clickDraftTab() { driver.findElement(By.id("other-tab")).click(); }`;
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.deletePost();
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`),
            contentPageFile(changed),
        ]);
        const conflicts = c.problems.filter((p) => p.kind === "conflict");
        assert.deepStrictEqual(conflicts.map((p) => p.member), ["ContentPage.clickContentLink"]); // clickDraftTab is not used: ignored
    });
    test("a model that gives up after login: every later step is 'skipped-step'", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            testFile(`    // we would need a new Page Object for the next steps
    // contentPage.deleteThirdPost();`),
        ]);
        const skipped = c.problems.filter((p) => p.kind === "skipped-step");
        assert.strictEqual(skipped.length, 4); // Content link, delete, confirm, check
        assert.ok(problemScore(c) > 40);
    });
    test("a class that does not exist is reported; an answer without a test too", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [testFile(`    PostsPage posts = new PostsPage(driver);
    posts.deleteThirdPost();`)]);
        assert.ok(c.problems.some((p) => p.kind === "unknown-class" && /PostsPage/.test(p.message)));
        const none = checkAnswer(baseProject(), ORIGINAL, [contentPageFile(GET_PAGES_TEXT)]);
        assert.deepStrictEqual(none.problems.map((p) => p.kind), ["no-test"]);
        assert.ok(problemScore(none) > problemScore(c));
    });
    test("the follow-up lists the problems and what the involved existing classes really do", () => {
        const base = baseProject();
        const c = checkAnswer(base, ORIGINAL, [
            testFile(`    contentPage.clickContentLink();
    contentPage.clickFirstContentRowOptions();
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`),
            contentPageFile(GET_PAGES_TEXT),
        ]);
        const text = buildFollowUp(c.problems, base, classesInProblems(c.problems, base), ROOT);
        assert.match(text, /^Your answer was checked/);
        assert.match(text, /1\. S\d+ must be/);
        assert.match(text, /pages\.ContentPage \(pages\/ContentPage\.java\)/);
        assert.match(text, /void deletePost\(\) -> click xpath:.*tr\[3\]/);
        assert.match(text, /Send the COMPLETE corrected answer/);
    });
});
suite("suite: add missing Page Object imports", () => {
    const pages = new Map([["LoginPage", "pages"], ["UsersPage", "pages"], ["ContentPage", "pages"]]);
    test("adds imports for used Page Objects only, after the last import, keeping CRLF", () => {
        const src = "package tests;\r\n\r\nimport org.junit.jupiter.api.Test;\r\n\r\npublic class ATest extends BaseTest {\r\n  @Test\r\n  public void t() {\r\n    new LoginPage(driver).login(username, password);\r\n    UsersPage u = new UsersPage(driver);\r\n  }\r\n}\r\n";
        const r = addMissingPageImports(src, pages);
        assert.deepStrictEqual(r.added, ["pages.LoginPage", "pages.UsersPage"]);
        assert.ok(r.source.includes("import org.junit.jupiter.api.Test;\r\nimport pages.LoginPage;\r\nimport pages.UsersPage;\r\n"));
    });
    test("no change when already imported, imported with *, only in a comment, or in the same package", () => {
        const used = "public class ATest { void t() { new LoginPage(driver); } }";
        assert.deepStrictEqual(addMissingPageImports(`package tests;\nimport pages.LoginPage;\n${used}`, pages).added, []);
        assert.deepStrictEqual(addMissingPageImports(`package tests;\nimport pages.*;\n${used}`, pages).added, []);
        assert.deepStrictEqual(addMissingPageImports(`package pages;\n${used}`, pages).added, []);
        assert.deepStrictEqual(addMissingPageImports("package tests;\npublic class ATest { // new ContentPage(driver)\n}", pages).added, []);
    });
    test("pageClassOf finds name and package of Page Objects, not of tests", () => {
        assert.deepStrictEqual(pageClassOf("package pages;\r\n\r\nimport org.openqa.selenium.By;\r\n\r\npublic class UsersPage extends BasePage {\r\n}"), { name: "UsersPage", pkg: "pages" });
        assert.deepStrictEqual(pageClassOf("package a.b;\npublic final class X {}"), { name: "X", pkg: "a.b" });
        assert.strictEqual(pageClassOf("package tests;\npublic class ATest { @Test void t() {} }"), undefined);
        assert.strictEqual(pageClassOf("public class NoPackage {}"), undefined);
        // the real case from experiment 04: the test used LoginPage and UsersPage without imports
        const pages = new Map();
        for (const src of ["package pages;\npublic class LoginPage {}", "package pages;\npublic class UsersPage {}"]) {
            const pc = pageClassOf(src);
            if (pc) {
                pages.set(pc.name, pc.pkg);
            }
        }
        const test = "package tests;\n\nimport org.junit.jupiter.api.Test;\n\npublic class AddUserTestPOMTest extends BaseTest {\n  @Test\n  public void addUser() {\n    LoginPage loginPage = new LoginPage(driver);\n    UsersPage usersPage = new UsersPage(driver);\n  }\n}\n";
        assert.deepStrictEqual(addMissingPageImports(test, pages).added, ["pages.LoginPage", "pages.UsersPage"]);
    });
    test("a file without imports gets them after the package line", () => {
        const r = addMissingPageImports("package tests;\npublic class ATest { ContentPage c; }", pages);
        assert.strictEqual(r.source, "package tests;\n\nimport pages.ContentPage;\npublic class ATest { ContentPage c; }");
    });
});
//# sourceMappingURL=suiteCheck.test.js.map