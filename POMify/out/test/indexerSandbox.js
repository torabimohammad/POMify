// src/test/indexerSandbox.ts
import path from "path";
import { fileURLToPath } from "url";
import { buildPOIndex } from "../indexer.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
async function main() {
    // Come root usiamo la cartella fixtures,
    // dove c'è SamplePage.java
    const root = path.resolve(path.join(__dirname, "..", "..", "fixtures"));
    console.log("Root:", root);
    const idx = await buildPOIndex([root]);
    console.log("\n=== PO_Index ===");
    console.dir(idx, { depth: null });
}
main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
//# sourceMappingURL=indexerSandbox.js.map