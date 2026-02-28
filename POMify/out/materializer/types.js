// Verifies that data.files exists and is an array. Otherwise, it prints the received object to the console and throws a clear error message to debug "dirty" model responses.
export function ensureFilesArray(data) {
    if (!data || !Array.isArray(data.files)) {
        console.error("RAW RESPONSE (no files array):\n", data);
        throw new Error("The answer of the model does not contain array 'files'.");
    }
}
//# sourceMappingURL=types.js.map