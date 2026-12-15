// Unit tests for Direction 2, shared components: the suite map (from the original tests)
// and the "copied-element" suite problem.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { readFileSync, readdirSync } from "fs";
import { fileURLToPath } from "url";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { buildSuiteMap, formatSuiteMap, MENU, originalTestSteps, screenKey, START } from "../../suite/suiteMap.js";
import { checkAnswer, copiedElements, ownLocators } from "../../suite/suiteCheck.js";
import { formatPage, summarizePage } from "../../suite/pageContext.js";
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
const login = [
    { act: "type", loc: "id:user" },
    { act: "type", loc: "id:pass" },
    { act: "click", loc: "name:save" },
];
const click = (loc) => ({ act: "click", loc });
const type = (loc) => ({ act: "type", loc });
const read = (loc) => ({ act: "read", loc });
suite("suite map: shared elements and screens from the original tests", () => {
    const tests = [
        { name: "AddUser", steps: [...login, click("linkText:Users"), click("id:addUser"), type("id:newName"), click("id:saveBtn"), read("id:table")] },
        { name: "DeleteUser", steps: [...login, click("linkText:Users"), click("id:row2"), click("id:delete"), read("id:table")] },
        { name: "AddCategory", steps: [...login, click("linkText:Categories"), click("id:addCat"), type("id:catName"), click("id:saveBtn")] },
        { name: "DeleteCategory", steps: [...login, click("linkText:Categories"), click("id:catRow"), click("id:catDelete")] },
        { name: "ChangeFooter", steps: [...login, click("linkText:General"), type("id:footer"), click("id:saveBtn"), read("id:footer")] },
        { name: "ChangeTitle", steps: [...login, click("linkText:General"), type("id:title"), click("id:saveBtn"), read("id:title")] },
    ];
    test("elements used by 3 or more of 6 tests are shared (login form, Save button)", () => {
        const m = buildSuiteMap(tests);
        const shared = m.shared.map((s) => `${s.loc}=${s.tests}`);
        assert.deepStrictEqual(shared, ["id:pass=6", "id:user=6", "name:save=6", "id:saveBtn=4"]);
        assert.deepStrictEqual(m.shared.find((s) => s.loc === "id:user").uses, ["type"]);
    });
    test("links clicked on the first page after login are the shared menu (even if only 2 tests use them)", () => {
        const m = buildSuiteMap(tests);
        assert.ok(!m.shared.some((s) => s.loc === "linkText:Users"));
        for (const l of ["linkText:Users", "linkText:Categories", "linkText:General"]) {
            assert.strictEqual(m.screenOf.get(l), MENU);
        }
        assert.strictEqual(m.screens[0].name, "NavigationMenu");
        assert.deepStrictEqual(m.screens.find((s) => s.key === START).elements, ["id:user", "id:pass", "name:save"]);
        assert.strictEqual(m.screens.find((s) => s.key === START).name, "LoginPage");
    });
    test("a click on a link opens a new screen, named after the link; buttons do not", () => {
        const m = buildSuiteMap(tests);
        const users = m.screens.find((s) => s.key === "linkText:Users");
        const cats = m.screens.find((s) => s.key === "linkText:Categories");
        assert.strictEqual(users.name, "UsersPage");
        assert.ok(users.elements.includes("id:addUser") && users.elements.includes("id:row2") && users.elements.includes("id:newName"));
        assert.ok(cats.elements.includes("id:catName") && !cats.elements.includes("id:addUser"));
    });
    test("a link in a table row opens the detail page of the screen where it is clicked", () => {
        const row = "xpath://table/tbody/tr[2]/td[1]/a";
        const t2 = [
            ...tests,
            { name: "EditUser", steps: [...login, click("linkText:Users"), click(row), type("id:email"), click("id:saveBtn")] },
            { name: "EditUser2", steps: [...login, click("linkText:Users"), click(row), type("id:email")] },
        ];
        const m = buildSuiteMap(t2);
        assert.strictEqual(m.screenOf.get(row), "linkText:Users"); // the link itself is on the users list
        const key = screenKey(row);
        assert.strictEqual(key, "xpath://table/tbody/tr/td[1]/a"); // rows of one table open the same kind of screen
        assert.strictEqual(m.screens.find((s) => s.key === key).name, "UsersDetailPage");
        assert.strictEqual(m.screenOf.get("id:email"), key);
    });
    test("an element used on two screens is marked as multi (it does not decide a screen)", () => {
        const m = buildSuiteMap(tests);
        assert.ok(m.multi.has("id:saveBtn")); // the same Save button on users, categories and settings
        assert.ok(!m.multi.has("id:newName") && !m.multi.has("linkText:Users"));
    });
    test("a field read after Save stays in the screen where it is typed", () => {
        const m = buildSuiteMap(tests);
        assert.strictEqual(m.screenOf.get("id:footer"), "linkText:General");
        assert.strictEqual(m.screens.find((s) => s.key === "linkText:General").name, "GeneralPage");
    });
    test("fewer than 3 tests: no map, no prompt text", () => {
        const m = buildSuiteMap(tests.slice(0, 2));
        assert.strictEqual(m.shared.length, 0);
        assert.strictEqual(formatSuiteMap(m), "");
    });
    test("prompt text lists the shared elements and the rules", () => {
        const text = formatSuiteMap(buildSuiteMap(tests));
        assert.match(text, /SUITE_MAP \(made from all 6 original tests/);
        assert.match(text, /id:saveBtn — click, 4 tests/);
        assert.match(text, /SHARED COMPONENT/);
        assert.match(text, /NavigationMenu \(shared menu component/);
        assert.match(text, /UsersPage \(opened by click linkText:Users, 2 tests\)/);
    });
    test("only original tests are read, generated tests (calling Page Objects) are skipped", () => {
        const p = baseProject();
        const generated = [
            "package tests;",
            "import pages.LoginPage;",
            "import org.junit.jupiter.api.Test;",
            "public class DeletePostTestPOMTest extends BaseTest {",
            "  @Test public void t() { new LoginPage(driver).login(username, password); }",
            "}",
        ].join("\n");
        p.add(readClasses(generated, path.join(ROOT, "DeletePostTestPOMTest.java")));
        const steps = originalTestSteps(p, PAGES);
        assert.deepStrictEqual(steps.map((s) => s.name), ["DeletePostTest"]);
        assert.ok(steps[0].steps.some((s) => s.act === "click" && s.loc === "linkText:Content"));
    });
});
suite("suite check: copied elements", () => {
    const testSource = [
        "package tests;",
        "import pages.LoginPage;",
        "import pages.SettingsPage;",
        "import org.junit.jupiter.api.Test;",
        "public class DeletePostTestPOMTest extends BaseTest {",
        "  @Test public void t() { new LoginPage(driver).login(username, password); new SettingsPage(driver).typeUser(\"x\"); }",
        "}",
    ].join("\n");
    const settings = (extra = "") => [
        "package pages;",
        "import org.openqa.selenium.*;",
        "public class SettingsPage {",
        "  private WebDriver driver;",
        "  private final By userField = By.id(\"jsusername\");",
        extra,
        "  public SettingsPage(WebDriver driver) { this.driver = driver; }",
        "  public void typeUser(String u) { driver.findElement(userField).sendKeys(u); }",
        "}",
    ].join("\n");
    test("locators are read with their field names (also inline ones)", () => {
        const l = ownLocators("class A { By a = By.id(\"x\"); void m() { driver.findElement(By.xpath(\"//*[@id=\\\"y\\\"]/a\")).click(); } }");
        assert.strictEqual(l.get("id:x"), "a");
        assert.strictEqual(l.get("xpath://*[@id='y']/a"), "");
    });
    test("a new class that copies a locator of an existing Page Object is reported", () => {
        const ps = copiedElements(baseProject(), [{ path: "src/test/java/pages/SettingsPage.java", content: settings() }]);
        assert.strictEqual(ps.length, 1);
        assert.strictEqual(ps[0].kind, "copied-element");
        assert.match(ps[0].message, /SettingsPage adds the locator id:jsusername \(field userField\), but this element is already in LoginPage\.usernameLocator/);
    });
    test("the same new locator in two answer classes is reported once", () => {
        const other = settings().replace(/SettingsPage/g, "ProfilePage").replace("jsusername", "jsnickname");
        const ps = copiedElements(baseProject(), [
            { path: "a/SettingsPage.java", content: settings("  private final By nick = By.id(\"jsnickname\");") },
            { path: "a/ProfilePage.java", content: other },
        ]);
        assert.ok(ps.some((p) => /id:jsnickname is defined in SettingsPage and ProfilePage/.test(p.message)));
    });
    test("adding a method to the class that already has the element is not a copy", () => {
        const login = readFileSync(path.join(PAGES, "LoginPage.java"), "utf8").replace(/}\s*$/, "  public void clickSave() { driver.findElement(By.name(\"save\")).click(); }\n}\n");
        assert.strictEqual(copiedElements(baseProject(), [{ path: "pages/LoginPage.java", content: login }]).length, 0);
    });
    test("checkAnswer reports copies only with the option on, and after the meaning problems", () => {
        const files = [
            { path: "src/test/java/tests/DeletePostTestPOMTest.java", content: testSource },
            { path: "src/test/java/pages/SettingsPage.java", content: settings() },
        ];
        const off = checkAnswer(baseProject(), ORIGINAL, files);
        assert.ok(!off.problems.some((p) => p.kind === "copied-element"));
        const on = checkAnswer(baseProject(), ORIGINAL, files, { copies: true });
        const kinds = on.problems.map((p) => p.kind);
        assert.ok(kinds.includes("copied-element"));
        assert.strictEqual(kinds[kinds.length - 1], "copied-element");
        assert.ok(kinds.indexOf("skipped-step") < kinds.indexOf("copied-element"));
    });
});
suite("page context: base class of a Page Object", () => {
    test("a Page Object that extends a component shows it", () => {
        const p = baseProject();
        const src = [
            "package pages;",
            "import org.openqa.selenium.*;",
            "public class AdminMenu { protected WebDriver driver; public AdminMenu(WebDriver d) { driver = d; }",
            "  public void openContent() { driver.findElement(By.linkText(\"Content\")).click(); } }",
        ].join("\n");
        const users = [
            "package pages;",
            "import org.openqa.selenium.*;",
            "public class UsersPage extends AdminMenu { public UsersPage(WebDriver d) { super(d); }",
            "  public void addUser() { driver.findElement(By.id(\"add\")).click(); } }",
        ].join("\n");
        p.add(readClasses(src, path.join(PAGES, "AdminMenu.java")));
        p.add(readClasses(users, path.join(PAGES, "UsersPage.java")));
        const s = summarizePage(p, "UsersPage", ROOT);
        assert.match(formatPage(s)[0], /^pages\.UsersPage extends AdminMenu \(/);
    });
});
//# sourceMappingURL=suiteMap.test.js.map