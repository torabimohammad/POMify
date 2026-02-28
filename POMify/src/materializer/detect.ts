export const RE_JUNIT_ANNOT = /\b@(Test|BeforeEach|AfterEach|BeforeAll|AfterAll)\b/;
export const RE_JUNIT_IMPORT = /org\.junit\.jupiter\./;
export const RE_TESTS_DIR = /(^|[\\/])tests([\\/]|$)/i;

/** Heuristica default to understand if the file is a test or a page */
export function defaultIsTest(content: string, cleanedPath: string): boolean {
    return (
        RE_TESTS_DIR.test(cleanedPath) ||
        /\bpackage\s+[^\n;]*\.?tests\s*;/.test(content) ||
        RE_JUNIT_ANNOT.test(content) ||
        RE_JUNIT_IMPORT.test(content)
    );
}