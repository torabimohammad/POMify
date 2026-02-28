import * as assert from "assert";
import { cleanRelativePath, computeRelPath, deriveFilenameFromClass, } from "../materializer/pathing.js";
suite("pathing.ts", () => {
    test("cleanRelativePath rimuove src/main|test/java e prefissi pages/tests", () => {
        const input = "src/test/java/pages/LoginPage.java";
        const result = cleanRelativePath(input);
        assert.strictEqual(result, "LoginPage.java");
    });
    test("cleanRelativePath rimuove anche un generico prefisso src/", () => {
        const input = "./src/main/java/tests/MyTest.java";
        const result = cleanRelativePath(input);
        assert.strictEqual(result, "MyTest.java");
    });
    test("deriveFilenameFromClass usa il nome della classe", () => {
        const java = `
      package com.example.pages;

      public class FooBarPage {
          public void clickSomething() {}
      }
    `;
        const fileName = deriveFilenameFromClass(java);
        assert.strictEqual(fileName, "FooBarPage.java");
    });
    test("deriveFilenameFromClass fallback genera qualcosa che finisce con .java", () => {
        const java = `
      // file senza class keyword
      // usato solo per verificare il fallback
    `;
        const fileName = deriveFilenameFromClass(java);
        assert.ok(fileName.endsWith(".java"));
        assert.ok(fileName.startsWith("Generated"));
    });
    test("computeRelPath usa il package per costruire il percorso", () => {
        const cleanedPath = "LoginPage.java";
        const contentWithPkg = `
      package com.example.pages;

      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        const rel = computeRelPath(cleanedPath, contentWithPkg);
        // com/example/pages/LoginPage.java
        assert.strictEqual(rel.replace(/\\/g, "/"), "com/example/pages/LoginPage.java");
    });
    test("computeRelPath usa solo il filename se non c'è package", () => {
        const cleanedPath = "LoginPage.java";
        const contentWithoutPkg = `
      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        const rel = computeRelPath(cleanedPath, contentWithoutPkg);
        assert.strictEqual(rel, "LoginPage.java");
    });
    test("computeRelPath usa deriveFilenameFromClass se cleanedPath è vuoto", () => {
        const cleanedPath = "";
        const contentWithPkg = `
      package com.example.tests;

      public class MyFancyTest {
          public void testStuff() {}
      }
    `;
        const rel = computeRelPath(cleanedPath, contentWithPkg);
        assert.strictEqual(rel.replace(/\\/g, "/"), "com/example/tests/MyFancyTest.java");
    });
});
//# sourceMappingURL=pathing.test.js.map