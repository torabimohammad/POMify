import * as assert from "assert";
import { normalizeName, jaroWinkler, getJavaClassName, getJavaPackage, findCanonicalTarget, } from "../materializer/canonical.js";
suite("canonical.ts", () => {
    test("normalizeName rimuove suffissi Page/PO/View/Screen e caratteri non alfanumerici", () => {
        assert.strictEqual(normalizeName("LoginPage"), "login");
        assert.strictEqual(normalizeName("UserViewPO"), "userview");
        assert.strictEqual(normalizeName("Check-out Screen"), "checkout");
    });
    test("jaroWinkler è 1 per stringhe identiche e più alto per stringhe simili che per quelle diverse", () => {
        const exact = jaroWinkler("login", "login");
        const similar = jaroWinkler("login", "logon");
        const different = jaroWinkler("login", "search");
        assert.ok(exact <= 1 + 1e-9 && exact >= 1 - 1e-9, "exact dovrebbe essere ~1");
        assert.ok(similar < 1, "similar non dovrebbe essere 1");
        assert.ok(similar > different, "similar dovrebbe essere > different");
    });
    test("getJavaClassName e getJavaPackage estraggono nome classe e package", () => {
        const java = `
      package com.example.pages;

      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        assert.strictEqual(getJavaClassName(java), "LoginPage");
        assert.strictEqual(getJavaPackage(java), "com.example.pages");
    });
    test("findCanonicalTarget torna reuse quando c'è una classe molto simile nell'indice", () => {
        const poIndex = {
            classes: {
                LoginPage: {
                    fqn: "com.example.pages.LoginPage",
                    className: "LoginPage",
                    filePath: "src/test/java/pages/LoginPage.java",
                    methods: [
                        {
                            name: "clickLogin",
                            signature: "clickLogin/0",
                            hash: "dummy",
                        },
                    ],
                    locatorNames: ["loginButton"],
                },
            },
        };
        const generated = `
      package com.example.pages;

      public class LoginPage {
          private By loginButton;

          public void clickLogin() {}
      }
    `;
        const decision = findCanonicalTarget("pages/LoginPage.java", generated, poIndex, 0.5 // soglia bassa così anche se non combacia tutto, dovrebbe riusare
        );
        assert.strictEqual(decision.action, "reuse");
        if (decision.action === "reuse") {
            assert.strictEqual(decision.targetPath.replace(/\\/g, "/"), "src/test/java/pages/LoginPage.java");
            assert.strictEqual(decision.targetClass, "LoginPage");
            assert.ok(decision.score >= 0.5);
        }
    });
    test("findCanonicalTarget torna new quando non c'è nessuna classe simile nell'indice", () => {
        const poIndex = {
            classes: {
                SearchPage: {
                    fqn: "com.example.pages.SearchPage",
                    className: "SearchPage",
                    filePath: "src/test/java/pages/SearchPage.java",
                    methods: [],
                    locatorNames: [],
                },
            },
        };
        const generated = `
      package com.example.pages;

      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        const decision = findCanonicalTarget("pages/LoginPage.java", generated, poIndex, 0.9 // soglia alta così un nome diverso non passa
        );
        assert.strictEqual(decision.action, "new");
    });
});
//# sourceMappingURL=canonical.test.js.map