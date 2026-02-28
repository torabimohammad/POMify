import * as fs from "fs/promises";
import * as path from "path";
export async function ensureDir(absFilePath) {
    await fs.mkdir(path.dirname(absFilePath), { recursive: true });
}
export async function writeFileUtf8(absFilePath, content) {
    await fs.writeFile(absFilePath, content, "utf8");
}
//Extension with merge
export async function readFileUtf8IfExists(absPath) {
    try {
        return await fs.readFile(absPath, "utf8");
    }
    catch {
        return null;
    }
}
//# sourceMappingURL=fileio.js.map