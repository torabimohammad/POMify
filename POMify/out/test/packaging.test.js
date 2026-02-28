import * as assert from "assert";
import { normalizePackageLine, withPackage, } from "../materializer/packaging.js";
suite("packaging.ts", () => {
    test("normalizePackageLine aggiunge la riga package se assente", () => {
        const content = `
      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        const result = normalizePackageLine(content, "com.example.pages");
        // Deve iniziare con il package nuovo
        assert.ok(result.trimStart().startsWith("package com.example.pages;"));
        assert.ok(result.includes("public class LoginPage"));
    });
    test("normalizePackageLine sostituisce una riga package esistente", () => {
        const content = `
      package old.pkg;

      public class LoginPage {
          public void clickLogin() {}
      }
    `;
        const result = normalizePackageLine(content, "com.example.pages");
        // La vecchia riga deve sparire
        assert.ok(!result.includes("package old.pkg;"));
        // E deve esserci solo il nuovo package
        assert.ok(result.includes("package com.example.pages;"));
        assert.ok(result.includes("public class LoginPage"));
    });
    test("withPackage non modifica un file che ha già un package", () => {
        const content = `
      package old.pkg;

      public class LoginPage {}
    `;
        const result = withPackage(content, "com.example.pages");
        assert.strictEqual(result, content);
    });
    test("withPackage aggiunge il package se manca", () => {
        const content = `
      public class LoginPage {}
    `;
        const result = withPackage(content, "com.example.pages");
        assert.ok(result.trimStart().startsWith("package com.example.pages;"));
        assert.ok(result.includes("public class LoginPage"));
    });
});
//# sourceMappingURL=packaging.test.js.map