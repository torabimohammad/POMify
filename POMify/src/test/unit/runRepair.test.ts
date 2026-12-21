// Unit tests for Direction 3, Part B: repair from the real test run (surefire report -> step -> cause -> repair).
// Base project: real Page Objects from the Bludit suite baseline (fixtures/suite). Original test: DeletePostTest.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project, checkIntent } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import {
  byCode, insertWait, parseFailure, readSurefire, replaceLocator, repairFromRun, withFiles, formatRunRepairMarkdown,
  type RunRepairInput, type TestFailure,
} from "../../repair/runRepair.js";
import type { ChatMessage } from "../../repair/repairLoop.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..", "fixtures", "suite");
const PAGES = path.join(ROOT, "pages");
const ORIGINAL = readFileSync(path.join(ROOT, "DeletePostTest.java"), "utf8");

function baseProject(): Project {
  const p = new Project();
  for (const dir of [ROOT, PAGES]) {
    for (const f of readdirSync(dir)) {
      if (f.endsWith(".java")) {p.add(readClasses(readFileSync(path.join(dir, f), "utf8"), path.join(dir, f)));}
    }
  }
  return p;
}

const testFile = (body: string) => ({
  path: "src/test/java/tests/DeletePostTestPOMTest.java",
  content: `package tests;
import static org.junit.jupiter.api.Assertions.assertFalse;
import org.junit.jupiter.api.Test;
import pages.LoginPage;
import pages.PostsPage;
public class DeletePostTestPOMTest extends BaseTest {
  @Test
  public void deletePost() throws InterruptedException {
    LoginPage loginPage = new LoginPage(driver);
    loginPage.login(username, password);
    PostsPage postsPage = new PostsPage(driver);
${body}
  }
}`,
});

const ROW = `By.xpath("//*[@id='pages']/table/tbody/tr[3]/td[3]/a[3]")`;
const MODAL = `By.xpath("//*[@id='jsdeletePageModal']/div/div/div[2]/button[2]")`;
const postsPage = (row = ROW) => ({
  path: "src/test/java/pages/PostsPage.java",
  content: `package pages;
import org.openqa.selenium.By;
import org.openqa.selenium.WebDriver;
public class PostsPage {
  private final WebDriver driver;
  public PostsPage(WebDriver driver) { this.driver = driver; }
  public void clickContent() { driver.findElement(By.linkText("Content")).click(); }
  public void clickDelete() { driver.findElement(${row}).click(); }
  public void confirmDelete() { driver.findElement(${MODAL}).click(); }
  public String getPagesText() { return driver.findElement(By.id("pages")).getText(); }
}`,
});

const WITH_WAITS = `    postsPage.clickContent();
    postsPage.clickDelete();
    Thread.sleep(500);
    postsPage.confirmDelete();
    Thread.sleep(500);
    assertFalse(postsPage.getPagesText().contains("Follow Bludit"));`;
const NO_WAITS = `    postsPage.clickContent();
    postsPage.clickDelete();
    postsPage.confirmDelete();
    assertFalse(postsPage.getPagesText().contains("Follow Bludit"));`;

const lineOf = (content: string, text: string) => content.split("\n").findIndex((l) => l.includes(text)) + 1;

function failure(type: string, message: string, frames: Array<[string, string, number]>): TestFailure {
  return {
    cls: "DeletePostTestPOMTest", name: "deletePost", kind: type.includes("Assertion") ? "failure" : "error", type, message,
    stack: `${type}: ${message}\n` + frames.map(([c, m, l]) => `\tat ${c.includes("Test") ? "tests" : "pages"}.${c}.${m}(${c}.java:${l})`).join("\n") + "\n\tat java.base/jdk.internal.reflect.Method.invoke(Method.java:580)",
  };
}

function input(files: { path: string; content: string }[], fail: TestFailure, mode: "diagnosis" | "resend", answers: string[] = [], calls: ChatMessage[][] = []): RunRepairInput {
  return {
    mode, base: withFiles(baseProject(), files), originalSource: ORIGINAL, files, failure: fail, systemPrompt: "SYSTEM",
    call: async (m) => { calls.push(m); return { raw: answers.shift() ?? "{}", usage: { input: 1, output: 1 } }; },
  };
}

