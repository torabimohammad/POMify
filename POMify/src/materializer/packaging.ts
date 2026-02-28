const RE_HAS_PACKAGE = /\bpackage\s+[^\n;]+;/;

/* If a package line exists, replace it; otherwise, take it. */
export function normalizePackageLine(content: string, targetPkg: string): string {
    return RE_HAS_PACKAGE.test(content)
        ? content.replace(RE_HAS_PACKAGE, `package ${targetPkg};`)
        : `package ${targetPkg};\n\n${content}`;
}

export function withPackage(content: string, pkg: string): string {
    // if pakcage already present, leave it. Otherwise add it
    if (/\bpackage\s+[^\n;]+;/.test(content)) return content;
    return `package ${pkg};\n\n${content}`;
}