import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import OpenAI from "openai";
import { materializeGeneratedFiles } from "./materializer/index.js";
import { buildPOIndex, savePOIndex, loadPOIndex } from "./indexer.js";
import { SYSTEM as SYSTEM_PROMPT, buildUserE2E } from "./prompts/prompts.js";
import { showMaterializeReportUI } from "./reporting/materializeReport.js";
import { getJavaClassName } from "./materializer/standardizer.js";
import type { PO_Index } from "./indexer.js";
import type { MaterializeOptions, MaterializeSummary } from "./materializer/types.js";
import {
	loadProject,
	extractIntent,
	buildIntentContract,
	checkIntent,
	formatIntentMarkdown,
	type IntentReport,
} from "./intent/index.js";

const SECRET_KEY_OPENAI = "OPENAI_API_KEY"; // Need to generate key from OpenAI Api keys

// Utility for debug
function trace(runId: string, step: string, details?: any) {
	const msg = details === undefined ? "" : details;
	console.log(`[GT-o-POM][${runId}][${step}]`, msg);
}

type GenConfiguration = {
	outDirPO: string;
	outDirTEST: string;
	basePackagePO: string;
	basePackageTEST: string;
	OpenAI_model: string;
	safeMerge: boolean;
	forceOverwrite: boolean;
	debug: boolean;
	standardThreshold: number;
	intentContract: boolean;
	intentCheck: boolean;
	requestTimeoutMinutes: number;
	requestRetries: number;
};

// Retrive API Key
async function getOpenAIKey(ctx: vscode.ExtensionContext): Promise<string> {
	const fromSecrets = await ctx.secrets.get(SECRET_KEY_OPENAI);
	const key = fromSecrets || process.env.OPENAI_API_KEY || "";
	if (!key) {
		throw new Error(
			"OpenAI API Key is missing. Please run 'Set OpenAI API KEY' or set OPENAI_API_KEY env."
		);
	}
	return key;
}

// Check the validity of the POIndex Cache to save resources
async function isPOIndexCacheValid(cachePath: string): Promise<boolean> {
	let cacheMtimeMs: number;
	try {
		const st = await fs.stat(cachePath);
		cacheMtimeMs = st.mtimeMs;
	} catch {
		return false;
	}
	const exclude = "**/{node_modules,target,out,build,dist,.git,.gtopom}/**";
	const javaUris = await vscode.workspace.findFiles("**/*.java", exclude);
	for (const uri of javaUris) {
		try {
			const st = await vscode.workspace.fs.stat(uri);
			if (st.mtime > cacheMtimeMs) {return false;}
		} catch {
			// ignore
		}
	}
	return true;
}

// Get the workspace root folder
function getWorkspaceRoot(): string {
	const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	if (!ws) {throw new Error("No open workspaces");}
	return ws;
}

// Get configuration of the project
function getConfiguration(): GenConfiguration {
	const cfg = vscode.workspace.getConfiguration();
	return {
		outDirPO: (cfg.get<string>("E2E_POM.outDir") || "src/test/java").trim(),
		outDirTEST: (cfg.get<string>("E2E_TEST.outDir") || "src/test/java").trim(),
		basePackagePO: (cfg.get<string>("E2E_POM.basePackage") || "pages").trim(),
		basePackageTEST: (cfg.get<string>("E2E_TEST.basePackage") || "tests").trim(),
		OpenAI_model: (cfg.get<string>("API_Engine.model") || "gpt-4.1-mini").trim(),
		safeMerge: cfg.get<boolean>("gtopom.safeMerge") ?? true,
		forceOverwrite: cfg.get<boolean>("gtopom.forceOverwrite") ?? false,
		debug: cfg.get<boolean>("gtopom.debug") ?? false,
		standardThreshold: Number(cfg.get<number>("gtopom.standardThreshold") ?? 0.72),
		intentContract: cfg.get<boolean>("gtopom.intentContract") ?? true,
		intentCheck: cfg.get<boolean>("gtopom.intentCheck") ?? true,
		// local models (Ollama) can need more than the openai SDK default of 10 minutes
		// 0 = no time limit
		requestTimeoutMinutes: Math.max(0, Number(cfg.get<number>("gtopom.requestTimeoutMinutes") ?? 10)),
		requestRetries: Math.max(0, Math.floor(Number(cfg.get<number>("gtopom.requestRetries") ?? 2))),
	};
}

// Check the editor
function getActivateEditorText(): { text: string; baseName: string; filePath: string } {
	const ed = vscode.window.activeTextEditor;
	if (!ed) {throw new Error("No active editor.");}
	const text = ed.document.getText(ed.selection.isEmpty ? undefined : ed.selection);
	const baseName = path.basename(ed.document.uri.fsPath);
	if (!text.trim()) {throw new Error("The text or the selection are empty.");}
	return { text, baseName, filePath: ed.document.uri.fsPath };
}