suite("Direction 3 Part B - the test report", () => {
  test("reads failed test cases and stack lines from a surefire report", () => {
    const xml = `<?xml version="1.0"?><testsuite name="tests.POMTestSuite">
<testcase name="addUser" classname="tests.AddUserTestPOMTest" time="3.1">
<error message="no such element: Unable to locate element: {&quot;method&quot;:&quot;css selector&quot;,&quot;selector&quot;:&quot;#jsfacebook&quot;}&#10;  (Session info: chrome=127)" type="org.openqa.selenium.NoSuchElementException">org.openqa.selenium.NoSuchElementException: no such element
	at pages.UsersPage.typeFacebook(UsersPage.java:41)
	at tests.AddUserTestPOMTest.addUser(AddUserTestPOMTest.java:22)
</error></testcase>
<testcase name="ok" classname="tests.BadLoginFailsTest" time="1"/>
</testsuite>`;
    const fs = readSurefire(xml);
    assert.strictEqual(fs.length, 1);
    assert.strictEqual(fs[0].cls, "AddUserTestPOMTest");
    assert.ok(fs[0].stack.includes("UsersPage.java:41"));
    const p = parseFailure(fs[0]);
    assert.strictEqual(p.kind, "not-found");
    assert.strictEqual(p.loc, "id:jsfacebook");
  });

  test("knows the usual Selenium and JUnit failures", () => {
    const f = (type: string, message: string) => parseFailure({ cls: "X", name: "t", kind: "error", type, message, stack: "" });
    assert.deepStrictEqual(f("org.opentest4j.AssertionFailedError", "expected: <usertest> but was: <admin>").actual, "admin");
    assert.strictEqual(f("org.openqa.selenium.TimeoutException", "Expected condition failed: waiting for visibility of element located by By.xpath: //*[@id='pages']/table/tbody/tr[3]/td[2]/a (tried for 10 second(s))").loc,
      "xpath://*[@id='pages']/table/tbody/tr[3]/td[2]/a");
    assert.strictEqual(f("java.lang.IndexOutOfBoundsException", "Index 2 out of bounds for length 1").kind, "index");
    assert.strictEqual(f("org.openqa.selenium.ElementClickInterceptedException", "element click intercepted: Element <button> is not clickable").kind, "blocked");
    assert.strictEqual(f("org.openqa.selenium.NoSuchElementException", 'no such element: Unable to locate element: {"method":"css selector","selector":"#nav\\\\-social\\\\-tab"}').loc, "id:nav-social-tab");
  });

  test("local fixes: one locator, or a wait before a line", () => {
    assert.strictEqual(byCode("id:jsfacebook"), 'By.id("jsfacebook")');
    const files = [postsPage(`By.xpath("//*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]")`)];
    const out = replaceLocator(files, "xpath://*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]", "xpath://*[@id='pages']/table/tbody/tr[3]/td[3]/a[3]");
    assert.ok(out && out[0].content.includes("tr[3]/td[3]/a[3]"));
    assert.strictEqual(replaceLocator(files, "id:nothing", "id:x"), undefined);
    const t = testFile(NO_WAITS);
    const w = insertWait([t], lineOf(t.content, "confirmDelete"), 500)!;
    const lines = w[0].content.split("\n");
    assert.ok(lines[lineOf(t.content, "confirmDelete") - 1].includes("Thread.sleep(500)"));
  });
});

