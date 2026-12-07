// Unit tests for the test-meaning check (Direction 1).
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project, checkIntent, extractIntent, buildIntentContract } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { parseExpr } from "../../intent/expr.js";
const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(here, "..", "..", "..", "fixtures", "intent");
function projectFrom(...dirs) {
    const p = new Project();
    for (const d of dirs) {
        for (const f of readdirSync(path.join(FIX, d))) {
            if (f.endsWith(".java")) {
                p.add(readClasses(readFileSync(path.join(FIX, d, f), "utf8"), f));
            }
        }
    }
    return p;
}
const ORIGINAL = () => readFileSync(path.join(FIX, "base", "AddUserTest.java"), "utf8");
const GOOD_TEST = () => readFileSync(path.join(FIX, "qwen14b", "AddUserTestPOMTest.java"), "utf8");
suite("intent: expression parser", () => {
    test("parses a Selenium chain", () => {
        const e = parseExpr(`driver.findElement(By.id("x")).sendKeys("a")`);
        assert.strictEqual(e.t, "call");
    });
    test("never throws on strange text", () => {
        assert.strictEqual(parseExpr("}}} (((").t, "raw");
    });
});
suite("intent: real model outputs (AddUserTest)", () => {
    test("qwen 14B output keeps the meaning", () => {
        const r = checkIntent(projectFrom("base", "qwen14b"), ORIGINAL(), GOOD_TEST());
        assert.strictEqual(r.verdict, "preserved", JSON.stringify(r.issues, null, 2));
        assert.strictEqual(r.counts.originalSteps, 12);
        assert.strictEqual(r.counts.originalChecks, 1);
        // the row 2 check through getRow(1).getUsername() is the same check
        const c1 = r.stepMap.find((s) => s.id === "C1");
        assert.strictEqual(c1.status, "kept");
        // role value moved into the Page Object -> info only
        assert.ok(r.issues.some((i) => i.code === "data-in-page-object" && i.severity === "info"));
        // step map points to Page Object methods
        const s7 = r.stepMap.find((s) => s.id === "S7");
        assert.deepStrictEqual(s7.generated?.via, ["UsersPage.addUser"]);
    });
    test("qwen 7B output: missing setup, changed password, weaker check", () => {
        const gen = readFileSync(path.join(FIX, "qwen7b", "AddUserTestJavaPOMTest.java"), "utf8");
        const r = checkIntent(projectFrom("base", "qwen7b"), ORIGINAL(), gen);
        assert.strictEqual(r.verdict, "violated");
        const codes = r.issues.filter((i) => i.severity === "violation").map((i) => `${i.step}:${i.code}`).sort();
        assert.deepStrictEqual(codes, ["C1:weakened", "S1:missing", "S3:valueChanged"]);
    });
});
suite("intent: hand-made changes to the good output", () => {
    const variant = (from, to) => {
        const src = GOOD_TEST();
        assert.ok(src.includes(from), `fixture must contain: ${from}`);
        return checkIntent(projectFrom("base", "qwen14b"), ORIGINAL(), src.replace(from, to));
    };
    test("removed assertion is a violation", () => {
        const r = variant(`assertEquals("usertest", usersPage.getRow(1).getUsername());`, "");
        assert.strictEqual(r.verdict, "violated");
        assert.ok(r.issues.some((i) => i.step === "C1" && i.code === "missing"));
    });
    test("changed expected value is a violation", () => {
        const r = variant(`assertEquals("usertest", usersPage`, `assertEquals("other", usersPage`);
        assert.ok(r.issues.some((i) => i.step === "C1" && i.code === "expectedChanged"));
    });
    test("equals -> contains is weaker", () => {
        const r = variant(`assertEquals("usertest", usersPage.getRow(1).getUsername());`, `assertTrue(usersPage.getRow(1).getUsername().contains("usertest"));`);
        assert.ok(r.issues.some((i) => i.step === "C1" && i.code === "weakened"));
    });
    test("checking a different row is reported", () => {
        const r = variant(`getRow(1)`, `getRow(0)`);
        assert.ok(r.issues.some((i) => i.step === "C1" && i.code === "observationChanged"));
        assert.strictEqual(r.verdict, "review");
    });
    test("changed test data is a violation", () => {
        const r = variant(`"user@test.com"`, `"other@test.com"`);
        assert.ok(r.issues.some((i) => i.step === "S10" && i.code === "valueChanged"));
    });
    test("click on another locator is a warning, not a violation", () => {
        // the locator lives in the Page Object, so change it there
        const p = projectFrom("base", "qwen14b");
        const users = readFileSync(path.join(FIX, "qwen14b", "UsersPage.java"), "utf8").replace(`By.linkText("Users")`, `By.cssSelector("a.users")`);
        for (const c of readClasses(users, "UsersPage.java")) {
            p.classes.set(c.name, c);
        }
        const r = checkIntent(p, ORIGINAL(), GOOD_TEST());
        assert.strictEqual(r.verdict, "review");
        assert.ok(r.issues.some((i) => i.step === "S5" && i.code === "locatorChanged" && i.severity === "warning"));
    });
    test("Java words inside string constants are kept", () => {
        const [c] = readClasses(`class S { public static final String vis = "public"; }`, "S.java");
        assert.strictEqual(c.fields[0].initializer, `"public"`);
    });
    test("an output that is just the original test is not 'kept'", () => {
        const r = checkIntent(projectFrom("base"), ORIGINAL(), ORIGINAL().replace("class AddUserTest", "class AddUserTestPOMTest"));
        assert.strictEqual(r.verdict, "review");
        assert.ok(r.issues.some((i) => i.code === "not-refactored"));
    });
    test("calling a method that does not exist is reported", () => {
        const r = variant(`usersPage.navigateToUsersPage();`, `usersPage.openUsers();`);
        assert.ok(r.issues.some((i) => i.code === "unresolved-call"));
        assert.ok(r.issues.some((i) => i.step === "S5" && i.code === "missing"));
    });
});
suite("intent: other code styles", () => {
    test("PageFactory @FindBy fields and JUnit 4 message argument", () => {
        const p = projectFrom("base");
        p.add(readClasses(`
      package pages;
      public class Login {
        @FindBy(id = "jsusername") private WebElement user;
        @FindBy(how = How.ID, using = "jspassword") private WebElement pass;
        @FindBy(xpath = "//*[@id=\\"x\\"]/a") private WebElement link;
        public Login(WebDriver driver) { PageFactory.initElements(driver, this); }
        public void as(String u, String pw) { user.sendKeys(u); pass.sendKeys(pw); }
        public String linkText() { return link.getText(); }
      }`, "Login.java"));
        const original = `
      import static org.junit.Assert.assertEquals;
      import org.junit.Test;
      public class T extends BaseTest {
        @Test public void t() {
          driver.findElement(By.id("jsusername")).sendKeys(username);
          driver.findElement(By.id("jspassword")).sendKeys(password);
          assertEquals("msg", "Home", driver.findElement(By.xpath("//*[@id='x']/a")).getText());
        }
      }`;
        const generated = `
      import static org.junit.Assert.assertEquals;
      import org.junit.Test;
      public class TPOM extends BaseTest {
        @Test public void t() {
          Login l = new Login(driver);
          l.as(username, password);
          assertEquals("msg", "Home", l.linkText());
        }
      }`;
        const r = checkIntent(p, original, generated);
        assert.strictEqual(r.verdict, "preserved", JSON.stringify(r.issues, null, 2));
    });
    test("String.format locators are filled in", () => {
        const p = projectFrom("base");
        p.add(readClasses(`
      public class Rows {
        private WebDriver driver;
        public Rows(WebDriver driver) { this.driver = driver; }
        public void openRow(int row) { driver.findElement(By.xpath(String.format("//table/tbody/tr[%d]/td[3]/a", row))).click(); }
      }`, "Rows.java"));
        const original = `
      public class T extends BaseTest {
        @Test public void t() { driver.findElement(By.xpath("//table/tbody/tr[3]/td[3]/a")).click(); }
      }`;
        const generated = `
      public class TPOM extends BaseTest {
        @Test public void t() { new Rows(driver).openRow(3); }
      }`;
        const r = checkIntent(p, original, generated);
        assert.strictEqual(r.verdict, "preserved", JSON.stringify(r.issues, null, 2));
    });
    test("contract lists steps, checks and values", () => {
        const t = extractIntent(projectFrom("base"), ORIGINAL());
        const c = buildIntentContract(t);
        assert.ok(c.includes("INTENT_CONTRACT"));
        assert.ok(c.includes("extends BaseTest"));
        assert.ok(c.includes(`C1. assertEquals`));
        assert.ok(c.includes(`"user@test.com"`));
        assert.ok(c.includes("Keep the direction of every check"));
        assert.ok(c.includes("Keep fixed positions"));
    });
    test("real 14B output: negated Page Object method flips the check (DeletePostTest)", () => {
        // isPostDeleted() returns !contains(...), the test still uses assertFalse -> the check is reversed.
        const dir = path.join(FIX, "inverted");
        const original = readFileSync(path.join(dir, "DeletePostTest.java.txt"), "utf8");
        const generated = readFileSync(path.join(dir, "DeletePostTestPOMTest.java"), "utf8");
        const r = checkIntent(projectFrom("base", "inverted"), original, generated);
        assert.strictEqual(r.verdict, "violated");
        assert.ok(r.issues.some((i) => i.code === "weakened" && /opposite/.test(i.message)), JSON.stringify(r.issues, null, 2));
        // the same output with the negation removed keeps the meaning
        const page = readFileSync(path.join(dir, "ContentPage.java"), "utf8").replace("return !pagesTable", "return pagesTable");
        const p = projectFrom("base");
        p.add(readClasses(page, "ContentPage.java"));
        p.add(readClasses(readFileSync(path.join(dir, "LoginPage.java"), "utf8"), "LoginPage.java"));
        const fixed = checkIntent(p, original, generated);
        assert.notStrictEqual(fixed.verdict, "violated", JSON.stringify(fixed.issues, null, 2));
    });
});
//# sourceMappingURL=intent.test.js.map