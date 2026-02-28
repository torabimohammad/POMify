// src/test/javaAstSandbox.ts
import * as fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { parseJavaUnit, cstOutline, parseJavaCst } from "../parser/javaAst.js";
// Simuliamo __filename e __dirname in ambiente ESM
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
async function main() {
    // Percorso alla fixture
    const samplePath = path.resolve(path.join(__dirname, "..", "..", "fixtures", "SamplePage.java"));
    console.log("Sample path:", samplePath);
    const code = await fs.readFile(samplePath, "utf8");
    // Debug CST (se ti serve ancora)
    const cst = parseJavaCst(code);
    console.log(cstOutline(cst, 3));
    // Ora usa il nostro AST semplificato
    const unit = parseJavaUnit(code, samplePath);
    console.log("\n=== ParsedUnit ===");
    console.dir(unit, { depth: null });
}
main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
//# sourceMappingURL=javaAstSandbox.js.map