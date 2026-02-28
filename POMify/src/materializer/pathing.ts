import * as path from "path";

/** Cleans up unnecessary prefixes and normalizes separators */
//path.normalize eliminates oddities such as ./, \, and so on, removes any src/test/java prefixes if present, and removes any root pages/ or test/ prefixes, avoiding duplicates.
export function cleanRelativePath(rawRelPath: string): string {
    return path
        .normalize(rawRelPath || "")
        .replace(/^(\.?[\\/])?src([\\/]main|[\\/]test)?[\\/]java[\\/]/i, "")
        .replace(/^(\.?[\\/])?src[\\/]+/i, "")
        .replace(/^(pages|tests)[\\/]+/i, "");
}

/** Get ClassName.java from the content; fallback to timestamp */
export function deriveFilenameFromClass(javaContent: string): string {
    const m = javaContent.match(/\bclass\s+([A-Za-z0-9_]+)/);
    const cls = m?.[1] || `Generated${Date.now()}`;
    return cls.endsWith(".java") ? cls : `${cls}.java`;
}

/** Builds the final relative path from the package */
export function computeRelPath(cleanedPath: string, contentWithPkg: string): string {
    const fileNameOnly = path.basename(
        cleanedPath || deriveFilenameFromClass(contentWithPkg)
    );
    const pkg = contentWithPkg.match(/\bpackage\s+([^\s;]+)\s*;/)?.[1];
    if (pkg) {
        const pkgPath = pkg.replace(/\./g, "/");
        return path.join(pkgPath, fileNameOnly);
    }
    return fileNameOnly;
}