suite("Direction 3 Part B - one repair round", () => {
  test("wrong element: the original locator is put back without the model", async () => {
    const t = testFile(WITH_WAITS);
    const files = [t, postsPage(`By.xpath("//*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]")`)];
    const fail = failure("org.openqa.selenium.NoSuchElementException",
      `no such element: Unable to locate element: {"method":"xpath","selector":"//*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]"}`,
      [["PostsPage", "clickDelete", 8], ["DeletePostTestPOMTest", "deletePost", lineOf(t.content, "clickDelete")]]);
    const calls: ChatMessage[][] = [];
    const r = await repairFromRun(input(files, fail, "diagnosis", [], calls));
    assert.strictEqual(r.record.diagnosis?.cause, "wrong-element");
    assert.strictEqual(r.record.calls, 0);
    assert.strictEqual(calls.length, 0);
    assert.ok(r.record.accepted, r.record.result);
    assert.ok(r.files![1].content.includes("tr[3]/td[3]/a[3]"));
    assert.deepStrictEqual(r.record.changed, ["src/test/java/pages/PostsPage.java"]);
  });

  test("dropped wait: the wait of the original test is put back without the model", async () => {
    const t = testFile(NO_WAITS);
    const fail = failure("org.openqa.selenium.ElementClickInterceptedException", "element click intercepted: Element <button> is not clickable at point (400, 28)",
      [["PostsPage", "confirmDelete", 9], ["DeletePostTestPOMTest", "deletePost", lineOf(t.content, "confirmDelete")]]);
    const r = await repairFromRun(input([t, postsPage()], fail, "diagnosis"));
    assert.strictEqual(r.record.diagnosis?.cause, "wait-dropped", JSON.stringify(r.record.diagnosis));
    assert.ok(r.record.accepted, r.record.result);
    assert.ok(/Thread\.sleep\(500\)[^\n]*\n\s*postsPage\.confirmDelete/.test(r.files![0].content));
  });

  test("step exactly like the original: stop, a human must look (no model call)", async () => {
    const t = testFile(WITH_WAITS);
    const fail = failure("org.opentest4j.AssertionFailedError", "expected: <false> but was: <true>",
      [["DeletePostTestPOMTest", "deletePost", lineOf(t.content, "assertFalse(postsPage")]]);
    const calls: ChatMessage[][] = [];
    const r = await repairFromRun(input([t, postsPage()], fail, "diagnosis", [], calls));
    assert.strictEqual(r.record.diagnosis?.cause, "same-as-original");
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(r.files, undefined);
  });

  test("resend: the error goes back; an answer that deletes the check is NOT used", async () => {
    const t = testFile(WITH_WAITS);
    const fail = failure("org.opentest4j.AssertionFailedError", "expected: <false> but was: <true>",
      [["DeletePostTestPOMTest", "deletePost", lineOf(t.content, "assertFalse(postsPage")]]);
    const noCheck = testFile(WITH_WAITS.replace(/\n.*assertFalse.*/, ""));
    const calls: ChatMessage[][] = [];
    const r = await repairFromRun(input([t, postsPage()], fail, "resend", [JSON.stringify({ files: [noCheck, postsPage()] })], calls));
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0][1].content.includes("expected: <false> but was: <true>"));
    assert.ok(calls[0][1].content.includes("ORIGINAL TEST"));
    assert.strictEqual(r.record.accepted, false);
    assert.ok(/meaning got worse/.test(r.record.result), r.record.result);
  });

  test("a repair that changes another test is NOT used", async () => {
    const t = testFile(WITH_WAITS);
    const other = { path: "src/test/java/tests/OtherTest.java", content: `package tests;
import org.junit.jupiter.api.Test;
import pages.PostsPage;
public class OtherTest extends BaseTest {
  @Test
  public void other() { new PostsPage(driver).clickDelete(); }
}` };
    const files = [t, postsPage(`By.xpath("//*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]")`)];
    const inp = input(files, failure("org.openqa.selenium.NoSuchElementException",
      `no such element: Unable to locate element: {"method":"xpath","selector":"//*[@id='pages']/table/tbody/tr[1]/td[3]/a[3]"}`,
      [["PostsPage", "clickDelete", 8], ["DeletePostTestPOMTest", "deletePost", lineOf(t.content, "clickDelete")]]), "diagnosis", ["{}"]);
    inp.base = withFiles(baseProject(), [...files, other]);
    const r = await repairFromRun(inp);
    assert.ok(r.record.refusedLocalFix && /OtherTest/.test(r.record.refusedLocalFix), JSON.stringify(r.record));
    assert.strictEqual(r.record.accepted, false);
    assert.ok(formatRunRepairMarkdown([r.record]).includes("Local fix not used"));
  });

  test("diagnosis model request: focused, with the original line as evidence", async () => {
    const t = testFile(WITH_WAITS.replace("postsPage.clickContent();", "postsPage.clickContent();\n    postsPage.clickDelete();"));
    const extraLine = checkIntent(withFiles(baseProject(), [t, postsPage()]), ORIGINAL, t.content, t.path).extra[0].line;
    const fail = failure("org.openqa.selenium.NoSuchElementException", `no such element: Unable to locate element: {"method":"xpath","selector":"//*[@id='pages']/table/tbody/tr[3]/td[3]/a[3]"}`,
      [["PostsPage", "clickDelete", 8], ["DeletePostTestPOMTest", "deletePost", extraLine]]);
    const calls: ChatMessage[][] = [];
    const r = await repairFromRun(input([t, postsPage()], fail, "diagnosis", [JSON.stringify({ files: [testFile(WITH_WAITS)] })], calls));
    assert.strictEqual(r.record.diagnosis?.cause, "invented-step", JSON.stringify(r.record.diagnosis));
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0][1].content.includes("Send ONLY the files you change"));
    assert.ok(r.record.accepted, r.record.result);
    assert.deepStrictEqual(r.record.changed, ["src/test/java/tests/DeletePostTestPOMTest.java"]);
  });
});