// Extract the json response of the model
function extractJSON(text: string): any {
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

// Largest timer value Node accepts (about 24 days): used for "no time limit".
const NO_TIME_LIMIT_MS = 2_147_483_647;

// Call the OpenAI Model
async function callModel(
	client: OpenAI,
	OpenAI_model: string,
	systemPrompt: string,
	userPrompt: string
): Promise<{ data: any; raw: string }> {
	// Streaming: the answer arrives piece by piece. Without it, a slow (local) model
	// sends nothing for minutes and Node's fetch gives up after 5 minutes.
	const stream = await client.responses.create({
		model: OpenAI_model,
		temperature: 0,
		input: [
			{ role: "system", content: systemPrompt },
			{ role: "user", content: userPrompt },
		],
		stream: true,
	});
	let text = "";
	let finalText: string | undefined;
	for await (const event of stream) {
		if (event.type === "response.output_text.delta") {
			text += event.delta;
		} else if (event.type === "response.completed") {
			finalText = event.response.output_text;
		} else if (event.type === "response.failed" || event.type === "error") {
			throw new Error(`Model call failed: ${JSON.stringify(event)}`);
		}
	}
	const raw = finalText || text;
	return { data: extractJSON(raw), raw };
}

// Generate files
async function generate(
	kind: "e2e",
	ctx: vscode.ExtensionContext,
	sourceText: string,
	baseName: string,
	inputFile?: string
): Promise<{ summary: MaterializeSummary; intent: IntentReport[] }> {
	const wsRoot = getWorkspaceRoot();
	const cfg = getConfiguration();
	const key = await getOpenAIKey(ctx);
	const openai = new OpenAI({
		apiKey: key,
		timeout: cfg.requestTimeoutMinutes > 0 ? cfg.requestTimeoutMinutes * 60 * 1000 : NO_TIME_LIMIT_MS,
		maxRetries: cfg.requestRetries,
	});
	const runId = new Date().toISOString();

	// "AddUserTest.java" -> "AddUserTest" (the prompt adds "POMTest" to this name)
	const testBaseName = baseName.replace(/\.java$/i, "");
	trace(runId, "generate:start", { kind, baseName });
	trace(runId, "config", cfg);
	trace(runId, "workspace", wsRoot);

	// PO index cache
	const poIndexCachePath = path.join(wsRoot, ".gtopom", "poIndex.json");
	let poIndex: PO_Index | null = null;

	const cacheValid = await isPOIndexCacheValid(poIndexCachePath);
	if (cacheValid) {
		poIndex = await loadPOIndex(poIndexCachePath);
		if (poIndex) {
			trace(runId, "poIndex:loaded", {
				path: poIndexCachePath,
				classes: Object.keys(poIndex.classes ?? {}).length,
			});
		} else {
			trace(runId, "poIndex:cacheCorrupt", { path: poIndexCachePath });
		}
	} else {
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

	// Direction 1: tell the model exactly which steps and checks it must keep.
	let intentContract = "";
	if (cfg.intentContract) {
		try {
			const project = await loadProject(wsRoot);
			intentContract = buildIntentContract(extractIntent(project, sourceText));
			trace(runId, "intent:contract", { chars: intentContract.length });
		} catch (e) {
			trace(runId, "intent:contract:error", String(e));
		}
	}

	const userPrompt = buildUserE2E(poIndexJson, sourceText, testBaseName, cfg.basePackagePO, cfg.basePackageTEST, intentContract);
	trace(runId, "llm:prompt", { systemChars: systemPrompt.length, userChars: userPrompt.length });
	// A record of every run is saved in .gtopom/runs/ (model, settings, time, raw answer, result).
	const record: RunRecord = {
		test: testBaseName,
		model: cfg.OpenAI_model,
		intentContract: cfg.intentContract,
		intentCheck: cfg.intentCheck,
		startedAt: runId,
		promptChars: systemPrompt.length + userPrompt.length,
	};
	const started = Date.now();
	let data: any;
	try {
		const answer = await callModel(openai, cfg.OpenAI_model, systemPrompt, userPrompt);
		record.modelSeconds = Math.round((Date.now() - started) / 1000);
		record.rawAnswer = answer.raw;
		data = answer.data;
	} catch (e: any) {
		record.modelSeconds = Math.round((Date.now() - started) / 1000);
		record.error = String(e?.message ?? e);
		await saveRunRecord(wsRoot, record);
		throw e;
	}

	trace(runId, "llm:parsed", {
		hasFiles: Array.isArray(data?.files),
		filesCount: Array.isArray(data?.files) ? data.files.length : 0,
	});

	trace(runId, "materialize:start", { outAbsPO, outAbsTEST });

	const opts: MaterializeOptions = {
		outAbsPages: outAbsPO,
		outAbsTests: outAbsTEST,
		basePackagePages: cfg.basePackagePO,
		basePackageTests: cfg.basePackageTEST,
		safeMerge: cfg.safeMerge,
		forceOverwrite: cfg.forceOverwrite,
		debug: cfg.debug,
		standardThreshold: cfg.standardThreshold,
		// the original test is never changed
		protectedFiles: inputFile ? [inputFile] : [],
		inputClassName: getJavaClassName(sourceText) ?? testBaseName,
		poIndex,
	};

	const summary = await materializeGeneratedFiles(data, opts);
	trace(runId, "materialize:done", summary);

	const intent = cfg.intentCheck ? await runIntentCheck(wsRoot, sourceText, summary, runId) : [];
	record.totalSeconds = Math.round((Date.now() - started) / 1000);
	record.files = (summary.reports ?? []).map((r) => ({ file: path.relative(wsRoot, r.filePath), action: r.action }));
	record.verdicts = intent.map((r) => ({ test: r.generatedTest, verdict: r.verdict, issues: r.issues.length }));
	await saveRunRecord(wsRoot, record);
	return { summary, intent };
}

type RunRecord = {
	test: string;
	model: string;
	intentContract: boolean;
	intentCheck: boolean;
	startedAt: string;
	promptChars: number;
	modelSeconds?: number;
	totalSeconds?: number;
	rawAnswer?: string;
	error?: string;
	files?: { file: string; action: string }[];
	verdicts?: { test: string; verdict: string; issues: number }[];
};

async function saveRunRecord(wsRoot: string, record: RunRecord): Promise<void> {
	try {
		const dir = path.join(wsRoot, ".gtopom", "runs");
		await fs.mkdir(dir, { recursive: true });
		const stamp = record.startedAt.replace(/[:.]/g, "-");
		await fs.writeFile(path.join(dir, `${record.test}-${stamp}.json`), JSON.stringify(record, null, 2), "utf8");
	} catch {
		// a missing record must never break the conversion
	}
}

// Direction 1: compare the original test with each written test file (after merging with existing Page Objects).
async function runIntentCheck(
	wsRoot: string,
	sourceText: string,
	summary: MaterializeSummary,
	runId: string
): Promise<IntentReport[]> {
	const results: IntentReport[] = [];
	try {
		const project = await loadProject(wsRoot);
		for (const r of summary.reports ?? []) {
			if (r.action === "skipped") {continue;}
			let text: string;
			try {
				text = await fs.readFile(r.filePath, "utf8");
			} catch {
				continue;
			}
			if (!/@(Test|ParameterizedTest|RepeatedTest)\b/.test(text)) {continue;}
			const report = checkIntent(project, sourceText, text, r.filePath);
			results.push(report);
			const outDir = path.join(wsRoot, ".gtopom", "intent");
			await fs.mkdir(outDir, { recursive: true });
			await fs.writeFile(path.join(outDir, `${report.generatedTest}.json`), JSON.stringify(report, null, 2), "utf8");
			trace(runId, "intent:check", { test: report.generatedTest, verdict: report.verdict, issues: report.issues.length });
		}
	} catch (e) {
		trace(runId, "intent:check:error", String(e));
	}
	return results;
}

// This method is called when the extension is activated
export function activate(context: vscode.ExtensionContext) {
	// Save the API Key
	context.subscriptions.push(
		vscode.commands.registerCommand("extension.setOpenAIKey", async () => {
			const key = await vscode.window.showInputBox({
				prompt: "Please, insert your OpenAI API secret key (remember to don't forget it!)",
				password: true,
				ignoreFocusOut: true,
			});
			if (key) {
				await context.secrets.store(SECRET_KEY_OPENAI, key);
				vscode.window.showInformationMessage("API Key stored securely.");
			}
		})
	);

	/* E2E -> POM */
	context.subscriptions.push(
		vscode.commands.registerCommand("extension.E2E_to_POM", async () => {
			try {
				const { text, baseName, filePath } = getActivateEditorText();
				const { summary, intent } = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: "Creating POM files from E2E..." },
					async () => {
						return await generate("e2e", context, text, baseName, filePath);
					}
				);
				const wsRoot = getWorkspaceRoot();
				const cfg = getConfiguration();
				await showMaterializeReportUI(wsRoot, cfg, "e2e", baseName, summary, {
					markdown: intent.map(formatIntentMarkdown).join("\n"),
					verdicts: intent.map((r) => r.verdict),
				});
			} catch (e: any) {
				vscode.window.showErrorMessage(`Errore: ${e.message || e}`);
			}
		})
	);
}

export function deactivate() { }
