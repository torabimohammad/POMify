import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import OpenAI from "openai";
import { materializeGeneratedFiles } from "./materializer/index.js";
import { buildPOIndex, savePOIndex, loadPOIndex } from "./indexer.js";
import { SYSTEM as SYSTEM_PROMPT, buildUserE2E } from "./prompts/prompts.js";
import { showMaterializeReportUI } from "./reporting/materializeReport.js";
const SECRET_KEY_OPENAI = "OPENAI_API_KEY"; // Need to generate key from OpenAI Api keys
// Utility for debug
function trace(runId, step, details) {
    const msg = details === undefined ? "" : details;
    console.log(`[GT-o-POM][${runId}][${step}]`, msg);
}
// Retrive API Key
async function getOpenAIKey(ctx) {
    const fromSecrets = await ctx.secrets.get(SECRET_KEY_OPENAI);
    const key = fromSecrets || process.env.OPENAI_API_KEY || "";
    if (!key) {
        throw new Error("OpenAI API Key is missing. Please run 'Set OpenAI API KEY' or set OPENAI_API_KEY env.");
    }
    return key;
}
//Check the validity of the POIndex Cache to save resources
async function isPOIndexCacheValid(cachePath) {
    let cacheMtimeMs;
    try {
        const st = await fs.stat(cachePath);
        cacheMtimeMs = st.mtimeMs;
    }
    catch {
        return false;
    }
    const exclude = "**/{node_modules,target,out,build,dist,.git,.gtopom}/**";
    const javaUris = await vscode.workspace.findFiles("**/*.java", exclude);
    for (const uri of javaUris) {
        try {
            const st = await vscode.workspace.fs.stat(uri);
            if (st.mtime > cacheMtimeMs)
                return false;
        }
        catch {
            // ignore
        }
    }
    return true;
}
// Get the workspace root folder
function getWorkspaceRoot() {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!ws)
        throw new Error("No open workspaces");
    return ws;
}
// Get configuration of the project
function getConfiguration() {
    const cfg = vscode.workspace.getConfiguration();
    return {
        outDirPO: (cfg.get("E2E_POM.outDir") || "src/test/java").trim(),
        outDirTEST: (cfg.get("E2E_TEST.outDir") || "src/test/java").trim(),
        basePackagePO: (cfg.get("E2E_POM.basePackage") || "pages").trim(),
        basePackageTEST: (cfg.get("E2E_TEST.basePackage") || "tests").trim(),
        OpenAI_model: (cfg.get("API_Engine.model") || "gpt-4.1-mini").trim(),
        safeMerge: cfg.get("gtopom.safeMerge") ?? true,
        forceOverwrite: cfg.get("gtopom.forceOverwrite") ?? false,
        debug: cfg.get("gtopom.debug") ?? false,
        canonicalThreshold: Number(cfg.get("gtopom.canonicalThreshold") ?? 0.72),
    };
}
// Check the editor
function getActivateEditorText() {
    const ed = vscode.window.activeTextEditor;
    if (!ed)
        throw new Error("No active editor.");
    const text = ed.document.getText(ed.selection.isEmpty ? undefined : ed.selection);
    const baseName = path.basename(ed.document.uri.fsPath);
    if (!text.trim())
        throw new Error("The text or the selection are empty.");
    return { text, baseName };
}
// Extract the json response of the model
function extractJSON(text) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
        text = fenced[1];
    }
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) {
        throw new Error("Model response does not contain a JSON object");
    }
    return JSON.parse(text.slice(start, end + 1));
}
// Call the OpenAI Model
async function callModel(client, OpenAI_model, systemPrompt, userPrompt) {
    const resp = await client.responses.create({
        model: OpenAI_model,
        temperature: 0,
        input: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
        ],
    });
    const text = resp.output_text ?? "";
    return extractJSON(text);
}
// Generate files
async function generate(kind, ctx, sourceText, baseName) {
    const wsRoot = getWorkspaceRoot();
    const cfg = getConfiguration();
    const key = await getOpenAIKey(ctx);
    const openai = new OpenAI({ apiKey: key });
    const runId = new Date().toISOString();
    trace(runId, "generate:start", { kind, baseName });
    trace(runId, "config", cfg);
    trace(runId, "workspace", wsRoot);
    // PO index cache
    const poIndexCachePath = path.join(wsRoot, ".gtopom", "poIndex.json");
    let poIndex = null;
    const cacheValid = await isPOIndexCacheValid(poIndexCachePath);
    if (cacheValid) {
        poIndex = await loadPOIndex(poIndexCachePath);
        if (poIndex) {
            trace(runId, "poIndex:loaded", {
                path: poIndexCachePath,
                classes: Object.keys(poIndex.classes ?? {}).length,
            });
        }
        else {
            trace(runId, "poIndex:cacheCorrupt", { path: poIndexCachePath });
        }
    }
    else {
        trace(runId, "poIndex:cacheStale", { path: poIndexCachePath });
    }
    if (!poIndex) {
        poIndex = await buildPOIndex([wsRoot]);
        await savePOIndex(poIndexCachePath, poIndex);
        trace(runId, "poIndex:built", {
            path: poIndexCachePath,
            classes: Object.keys(poIndex.classes ?? {}).length,
        });
    }
    const poIndexJson = JSON.stringify(poIndex);
    const outAbsPO = path.join(wsRoot, cfg.outDirPO);
    const outAbsTEST = path.join(wsRoot, cfg.outDirTEST);
    await fs.mkdir(outAbsPO, { recursive: true });
    await fs.mkdir(outAbsTEST, { recursive: true });
    const systemPrompt = SYSTEM_PROMPT
        .replaceAll("{{basePackagePO}}", cfg.basePackagePO)
        .replaceAll("{{basePackageTEST}}", cfg.basePackageTEST);
    const userPrompt = buildUserE2E(poIndexJson, sourceText, baseName, cfg.basePackagePO, cfg.basePackageTEST);
    trace(runId, "llm:prompt", { systemChars: systemPrompt.length, userChars: userPrompt.length });
    const data = await callModel(openai, cfg.OpenAI_model, systemPrompt, userPrompt);
    trace(runId, "llm:parsed", {
        hasFiles: Array.isArray(data?.files),
        filesCount: Array.isArray(data?.files) ? data.files.length : 0,
    });
    trace(runId, "materialize:start", { outAbsPO, outAbsTEST });
    const opts = {
        outAbsPages: outAbsPO,
        outAbsTests: outAbsTEST,
        basePackagePages: cfg.basePackagePO,
        basePackageTests: cfg.basePackageTEST,
        safeMerge: cfg.safeMerge,
        forceOverwrite: cfg.forceOverwrite,
        debug: cfg.debug,
        canonicalThreshold: cfg.canonicalThreshold,
        poIndex,
    };
    const summary = await materializeGeneratedFiles(data, opts);
    trace(runId, "materialize:done", summary);
    return summary;
}
// This method is called when the extension is activated
export function activate(context) {
    // Save the API Key
    context.subscriptions.push(vscode.commands.registerCommand("extension.setOpenAIKey", async () => {
        const key = await vscode.window.showInputBox({
            prompt: "Please, insert your OpenAI API secret key (remember to don't forget it!)",
            password: true,
            ignoreFocusOut: true,
        });
        if (key) {
            await context.secrets.store(SECRET_KEY_OPENAI, key);
            vscode.window.showInformationMessage("API Key stored securely.");
        }
    }));
    /* E2E -> POM */
    context.subscriptions.push(vscode.commands.registerCommand("extension.E2E_to_POM", async () => {
        try {
            const { text, baseName } = getActivateEditorText();
            const summary = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Creating POM files from E2E..." }, async () => {
                return await generate("e2e", context, text, baseName);
            });
            const wsRoot = getWorkspaceRoot();
            const cfg = getConfiguration();
            await showMaterializeReportUI(wsRoot, cfg, "e2e", baseName, summary);
        }
        catch (e) {
            vscode.window.showErrorMessage(`Errore: ${e.message || e}`);
        }
    }));
}
export function deactivate() { }
//# sourceMappingURL=extension.js.map