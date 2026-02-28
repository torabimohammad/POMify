import * as fs from "fs/promises";
import * as path from "path";


export async function ensureDir(absFilePath: string): Promise<void> {
    await fs.mkdir(path.dirname(absFilePath), { recursive: true });
}

export async function writeFileUtf8(absFilePath: string, content: string): Promise<void> {
    await fs.writeFile(absFilePath, content, "utf8");
}

//Extension with merge
export async function readFileUtf8IfExists(absPath: string): Promise<string | null> {
  try {
    return await fs.readFile(absPath, "utf8");
  } catch {
    return null;
  }
}