// Unit tests: the original test is never changed by materialization.
// Run: npm run test:unit
import * as assert from "assert";
import * as path from "path";
import * as os from "os";
import { promises as fsp } from "fs";
import { materializeGeneratedFiles, renameJavaClass } from "../../materializer/index.js";
const ORIGINAL = `package tests;

import org.junit.jupiter.api.Test;

public class ChangeLanguageTest extends BaseTest {
  @Test
  public void changeLanguage() {
    driver.get("x");
  }
}
`;
const GENERATED = `package tests;

import org.junit.jupiter.api.Test;
import pages.LoginPage;

public class ChangeLanguageTest extends BaseTest {
  @Test
  public void changeLanguage() {
    new LoginPage(driver).login(username, password);
  }
}
`;
async function setup() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), "pomify-"));
    const out = path.join(root, "src", "test", "java");
    const input = path.join(out, "tests", "ChangeLanguageTest.java");
    await fsp.mkdir(path.dirname(input), { recursive: true });
    await fsp.writeFile(input, ORIGINAL, "utf8");
    return { root, out, input };
}
suite("materializer: original test is protected", () => {
    test("same class name as the input -> renamed to <Name>POMTest, original unchanged", async () => {
        const { out, input } = await setup();
        const summary = await materializeGeneratedFiles({ files: [{ path: "src/test/java/tests/ChangeLanguageTest.java", content: GENERATED }] }, { outAbsPages: out, outAbsTests: out, protectedFiles: [input], inputClassName: "ChangeLanguageTest" });
        assert.strictEqual(await fsp.readFile(input, "utf8"), ORIGINAL);
        const created = path.join(out, "tests", "ChangeLanguageTestPOMTest.java");
        const text = await fsp.readFile(created, "utf8");
        assert.ok(/class ChangeLanguageTestPOMTest extends BaseTest/.test(text));
        assert.strictEqual(summary.reports?.[0].action, "created");
    });
    test("file name follows the public class name", async () => {
        const { out, input } = await setup();
        await materializeGeneratedFiles({ files: [{ path: "tests/AddUserTest.javaPOMTest.java", content: GENERATED.replace("class ChangeLanguageTest", "class AddUserTestPOMTest") }] }, { outAbsPages: out, outAbsTests: out, protectedFiles: [input], inputClassName: "ChangeLanguageTest" });
        await fsp.access(path.join(out, "tests", "AddUserTestPOMTest.java"));
    });
    test("a write into the input file is refused (safety net)", async () => {
        const { out, input } = await setup();
        // no inputClassName: the rename does not happen, so the protection must stop it
        const summary = await materializeGeneratedFiles({ files: [{ path: "tests/ChangeLanguageTest.java", content: GENERATED }] }, { outAbsPages: out, outAbsTests: out, protectedFiles: [input] });
        assert.strictEqual(await fsp.readFile(input, "utf8"), ORIGINAL);
        assert.strictEqual(summary.reports?.[0].action, "skipped");
        assert.strictEqual(summary.reports?.[0].reason, "protected_input_file");
    });
    test("renameJavaClass renames declaration and constructors only", () => {
        const src = "public class A { public A(int x) {} void f() { A a = null; } }";
        assert.strictEqual(renameJavaClass(src, "A", "B"), "public class B { public B(int x) {} void f() { A a = null; } }");
    });
});
//# sourceMappingURL=materializer.test.js.map