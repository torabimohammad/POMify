// Unit tests for the mechanical Java fixes (Direction 2, small fixes after experiment 05)
// and for the "not-refactored" suite problem.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { fixMechanicalJava, declaredClasses } from "../../suite/javaFixes.js";
import { checkAnswer } from "../../suite/suiteCheck.js";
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
const classes = new Map([
    ["BaseTest", new Set(["tests"])],
    ["LoginPage", new Set(["pages"])],
]);
suite("java fixes: mechanical compile errors", () => {
    test("old WebDriverWait(driver, 10) gets a Duration and its import", () => {
        const src = [
            "package pages;",
            "import org.openqa.selenium.WebDriver;",
            "import org.openqa.selenium.support.ui.WebDriverWait;",
            "import org.openqa.selenium.support.ui.ExpectedConditions;",
            "import org.openqa.selenium.By;",
            "public class LoginPage {",
            "  private WebDriver driver;",
            "  void w() { new WebDriverWait(driver, 10).until(ExpectedConditions.elementToBeClickable(By.id(\"x\"))); }",
            "}",
        ].join("\n");
        const r = fixMechanicalJava(src, classes);
        assert.ok(r.source.includes("new WebDriverWait(driver, Duration.ofSeconds(10))"));
        assert.ok(r.source.includes("import java.time.Duration;"));
        assert.strictEqual(r.fixes.length, 2);
    });
    test("a Duration wait is left alone", () => {
        const src = "package pages;\nimport java.time.Duration;\nimport org.openqa.selenium.support.ui.WebDriverWait;\nclass P { void w() { new WebDriverWait(driver, Duration.ofSeconds(5)); } }";
        assert.deepStrictEqual(fixMechanicalJava(src, classes).fixes, []);
    });
    test("By, Select and assertEquals used without import get imported", () => {
        const src = [
            "package tests;",
            "import org.junit.jupiter.api.Test;",
            "import pages.LoginPage;",
            "public class ATest extends BaseTest {",
            "  @Test public void t() {",
            "    driver.findElement(By.id(\"jsinstagram\")).clear();",
            "    new Select(driver.findElement(By.id(\"jslanguage\"))).selectByVisibleText(\"English\");",
            "    assertEquals(\"a\", \"a\");",
            "  }",
            "}",
        ].join("\n");
        const r = fixMechanicalJava(src, classes);
        assert.ok(r.source.includes("import org.openqa.selenium.By;"));
        assert.ok(r.source.includes("import org.openqa.selenium.support.ui.Select;"));
        assert.ok(r.source.includes("import static org.junit.jupiter.api.Assertions.assertEquals;"));
        assert.ok(!r.source.includes("import org.openqa.selenium.WebElement;"));
        // imports come after the last import line
        assert.ok(r.source.indexOf("import pages.LoginPage;") < r.source.indexOf("import org.openqa.selenium.By;"));
    });
    test("words in strings and comments do not count as use", () => {
        const src = "package tests;\nimport org.junit.jupiter.api.Test;\n// By the way, Select this\nclass ATest { String s = \"By Select\"; }";
        assert.deepStrictEqual(fixMechanicalJava(src, classes).fixes, []);
    });
    test("wildcard imports and JUnit 4 asserts are respected", () => {
        const src = "package tests;\nimport org.openqa.selenium.*;\nimport static org.junit.Assert.*;\nimport org.junit.jupiter.api.Test;\nclass ATest { void t() { By.id(\"a\"); assertEquals(1, 1); } }";
        assert.deepStrictEqual(fixMechanicalJava(src, classes).fixes, []);
    });
    test("import pages.BaseTest (real case, Installer) is removed when BaseTest is in the same package", () => {
        const src = "package tests;\n\nimport org.junit.jupiter.api.Order;\nimport org.junit.jupiter.api.Test;\nimport pages.BaseTest;\nimport pages.InstallerPage;\n\npublic class InstallerPOMTest extends BaseTest {}";
        const r = fixMechanicalJava(src, classes);
        assert.ok(!r.source.includes("import pages.BaseTest;"));
        assert.ok(r.source.includes("import pages.InstallerPage;\n"));
        assert.ok(r.fixes[0].startsWith("removed wrong import pages.BaseTest"));
    });
    test("a project class imported from a wrong package gets the right package", () => {
        const src = "package other;\nimport pages.BaseTest;\nclass X extends BaseTest {}";
        const r = fixMechanicalJava(src, classes);
        assert.ok(r.source.includes("import tests.BaseTest;"));
    });
    test("declaredClasses reads the package and top-level classes", () => {
        assert.deepStrictEqual(declaredClasses("package tests;\n\npublic abstract class BaseTest {\n  class Inner {}\n}"), { pkg: "tests", names: ["BaseTest"] });
    });
});
suite("suite: not-refactored steps", () => {
    test("steps left as driver.findElement in the test are sent as a problem", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, [
            {
                path: "src/test/java/tests/DeletePostTestPOMTest.java",
                content: `package tests;
import static org.junit.jupiter.api.Assertions.assertFalse;
import org.junit.jupiter.api.Test;
import org.openqa.selenium.By;
import pages.LoginPage;
public class DeletePostTestPOMTest extends BaseTest {
  @Test
  public void deletePost() throws InterruptedException {
    LoginPage loginPage = new LoginPage(driver);
    loginPage.login(username, password);
    driver.findElement(By.linkText("Content")).click();
    driver.findElement(By.xpath("//*[@id=\\"pages\\"]/table/tbody/tr[3]/td[3]/a[3]")).click();
    Thread.sleep(1000);
    driver.findElement(By.xpath("//*[@id=\\"jsdeletePageModal\\"]/div/div/div[2]/button[2]")).click();
    Thread.sleep(1000);
    assertFalse(driver.findElement(By.id("pages")).getText().contains("Follow Bludit"));
  }
}`,
            },
        ]);
        const p = c.problems.filter((x) => x.kind === "not-refactored");
        assert.strictEqual(p.length, 1);
        assert.ok(/3 of \d+ steps still call Selenium directly/.test(p[0].message), p[0].message);
    });
});
// Waits (after experiment 06: the model dropped all Thread.sleep, and tests failed on the app because of it).
function deletePostAnswer(extraBody, pageMethods = "") {
    return [
        {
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
    contentPage.clickContentLink();
${extraBody}
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));
  }
}`,
        },
        {
            path: "src/test/java/pages/ContentPage.java",
            content: `package pages;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
