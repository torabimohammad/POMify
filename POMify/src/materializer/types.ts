import type { PO_Index } from "../indexer.js";              //Import required to use the index
export type GenFile = { path?: string; content: string };   //A generated file: optionally a path suggested by the template and mandatory Java content
export type GenResponse = { files: GenFile[] };             //Model response: an array of GenFiles
// Here we have the "materialization" on disk
export type MaterializeOptions = {
    outAbsPages: string;
    outAbsTests: string;
    basePackagePages?: string; // default: "pages"
    basePackageTests?: string; // default: "tests"
    classifyIsTest?: (content: string, cleanedPath: string) => boolean;
    //Extension with merge
    safeMerge? : boolean;
    forceOverwrite?: boolean;
    //Extension with indexes
    poIndex?: PO_Index;
    //Debugging
    debug?: boolean;
    //Standard trashold for Jaro–Winkler similarity
    standardThreshold?: number;
    // Names of the screens of the suite (SUITE_MAP): a class with such a name is never redirected to a similar one.
    screenNames?: Set<string>;
    // The original test is never changed: POMify must not write into these files (absolute paths).
    protectedFiles?: string[];
    // Class name of the original test. A generated test with the same name is renamed to <Name>POMTest.
    inputClassName?: string;
};

// Extension with merge
export type MergeAction = "created" | "merged" | "overwritten" | "skipped";

export type MergeReport = {
  filePath: string;
  addedMethods: number;
  skippedExisting: number;
  addedImports: number;
  action: MergeAction;
  /**Why a file was skipped */
  reason?: string;
};


// Variables that will display the results of the extension at the end of the loop.
export type MaterializeSummary = {
    written: number;
    pages: number;
    tests: number;
    files: string[];
    //Extension with merge
    reports?: MergeReport[]
};

// Verifies that data.files exists and is an array. Otherwise, it prints the received object to the console and throws a clear error message to debug "dirty" model responses.
export function ensureFilesArray(data: any): asserts data is GenResponse {
    if (!data || !Array.isArray((data as any).files)) {
        console.error("RAW RESPONSE (no files array):\n", data);
        throw new Error("The answer of the model does not contain array 'files'.");
    }
}