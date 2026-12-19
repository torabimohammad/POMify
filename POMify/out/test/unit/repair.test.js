// Unit tests for Direction 3: diagnosis-based, limited repair of a model answer.
// Base project: real Page Objects from the Bludit suite baseline (fixtures/suite). Original test: DeletePostTest.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { checkAnswer, keepNewFields } from "../../suite/suiteCheck.js";
import { parseAnswer, repairJsonText } from "../../repair/answerJson.js";
import { diagnose, Evidence, nameSimilarity, buildRepairMessage } from "../../repair/diagnose.js";
import { formatRepairMarkdown, mergeAnswerFiles, keepLeftOutMembers, repairAnswer } from "../../repair/repairLoop.js";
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
const GOOD_BODY = `    contentPage.clickContentLink();
    contentPage.deletePost();
    Thread.sleep(500);
    Thread.sleep(500);
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`;
const NO_CONTENT_LINK = `    contentPage.deletePost();
    Thread.sleep(500);
    Thread.sleep(500);
    assertFalse(contentPage.getPagesText().contains("Follow Bludit"));`;
const answer = (files) => JSON.stringify({ files });
function input(firstRaw, replies, over = {}) {
    const seen = [];
    let i = 0;
    return {
        mode: "diagnosis",
        budget: { maxCalls: 2, maxMinutes: 0 },
        call: async (m) => {
            seen.push(m);
            return { raw: replies[Math.min(i++, replies.length - 1)] ?? "" };
        },
        base: baseProject(),
        originalSource: ORIGINAL,
        systemPrompt: "SYSTEM",
        userPrompt: "USER",
        firstRaw,
        wsRoot: ROOT,
        seen,
        ...over,
    };
}
suite("repair: broken JSON without the model", () => {
    test("\\' (run 07) and unknown escapes are repaired", () => {
        const broken = String.raw `{"files":[{"path":"P.java","content":"By.xpath(\"//option[text()='{c}\']\") \d"}]}`;
        assert.throws(() => JSON.parse(broken));
        const r = parseAnswer("```json\n" + broken + "\n```");
        assert.ok(r.fixes.includes("\\' -> '"));
        assert.strictEqual(r.data.files[0].content, `By.xpath("//option[text()='{c}']") \\d`);
    });
    test('a " inside a string that is not escaped is repaired; valid JSON is not touched', () => {
        const broken = `{"files":[{"path":"P.java","content":"By.id("x").click();"}]}`;
        const r = parseAnswer(broken);
        assert.strictEqual(r.data.files[0].content, `By.id("x").click();`);
        const ok = answer([{ path: "A.java", content: 'a "b" \\ c' }]);
        assert.deepStrictEqual(parseAnswer(ok).fixes, []);
        assert.deepStrictEqual(repairJsonText(ok).text, ok);
    });
    test("an answer that is no JSON at all still fails", () => {
        assert.throws(() => parseAnswer("I cannot do this."));
    });
});
suite("repair: diagnosis", () => {
    test("names: similarity", () => {
        assert.ok(nameSimilarity("navigateToToAddNewUser", "navigateToAddNewUser") > 0.85);
        assert.ok(nameSimilarity("clickSave", "deletePost") < 0.5);
    });
    test("an invented name close to an existing method is repaired locally", () => {
        const files = [testFile(GOOD_BODY.replace("deletePost()", "deletPost()")), contentPageFile(GET_PAGES_TEXT)];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const ds = diagnose(new Evidence(baseProject(), files, check, ROOT));
        const d = ds.find((x) => x.kind === "missing-method");
        assert.strictEqual(d?.route, "local");
        assert.deepStrictEqual(d?.rename, { from: "deletPost", to: "deletePost" });
    });
    test("a skipped step gets the original line, the place and the existing methods that do it", () => {
        const files = [testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const ev = new Evidence(baseProject(), files, check, ROOT);
        const d = diagnose(ev).find((x) => x.kind === "skipped-step");
        assert.strictEqual(d.cause, "step-left-out");
        assert.strictEqual(d.route, "model");
        const text = d.evidence.join("\n");
        assert.match(text, /Original test line 18/);
        assert.match(text, /ContentPage\.clickContentLink\(\)/);
        assert.match(text, /your test line 10: loginPage\.login/);
        const msg = buildRepairMessage([d], ev.testText);
        assert.match(msg, /send ONLY the files you change/);
        assert.match(msg, / 12\| {5}contentPage\.deletePost\(\);/);
    });
    test("an extra (invented) step is reported and diagnosed", () => {
        const files = [testFile(GOOD_BODY.replace("contentPage.deletePost();", "contentPage.deletePost();\n    contentPage.clickOptionsSidebar();")), contentPageFile(GET_PAGES_TEXT)];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const p = check.problems.find((x) => x.kind === "extra-step");
        assert.ok(p, JSON.stringify(check.problems));
        assert.match(p.message, /click id:jsoptionsSidebar/);
        const d = diagnose(new Evidence(baseProject(), files, check, ROOT)).find((x) => x.kind === "extra-step");
        assert.strictEqual(d?.cause, "invented-step");
    });
    test("a lost wait says after which step it must come, and where that step is now", () => {
        const files = [testFile(GOOD_BODY.replace("    Thread.sleep(500);\n", "")), contentPageFile(GET_PAGES_TEXT)];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const d = diagnose(new Evidence(baseProject(), files, check, ROOT)).find((x) => x.kind === "lost-wait");
        assert.ok(d, JSON.stringify(check.problems));
        assert.match(d.evidence.join("\n"), /Original line 20: Thread\.sleep\(500\), right after S6 .*your test line 13: contentPage\.deletePost\(\);/);
    });
    test("conflicts and copied elements are never sent to the model", () => {
        const files = [testFile(GOOD_BODY), contentPageFile(GET_PAGES_TEXT + "\n  public void deletePost() { driver.findElement(By.id(\"x\")).click(); }")];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const ds = diagnose(new Evidence(baseProject(), files, check, ROOT));
        for (const d of ds.filter((x) => x.kind === "conflict")) {
            assert.strictEqual(d.route, "skip");
        }
    });
});
suite("repair: a field name that already exists with another locator", () => {
    const page = (cls) => readClasses(`package pages;
public class P {
  private final By row = By.xpath("//tr[1]");
${cls}
}`, "P.java");
    const base = new Project();
    base.add(page("  public void clickRow() { driver.findElement(row).click(); }"));
    const mine = (methods) => [{ path: "src/test/java/pages/P.java", content: `package pages;
public class P {
  private final By row = By.xpath("//tr[3]");
${methods}
}` }];
    test("new methods use the new locator under a new name; unchanged methods keep the old one", () => {
        const r = keepNewFields(base, mine(`  public void clickRow() { driver.findElement(row).click(); }
  public void clickThirdRow() { log("row"); driver.findElement(this.row).click(); }`));
        assert.deepStrictEqual(r.renamed, ["P.row -> row2"]);
        const src = r.files[0].content;
        assert.match(src, /By row = By\.xpath\("\/\/tr\[1\]"\);\n {2}private final By row2 = By\.xpath\("\/\/tr\[3\]"\);/);
        assert.match(src, /void clickRow\(\) \{ driver\.findElement\(row\)/);
        assert.match(src, /void clickThirdRow\(\) \{ log\("row"\); driver\.findElement\(this\.row2\)/);
        assert.deepStrictEqual(keepNewFields(base, r.files).renamed, []); // doing it again changes nothing
    });
    test("nothing happens when no new method uses it, or the locator is the same", () => {
        const same = mine("  public void clickRow() { driver.findElement(row).click(); }");
        assert.strictEqual(keepNewFields(base, same).files[0], same[0]);
    });
});
suite("repair: merging a partial answer", () => {
    test("the test is replaced; a Page Object keeps the methods, fields and imports the model left out", () => {
        const prev = [testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT + "\n  private final By x = By.id(\"x\");\n  public void clickX() {\n    driver.findElement(x).click();\n  }")];
        const patch = [testFile(GOOD_BODY), { path: "src/test/java/pages/ContentPage.java", content: "package pages;\nimport org.openqa.selenium.WebDriver;\npublic class ContentPage {\n  public void clickY() { }\n}" }];
        const out = mergeAnswerFiles(prev, patch);
        assert.strictEqual(out.length, 2);
        assert.match(out[0].content, /clickContentLink/);
        const po = out[1].content;
        for (const s of ["clickY", "clickX", "getPagesText", "By x = By.id", "import org.openqa.selenium.By;"]) {
            assert.ok(po.includes(s), s + "\n" + po);
        }
        assert.strictEqual(readClasses(po, "p.java")[0].methods.filter((m) => !m.isConstructor).length, 3);
    });
    test("a complete new version stays as it is", () => {
        const a = contentPageFile(GET_PAGES_TEXT);
        assert.strictEqual(keepLeftOutMembers(a.content, a.content), a.content);
    });
});
suite("repair: the loop", () => {
    test("diagnosis: a focused repair that fixes the answer is used (1 call, only changed files)", async () => {
        const inp = input(answer([testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)]), [answer([testFile(GOOD_BODY)])]);
        const r = await repairAnswer(inp);
        assert.strictEqual(r.record.calls, 1);
        assert.strictEqual(r.record.rounds[0].accepted, true);
        assert.deepStrictEqual(r.check?.problems, []);
        assert.strictEqual(r.record.stopReason, "no problems");
        // the Page Object of the first answer is kept, the conversation has the current answer and the evidence
        assert.ok(r.data.files.some((f) => f.content.includes("getPagesText")));
        assert.match(inp.seen[0][3].content, /step-left-out|is missing/);
        assert.match(inp.seen[0][2].content, /"files"/);
    });
    test("diagnosis: a problem still there after 2 tries is not sent again (stop rule), and a worse answer is not used", async () => {
        const worse = answer([testFile("    contentPage.deletePost();")]);
        const inp = input(answer([testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)]), [worse], { budget: { maxCalls: 5, maxMinutes: 0 } });
        const r = await repairAnswer(inp);
        assert.strictEqual(r.record.calls, 2); // run 11: it gave up after 1 try
        assert.strictEqual(r.record.rounds[0].accepted, false);
        assert.ok(r.record.rounds[1].sent.includes("skipped-step:S5"));
        assert.ok(r.record.stuck.includes("skipped-step:S5"), r.record.stuck.join());
        assert.match(r.record.stopReason, /came back/);
        assert.ok(r.record.left.some((l) => l.route === "stuck"));
        assert.match(formatRepairMarkdown(r.record), /Left for you/);
    });
    test("resend (baseline): all problems back, complete answer, uses the whole budget when nothing gets better", async () => {
        const same = answer([testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)]);
        const inp = input(same, [same], { mode: "resend" });
        const r = await repairAnswer(inp);
        assert.strictEqual(r.record.calls, 2);
        assert.strictEqual(r.record.stopReason, "call budget used");
        assert.match(inp.seen[0][3].content, /Send the COMPLETE corrected answer again/);
        assert.strictEqual(inp.seen[0][2].content, same);
    });
    test("an invented name and a broken JSON escape are repaired with no model call", async () => {
        const inp = input(answer([testFile(GOOD_BODY.replace("deletePost()", "deletPost()")), contentPageFile(GET_PAGES_TEXT)]), []);
        const r = await repairAnswer(inp);
        assert.strictEqual(r.record.calls, 0);
        assert.deepStrictEqual(r.record.localFixes, ["invented-name: deletPost -> deletePost"]);
        assert.deepStrictEqual(r.check?.problems, []);
        const broken = answer([testFile(GOOD_BODY), contentPageFile(GET_PAGES_TEXT)]).replace("package tests;", "package tests; // it\\'s");
        const r2 = await repairAnswer(input(broken, []));
        assert.deepStrictEqual(r2.record.firstJsonFixes, ["\\' -> '"]);
        assert.strictEqual(r2.record.calls, 0);
    });
    test("a local rename that does another step is not used (rehearsal: clickContent -> clickNewContent)", async () => {
        const page = contentPageFile(GET_PAGES_TEXT + `\n  public void clickNewContent() { driver.findElement(By.linkText("New content")).click(); }`);
        const r = await repairAnswer(input(answer([testFile(GOOD_BODY.replace("clickContentLink()", "clickContent()")), page]), [], { budget: { maxCalls: 0, maxMinutes: 0 } }));
        assert.deepStrictEqual(r.record.localFixes, []);
        assert.ok(r.check?.problems.some((p) => p.kind === "missing-method"));
    });
    test("a refused local rename goes to the model (run 11: it was never sent, and the missing method spread)", async () => {
        const page = contentPageFile(GET_PAGES_TEXT + `\n  public void clickNewContent() { driver.findElement(By.linkText("New content")).click(); }`);
        const first = answer([testFile(GOOD_BODY.replace("clickContentLink()", "clickContent()")), page]);
        const inp = input(first, [answer([testFile(GOOD_BODY)])], { budget: { maxCalls: 1, maxMinutes: 0 } });
        const r = await repairAnswer(inp);
        assert.deepStrictEqual(r.record.refusedLocalFixes, ["invented-name: clickContent -> clickNewContent"]);
        assert.strictEqual(r.record.calls, 1);
        assert.ok(r.record.rounds[0].sent.includes("missing-method:ContentPage.clickContent/0"), r.record.rounds[0].sent.join());
        assert.match(inp.seen[0][3].content, /ContentPage\.clickContent \(0 parameters\), but nobody wrote this method/);
        assert.strictEqual(r.record.rounds[0].accepted, true);
    });
    test("a missing method and the missing steps at its place are one problem", () => {
        const files = [testFile(GOOD_BODY.replace("clickContentLink()", "openFirstPost()")), contentPageFile(GET_PAGES_TEXT)];
        const check = checkAnswer(baseProject(), ORIGINAL, files);
        const ds = diagnose(new Evidence(baseProject(), files, check, ROOT));
        const m = ds.find((x) => x.cause === "method-not-written");
        assert.ok(m, JSON.stringify(ds.map((d) => d.key)));
        const s = ds.find((x) => x.kind === "skipped-step");
        assert.strictEqual(s.route, "joined");
        assert.strictEqual(s.joinedInto, m.key);
        assert.deepStrictEqual(m.covers, [s.key]);
        assert.match(m.evidence.join("\n"), /Original test line 18: .*linkText\("Content"\)/);
        // run 13: never ask for one method that does all the missing steps (clickUsers = 3 steps spread to 4 later tests)
        assert.match(m.action, /write openFirstPost in ContentPage\. Each method does ONLY the one step its name says/);
    });
    test("a method that does a wanted step and more: the advice keeps the wanted step (run 13: 'remove the call' lost it)", () => {
        const page = contentPageFile(GET_PAGES_TEXT + `\n  public void openContent() { driver.findElement(By.linkText("Content")).click(); driver.findElement(By.id("a")).click(); driver.findElement(By.id("b")).click(); }`);
        const files = [testFile(GOOD_BODY.replace("clickContentLink()", "openContent()")), page];
        const ds = diagnose(new Evidence(baseProject(), files, checkAnswer(baseProject(), ORIGINAL, files), ROOT));
        const d = ds.filter((x) => x.cause === "method-does-too-much");
        assert.strictEqual(d.length, 2);
        assert.strictEqual(d[0].route, "local"); // clickContentLink() is in the same class: POMify changes the call
        assert.deepStrictEqual(d[0].swap, { line: 12, from: "openContent", to: "clickContentLink" });
        assert.strictEqual(d[1].route, "joined");
        const text = d[0].evidence.join("\n");
        assert.match(text, /Needed here: S5: click linkText:Content/);
        assert.match(text, /NOT in the original test here: click id:a[\s\S]*NOT in the original test here: click id:b/);
        assert.match(d[0].action, /call ContentPage\.clickContentLink\(\) at this line instead/);
    });
    test("a call of a method that does too much is changed to the right method without the model", async () => {
        const page = contentPageFile(GET_PAGES_TEXT + `\n  public void openContent() { driver.findElement(By.linkText("Content")).click(); driver.findElement(By.id("a")).click(); }`);
        const r = await repairAnswer(input(answer([testFile(GOOD_BODY.replace("clickContentLink()", "openContent()")), page]), []));
        assert.strictEqual(r.record.calls, 0);
        assert.deepStrictEqual(r.record.localFixes, ["method-does-too-much: openContent -> clickContentLink"]);
        assert.deepStrictEqual(r.check?.problems, []);
    });
    test("a call that does only invented steps is removed without the model", async () => {
        const body = GOOD_BODY.replace("contentPage.deletePost();", "contentPage.deletePost();\n    contentPage.clickOptionsSidebar();");
        const r = await repairAnswer(input(answer([testFile(body), contentPageFile(GET_PAGES_TEXT)]), []));
        assert.strictEqual(r.record.calls, 0);
        assert.deepStrictEqual(r.record.localFixes, ["invented-step: removed click id:jsoptionsSidebar"]);
        assert.deepStrictEqual(r.check?.problems, []);
        assert.ok(!r.data.files[0].content.includes("clickOptionsSidebar"));
        assert.ok(r.data.files[0].content.includes("deletePost();"));
    });
    test("after a refused repair the next request says why it was not used", async () => {
        const worse = answer([testFile("    contentPage.deletePost();")]);
        const inp = input(answer([testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)]), [worse]);
        await repairAnswer(inp);
        assert.doesNotMatch(inp.seen[0][3].content, /was NOT used/);
        assert.match(inp.seen[1][3].content, /last repair was NOT used[\s\S]*C1 is not done/);
    });
    test("an unreadable first answer gets one 'send valid JSON' call; budget 0 means no call", async () => {
        const good = answer([testFile(GOOD_BODY), contentPageFile(GET_PAGES_TEXT)]);
        const r = await repairAnswer(input("no json here", [good]));
        assert.strictEqual(r.record.calls, 1);
        assert.deepStrictEqual(r.record.rounds[0].sent, ["broken-json"]);
        assert.deepStrictEqual(r.check?.problems, []);
        const r0 = await repairAnswer(input("no json here", [good], { budget: { maxCalls: 0, maxMinutes: 0 } }));
        assert.strictEqual(r0.data, undefined);
        assert.ok(r0.record.firstError);
    });
    test("the time budget stops before a new call", async () => {
        let t = 0;
        const same = answer([testFile(NO_CONTENT_LINK), contentPageFile(GET_PAGES_TEXT)]);
        const inp = input(same, [same], { mode: "resend", budget: { maxCalls: 5, maxMinutes: 1 }, now: () => (t += 40_000) });
        const r = await repairAnswer(inp);
        assert.strictEqual(r.record.stopReason, "time budget used");
        assert.ok(r.record.calls < 5);
    });
});
//# sourceMappingURL=repair.test.js.map