public class ContentPage {
  private final WebDriver driver;
  public ContentPage(WebDriver driver) { this.driver = driver; }
  public String getPagesText() { return driver.findElement(By.id("pages")).getText(); }
${pageMethods}
}`,
        },
    ];
}
suite("waits: Thread.sleep of the original must stay", () => {
    test("the contract lists each wait after its step", async () => {
        const { extractIntent, buildIntentContract } = await import("../../intent/index.js");
        const contract = buildIntentContract(extractIntent(baseProject(), ORIGINAL));
        assert.ok(/W1\. wait 500 ms after S5 {3}\(line 20\)/.test(contract), contract);
        assert.ok(/W2\. wait 500 ms after S6 {3}\(line 22\)/.test(contract), contract);
        assert.ok(contract.includes("Keep every wait"));
    });
    test("an answer without the waits gets a lost-wait problem, listed last", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, deletePostAnswer("    contentPage.deletePost();"));
        const kinds = c.problems.map((p) => p.kind);
        assert.deepStrictEqual(kinds, ["lost-wait"]);
        assert.ok(c.problems[0].message.includes("waits 2 times (Thread.sleep at line 20 (500 ms), line 22 (500 ms)), the refactored test only 0"), c.problems[0].message);
        assert.strictEqual(c.report?.verdict, "review");
        assert.strictEqual(c.report?.counts.originalWaits, 2);
    });
    test("waits inside a Page Object method count, and so does an explicit WebDriverWait", () => {
        const c = checkAnswer(baseProject(), ORIGINAL, deletePostAnswer("    contentPage.deletePostWaiting();", `  public void deletePostWaiting() throws InterruptedException {
    driver.findElement(By.xpath("//*[@id=\\"pages\\"]/table/tbody/tr[3]/td[3]/a[3]")).click();
    Thread.sleep(500);
    driver.findElement(By.xpath("//*[@id=\\"jsdeletePageModal\\"]/div/div/div[2]/button[2]")).click();
    new org.openqa.selenium.support.ui.WebDriverWait(driver, java.time.Duration.ofSeconds(5)).until(d -> true);
  }`));
        assert.deepStrictEqual(c.problems.filter((p) => p.kind === "lost-wait"), []);
        assert.strictEqual(c.report?.counts.generatedWaits, 2);
    });
});
//# sourceMappingURL=javaFixes.test.js.map