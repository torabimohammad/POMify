// src/test/mergeSandbox.ts
import { promises as fsp } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { mergeJavaNonDestructive } from "../materializer/mergeJava.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
async function main() {
    const existingPath = path.resolve(__dirname, "..", "..", "fixtures", "ExistingPage.java");
    const incomingPath = path.resolve(__dirname, "..", "..", "fixtures", "IncomingPage.java");
    const existing = await fsp.readFile(existingPath, "utf8");
    const incoming = await fsp.readFile(incomingPath, "utf8");
    const { merged, report } = mergeJavaNonDestructive(existing, incoming);
    console.log(report);
    console.log("=== MERGED ===");
    console.log(merged);
}
main().catch(console.error);
//# sourceMappingURL=mergeSandbox.js.map