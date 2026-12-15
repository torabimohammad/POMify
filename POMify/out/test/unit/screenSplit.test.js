// Unit tests for Direction 2, page boundaries: split Page Objects by screen after the answer.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import { Project } from "../../intent/index.js";
import { readClasses } from "../../intent/javaText.js";
import { methodScreen, rewriteCalls, splitByScreens, splitSafely, verifySplit } from "../../suite/screenSplit.js";
import { MENU } from "../../suite/suiteMap.js";
const PAGES = path.resolve("ws", "src", "test", "java", "pages");
const TESTS = path.resolve("ws", "src", "test", "java", "tests");
const page = (name, body) => ({
    file: path.join(PAGES, `${name}.java`),
    source: [
        "package pages;",
        "",
        "import org.openqa.selenium.By;",
        "import org.openqa.selenium.WebDriver;",
        "",
        `public class ${name} {`,
        "",
        "  private final WebDriver driver;",
        body,
        `  public ${name}(WebDriver driver) {`,
        "    this.driver = driver;",
        "  }",
        "",
        "}",
        "",
    ].join("\n"),
});
// methods go before the final "}" of the class
const withMethods = (f, methods) => ({ ...f, source: f.source.replace(/\n\}\n$/, `\n${methods}\n}\n`) });
const base = {
    file: path.join(TESTS, "BaseTest.java"),
    source: "package tests;\nimport org.openqa.selenium.WebDriver;\npublic class BaseTest { protected WebDriver driver; }\n",
};
const test1 = (body, imports = "import pages.UsersPage;") => ({
    file: path.join(TESTS, "AddUserTestPOMTest.java"),
    source: [
        "package tests;",
        "",
        imports,
        "import org.junit.jupiter.api.Test;",
        "import static org.junit.jupiter.api.Assertions.assertEquals;",
        "",
        "public class AddUserTestPOMTest extends BaseTest {",
        "  @Test",
        "  public void addUser() {",
        body,
        "  }",
        "}",
        "",
    ].join("\n"),
});
const screens = {
    screenOf: new Map([
        ["linkText:Users", MENU],
        ["id:newName", "linkText:Add user"],
        ["id:newMail", "linkText:Add user"],
        ["linkText:Add user", "linkText:Users"],
        ["id:userRow", "linkText:Users"],
        ["id:userCount", "linkText:Users"],
    ]),
    names: new Map([
        [MENU, "NavigationMenu"],
        ["linkText:Users", "UsersPage"],
        ["linkText:Add user", "AddUserPage"],
    ]),
};
const usersPage = withMethods(page("UsersPage", [
    '  private final By usersLink = By.linkText("Users");',
    '  private final By nameField = By.id("newName");',
    '  private final By row = By.id("userRow");',
    '  private final By count = By.id("userCount");',
].join("\n")), [
    "  public void goToUsers() {",
    "    driver.findElement(usersLink).click();",
    "  }",
    "",
    "  public void enterName(String name) {",
    "    driver.findElement(nameField).sendKeys(name);",
    "  }",
    "",
    "  public void openUser() {",
    "    driver.findElement(row).click();",
    "  }",
    "",
    "  public String getCount() {",
    "    return driver.findElement(count).getText();",
    "  }",
].join("\n"));
const body = [
    "    UsersPage usersPage = new UsersPage(driver);",
    "    usersPage.goToUsers();",
    "    usersPage.openUser();",
    '    usersPage.enterName("Bob");',
    '    assertEquals("1", usersPage.getCount());',
].join("\n");
function project(files) {
    const p = new Project();
    for (const f of files) {
        p.add(readClasses(f.source, f.file));
    }
    return p;
}
suite("screen split: one Page Object per screen, without the model", () => {
    test("methods move to the class of their screen, calls and imports in the test are rewritten", () => {
        const t = test1(body);
        const res = splitByScreens([usersPage], [t, base], screens);
        assert.deepStrictEqual(res.moves.map((m) => `${m.method}->${m.to}`).sort(), ["enterName/1->AddUserPage", "goToUsers/0->NavigationMenu"]);
        assert.deepStrictEqual(res.created.sort(), ["AddUserPage", "NavigationMenu"]);
        const add = res.files.find((f) => f.file.endsWith("AddUserPage.java")).source;
        assert.match(add, /^package pages;/);
        assert.match(add, /public class AddUserPage \{/);
        assert.match(add, /private final By nameField = By\.id\("newName"\);/);
        assert.match(add, /private final WebDriver driver;/);
        assert.match(add, /public AddUserPage\(WebDriver driver\)/);
        assert.ok(!/usersLink|userRow/.test(add));
        const users = res.files.find((f) => f.file.endsWith("UsersPage.java")).source;
        assert.ok(!/enterName|goToUsers|newName|usersLink/.test(users));
        assert.ok(/openUser/.test(users) && /getCount/.test(users));
        const test = res.files.find((f) => f.file === t.file).source;
        assert.match(test, /NavigationMenu navigationMenu = new NavigationMenu\(driver\);/);
        assert.match(test, /navigationMenu\.goToUsers\(\);/);
        assert.match(test, /addUserPage\.enterName\("Bob"\);/);
        assert.match(test, /usersPage\.openUser\(\);/);
        assert.match(test, /import pages\.AddUserPage;/);
        assert.match(test, /import pages\.NavigationMenu;/);
        // the test still does the same steps
        assert.deepStrictEqual(verifySplit(project([usersPage, t, base]), res, [t]), []);
    });
    test("the result is stable: a second split changes nothing", () => {
        const t = test1(body);
        const first = splitByScreens([usersPage], [t, base], screens);
        const get = (f) => first.files.find((x) => x.file === f.file) ?? f;
        const pages2 = [get(usersPage), ...first.files.filter((f) => f.file.startsWith(PAGES) && f.file !== usersPage.file)];
        const again = splitByScreens(pages2, [get(t), base], screens);
        assert.strictEqual(again.moves.length, 0);
        assert.strictEqual(again.files.length, 0);
    });
    test("a method that calls other methods of its class stays", () => {
        const p = withMethods(usersPage, [
            "  public void openAndName() {",
            "    openUser();",
            '    driver.findElement(nameField).sendKeys("x");',
            "  }",
        ].join("\n"));
        const res = splitByScreens([p], [], screens);
        assert.ok(!res.moves.some((m) => m.method === "openAndName/0"));
        assert.ok(res.skipped.some((s) => s.method === "openAndName/0" && /calls openUser/.test(s.reason)));
    });
    test("an element on several screens does not decide where a method goes", () => {
        assert.strictEqual(methodScreen(["id:newName"], screens.screenOf), "linkText:Add user");
        assert.strictEqual(methodScreen(["id:newName"], screens.screenOf, new Set(["id:newName"])), undefined);
        // menu links count only when the method uses nothing else
        assert.strictEqual(methodScreen(["linkText:Users", "id:userRow"], screens.screenOf), "linkText:Users");
        assert.strictEqual(methodScreen(["linkText:Users"], screens.screenOf), MENU);
    });
    test("an existing target reuses its own locator and the same method is merged", () => {
        const add = withMethods(page("AddUserPage", '  private final By userName = By.id("newName");'), [
            "  public void enterName(String name) {",
            "    driver.findElement(userName).sendKeys(name);",
            "  }",
        ].join("\n"));
        const t = test1(body, "import pages.AddUserPage;\nimport pages.UsersPage;");
        const res = splitByScreens([usersPage, add], [t, base], screens);
        const m = res.moves.find((x) => x.method === "enterName/1");
        assert.ok(m.merged && m.to === "AddUserPage");
        const users = res.files.find((f) => f.file === usersPage.file).source;
        assert.ok(!/enterName|newName/.test(users)); // the copy is gone
        assert.ok(!res.files.some((f) => f.file === add.file)); // the target itself did not change
        assert.deepStrictEqual(verifySplit(project([usersPage, add, t, base]), res, [t]), []);
    });
    test("a class without methods left is deleted with its declaration in the tests", () => {
        const old = withMethods(page("AddUserTestPage", '  private final By nameField = By.id("newName");'), [
            "  public void enterName(String name) {",
            "    driver.findElement(nameField).sendKeys(name);",
            "  }",
        ].join("\n"));
        const add = withMethods(page("AddUserPage", '  private final By mail = By.id("newMail");'), [
            "  public void enterMail(String m) {",
            "    driver.findElement(mail).sendKeys(m);",
            "  }",
        ].join("\n"));
        const t = test1(["    AddUserTestPage p = new AddUserTestPage(driver);", '    p.enterName("Bob");'].join("\n"), "import pages.AddUserTestPage;");
        const res = splitByScreens([old, add], [t], screens);
        assert.deepStrictEqual(res.deleted, [old.file]);
        const test = res.files.find((f) => f.file === t.file).source;
        assert.ok(!/AddUserTestPage/.test(test));
        assert.match(test, /import pages\.AddUserPage;/);
        assert.match(test, /addUserPage\.enterName\("Bob"\);/);
        assert.deepStrictEqual(verifySplit(project([old, add, t, base]), res, [t]), []);
    });
    test("two methods with the same locator move to an existing class: one field, and the imports come along", () => {
        const from = withMethods(page("UsersPage", "  private final By nameField = By.id(\"newName\");\n  private final By row = By.id(\"userRow\");"), [
            "  public void clearName() {",
            "    driver.findElement(nameField).clear();",
            "  }",
            "",
            "  public void pickName(String n) {",
            "    new Select(driver.findElement(nameField)).selectByVisibleText(n);",
            "  }",
            "",
            "  public void openUser() {",
            "    driver.findElement(row).click();",
            "  }",
        ].join("\n"));
        from.source = from.source.replace("import org.openqa.selenium.WebDriver;", "import org.openqa.selenium.WebDriver;\nimport org.openqa.selenium.support.ui.Select;");
        const add = withMethods(page("AddUserPage", "  private final By mail = By.id(\"newMail\");"), [
            "  public void enterMail(String m) {",
            "    driver.findElement(mail).sendKeys(m);",
            "  }",
        ].join("\n"));
        const res = splitByScreens([from, add], [], screens);
        const text = res.files.find((f) => f.file === add.file).source;
        assert.ok(/clearName/.test(text) && /pickName/.test(text));
        assert.strictEqual(text.match(/By nameField =/g).length, 1);
        assert.strictEqual(text.match(/import org\.openqa\.selenium\.support\.ui\.Select;/g).length, 1);
        assert.strictEqual(text.match(/import org\.openqa\.selenium\.By;/g).length, 1);
    });
    test("verifySplit reports a test whose steps would change", () => {
        const t = test1(body);
        const res = splitByScreens([usersPage], [t, base], screens);
        const f = res.files.find((x) => x.file.endsWith("AddUserPage.java"));
        f.source = f.source.replace('By.id("newName")', 'By.id("newMail")');
        assert.deepStrictEqual(verifySplit(project([usersPage, t, base]), res, [t]), ["AddUserTestPOMTest"]);
    });
    test("calls without a variable (new X(driver).m()) are rewritten too", () => {
        const src = 'class T { void t() { new UsersPage(driver).enterName("a", "b"); new UsersPage(driver).openUser(); } }';
        const out = rewriteCalls(src, new Map([["UsersPage", new Map([["enterName/2", "AddUserPage"]])]]));
        assert.match(out, /new AddUserPage\(driver\)\.enterName\("a", "b"\)/);
        assert.match(out, /new UsersPage\(driver\)\.openUser\(\)/);
    });
    test("only the move that changes a test is left out, the other moves stay", () => {
        // the test calls AddUserPage.getName(), which does not exist; moving getName there would change its steps
        const old = withMethods(page("UsersPage", "  private final By row = By.id(\"userRow\");\n  private final By link = By.linkText(\"Users\");\n  private final By name = By.id(\"newName\");"), [
            "  public void openUser() {",
            "    driver.findElement(row).click();",
            "  }",
            "",
            "  public void goToUsers() {",
            "    driver.findElement(link).click();",
            "  }",
            "",
            "  public void clickName() {",
            "    driver.findElement(name).click();",
            "  }",
        ].join("\n"));
        const add = withMethods(page("AddUserPage", "  private final By mail = By.id(\"newMail\");"), [
            "  public void enterMail(String m) {",
            "    driver.findElement(mail).sendKeys(m);",
            "  }",
        ].join("\n"));
        const t = test1([
            "    UsersPage usersPage = new UsersPage(driver);",
            "    AddUserPage addUserPage = new AddUserPage(driver);",
            "    usersPage.goToUsers();",
            "    addUserPage.clickName();",
            "    addUserPage.enterMail(\"a@b.c\");",
        ].join("\n"), "import pages.UsersPage;\nimport pages.AddUserPage;");
        const r = splitSafely(project([old, add, t, base]), [old, add], [t, base], screens);
        assert.deepStrictEqual(r.changedTests, ["AddUserTestPOMTest"]);
        assert.deepStrictEqual(r.undone.map((m) => `${m.from}.${m.method}`), ["UsersPage.clickName/0"]);
        assert.deepStrictEqual(r.res.moves.map((m) => `${m.from}.${m.method} -> ${m.to}`), ["UsersPage.goToUsers/0 -> NavigationMenu"]);
        assert.deepStrictEqual(verifySplit(project([old, add, t, base]), r.res, [t]), []);
    });
    test("a method that uses an inner class stays, and a new class does not get a copy of the inner class", () => {
        const old = withMethods(page("UsersPage", "  private final By row = By.id(\"userRow\");\n  private final By name = By.id(\"newName\");"), [
            "  public void openUser() {",
            "    driver.findElement(row).click();",
            "  }",
            "",
            "  public void enterName(String n) {",
            "    driver.findElement(name).sendKeys(n);",
            "  }",
            "",
            "  public Row readName() {",
            "    return new Row(driver.findElement(name).getText());",
            "  }",
            "",
            "  public static class Row {",
            "    private final String text;",
            "",
            "    public Row(String text) {",
            "      this.text = text;",
            "    }",
            "  }",
        ].join("\n"));
        const res = splitByScreens([old], [], { ...screens, names: new Map(screens.names) });
        assert.ok(res.skipped.some((s) => s.method === "readName/0" && /inner class Row/.test(s.reason)));
        const add = res.files.find((f) => f.file.endsWith("AddUserPage.java")).source;
        assert.ok(/enterName/.test(add) && !/Row/.test(add));
        assert.match(res.files.find((f) => f.file === old.file).source, /static class Row/);
    });
});
//# sourceMappingURL=screenSplit.test.js.map