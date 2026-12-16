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
import { buildPageContext } from "./suite/pageContext.js";
import { suiteMapText, type SuiteMap } from "./suite/suiteMap.js";
import { splitSafely, type SrcFile } from "./suite/screenSplit.js";
import { checkAnswer, type CheckOptions, problemScore, buildFollowUp, keepNewVersions, classesInProblems, addMissingPageImports, pageClassOf } from "./suite/suiteCheck.js";
import { fixMechanicalJava, keepTestOrder, declaredClasses } from "./suite/javaFixes.js";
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
	pageContext: boolean;
	sharedComponents: boolean;
	suiteCheck: boolean;
	addPageObjectImports: boolean;
	fixMechanicalJava: boolean;
	splitByScreen: boolean;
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
		// Direction 2: send a short summary of the existing Page Objects (what each method does) instead of the JSON index
		pageContext: cfg.get<boolean>("gtopom.pageContext") ?? true,
		// Direction 2: map of the whole suite from the original tests (shared elements, screens) + "copied element" check
		sharedComponents: cfg.get<boolean>("gtopom.sharedComponents") ?? true,
		// Direction 2: check the answer against the suite (missing methods, wrong reuse, skipped steps) + at most one follow-up call
		suiteCheck: cfg.get<boolean>("gtopom.suiteCheck") ?? true,
		// Direction 2: add missing "import pages.X;" lines to the written tests (no model call)
		addPageObjectImports: cfg.get<boolean>("gtopom.addPageObjectImports") ?? true,
		fixMechanicalJava: cfg.get<boolean>("gtopom.fixMechanicalJava") ?? true,
		// Direction 2: after writing, move Page Object methods to the class of their screen (no model call)
		splitByScreen: cfg.get<boolean>("gtopom.splitByScreen") ?? true,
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
type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

async function callModel(
	client: OpenAI,
	OpenAI_model: string,
	messages: ChatMessage[]
): Promise<{ data: any; raw: string }> {
	// Streaming: the answer arrives piece by piece. Without it, a slow (local) model
	// sends nothing for minutes and Node's fetch gives up after 5 minutes.
	const stream = await client.responses.create({
		model: OpenAI_model,
		temperature: 0,
		input: messages,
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
	try {
		return { data: extractJSON(raw), raw };
	} catch (e: any) {
		// keep the broken answer, so the run record can show it
		const err: any = e instanceof Error ? e : new Error(String(e));
		err.raw = raw;
		throw err;
	}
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

	// Direction 2: what already exists in the suite (Page Objects, their locators, what each method does).
	let pageContext = "";
	if (cfg.pageContext) {
		try {
			const project = await loadProject(wsRoot);
			const pagesDirAbs = path.join(outAbsPO, ...cfg.basePackagePO.split("."));
			const ctx = buildPageContext(project, wsRoot, pagesDirAbs, getJavaClassName(sourceText) ?? testBaseName);
			pageContext = ctx.text;
			trace(runId, "pageContext", { chars: pageContext.length, pages: ctx.pages.length });
		} catch (e) {
			trace(runId, "pageContext:error", String(e));
		}
	}

	// Direction 2: one map of the whole suite (from all original tests): shared elements and screens.
	let suiteMap = "";
	let screenMap: SuiteMap | undefined;
	if (cfg.sharedComponents || cfg.splitByScreen) {
		try {
			const project = await loadProject(wsRoot);
			const pagesDirAbs = path.join(outAbsPO, ...cfg.basePackagePO.split("."));
			const m = suiteMapText(project, pagesDirAbs);
			screenMap = m.map;
			if (cfg.sharedComponents) {suiteMap = m.text;}
			trace(runId, "suiteMap", { chars: suiteMap.length, tests: m.map.tests.length, shared: m.map.shared.length, screens: m.map.screens.length });
		} catch (e) {
			trace(runId, "suiteMap:error", String(e));
		}
	}

	const userPrompt = buildUserE2E(poIndexJson, sourceText, testBaseName, cfg.basePackagePO, cfg.basePackageTEST, intentContract, pageContext, suiteMap);
	trace(runId, "llm:prompt", { systemChars: systemPrompt.length, userChars: userPrompt.length });
	// A record of every run is saved in .gtopom/runs/ (model, settings, time, raw answer, result).
	const record: RunRecord = {
		test: testBaseName,
		model: cfg.OpenAI_model,
		intentContract: cfg.intentContract,
		pageContext: cfg.pageContext,
		sharedComponents: cfg.sharedComponents,
		intentCheck: cfg.intentCheck,
		startedAt: runId,
		promptChars: systemPrompt.length + userPrompt.length,
	};
	const started = Date.now();
	let data: any;
	try {
		const answer = await callModel(openai, cfg.OpenAI_model, [
			{ role: "system", content: systemPrompt },
			{ role: "user", content: userPrompt },
		]);
		record.modelSeconds = Math.round((Date.now() - started) / 1000);
		record.rawAnswer = answer.raw;
		data = answer.data;
		if (cfg.suiteCheck) {
			data = await suiteCheckAndFollowUp(openai, cfg.OpenAI_model, systemPrompt, userPrompt, answer, wsRoot, sourceText, record, runId, { copies: cfg.sharedComponents, multi: screenMap?.multi });
		}
	} catch (e: any) {
		record.modelSeconds = Math.round((Date.now() - started) / 1000);
		record.error = String(e?.message ?? e);
		if (typeof e?.raw === "string" && !record.rawAnswer) {record.rawAnswer = e.raw;}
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
		screenNames: new Set(screenMap?.screens.map((s) => s.name) ?? []),
	};

	const summary = await materializeGeneratedFiles(data, opts);
	trace(runId, "materialize:done", summary);

	if (cfg.addPageObjectImports) {
		record.addedImports = await addPageImportsToTests(summary, path.join(outAbsPO, ...cfg.basePackagePO.split(".")), inputFile, runId);
	}
	if (cfg.fixMechanicalJava) {
		record.mechanicalFixes = await fixMechanicalInWrittenFiles(summary, [outAbsPO, outAbsTEST], inputFile, sourceText, runId);
	}

	if (cfg.splitByScreen && screenMap) {
		record.split = await splitPageObjects(wsRoot, path.join(outAbsPO, ...cfg.basePackagePO.split(".")), outAbsTEST, screenMap, inputFile, summary, runId);
	}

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
	pageContext?: boolean;
	sharedComponents?: boolean;
	intentCheck: boolean;
	startedAt: string;
	promptChars: number;
	modelSeconds?: number;
	totalSeconds?: number;
	rawAnswer?: string;
	error?: string;
	files?: { file: string; action: string }[];
	suiteCheck?: {
		problemsBefore: string[]; // problems of the first answer
		followUpSeconds?: number;
		followUpRawAnswer?: string;
		problemsAfter?: string[]; // problems of the corrected answer
		used: "first" | "followUp";
		keptVersions?: string[]; // "GeneralPage.clickSave -> clickSave2": the model's version of an existing method got its own name
		error?: string;
	};
	addedImports?: string[];
	mechanicalFixes?: string[];
	split?: {
		moves: string[]; // "UsersPage.goToUsers/0 -> NavigationMenu"
		created: string[];
		deleted: string[];
		skipped: string[]; // method + reason
		undone?: string[]; // tests whose steps would change
		undoneMoves?: string[]; // the moves left out for that reason (the other moves are written)
	};
	verdicts?: { test: string; verdict: string; issues: number }[];
};

// Direction 2, fix 2: check the answer against the suite before writing files; if it has problems,
// ask the model ONCE to correct them, and keep the better of the two answers.
async function suiteCheckAndFollowUp(
	openai: OpenAI,
	model: string,
	systemPrompt: string,
	userPrompt: string,
	first: { data: any; raw: string },
	wsRoot: string,
	sourceText: string,
	record: RunRecord,
	runId: string,
	opts: CheckOptions = {}
): Promise<any> {
	let base;
	let c1;
	try {
		base = await loadProject(wsRoot);
		c1 = checkAnswer(base, sourceText, first.data?.files, opts);
	} catch (e) {
		trace(runId, "suiteCheck:error", String(e));
		return first.data;
	}
	const fmt = (ps: { kind: string; message: string }[]) => ps.map((p) => `${p.kind}: ${p.message}`);
	record.suiteCheck = { problemsBefore: fmt(c1.problems), used: "first" };
	trace(runId, "suiteCheck", { problems: c1.problems.length });
	if (!c1.problems.length) {return first.data;}
	// a better version of an existing method is kept under a new name (no model call)
	const use = (data: any, k: ReturnType<typeof keepNewVersions>) => {
		if (!k.renamed.length) {return data;}
		record.suiteCheck!.keptVersions = k.renamed;
		trace(runId, "suiteCheck:keptVersions", k.renamed);
		return { ...data, files: k.files };
	};
	const k1 = keepNewVersions(base, sourceText, first.data?.files, c1, opts);
	if (!k1.check.problems.length) {return use(first.data, k1);}

	const followUp = buildFollowUp(c1.problems, base, classesInProblems(c1.problems, base), wsRoot);
	const t = Date.now();
	try {
		const second = await callModel(openai, model, [
			{ role: "system", content: systemPrompt },
			{ role: "user", content: userPrompt },
			{ role: "assistant", content: first.raw },
			{ role: "user", content: followUp },
		]);
		record.suiteCheck.followUpSeconds = Math.round((Date.now() - t) / 1000);
		record.suiteCheck.followUpRawAnswer = second.raw;
		const c2 = checkAnswer(base, sourceText, second.data?.files, opts);
		record.suiteCheck.problemsAfter = fmt(c2.problems);
		const k2 = keepNewVersions(base, sourceText, second.data?.files, c2, opts);
		trace(runId, "suiteCheck:followUp", { before: problemScore(k1.check), after: problemScore(k2.check) });
		if (problemScore(k2.check) < problemScore(k1.check)) {
			record.suiteCheck.used = "followUp";
			return use(second.data, k2);
		}
	} catch (e: any) {
		record.suiteCheck.followUpSeconds = Math.round((Date.now() - t) / 1000);
		record.suiteCheck.error = String(e?.message ?? e);
		if (typeof e?.raw === "string") {record.suiteCheck.followUpRawAnswer = e.raw;}
		trace(runId, "suiteCheck:followUp:error", record.suiteCheck.error);
	}
	return use(first.data, k1);
}

// Direction 2: add "import <pages>.<Class>;" for Page Objects that a written test uses but does not import.
async function addPageImportsToTests(summary: MaterializeSummary, pagesDirAbs: string, inputFile: string | undefined, runId: string): Promise<string[]> {
	const added: string[] = [];
	try {
		const pageClasses = new Map<string, string>();
		const walk = async (dir: string) => {
			let entries;
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const e of entries) {
				const full = path.join(dir, e.name);
				if (e.isDirectory()) {await walk(full);}
				else if (e.name.endsWith(".java")) {
					const pc = pageClassOf(await fs.readFile(full, "utf8"));
					if (pc) {pageClasses.set(pc.name, pc.pkg);}
				}
			}
		};
		await walk(pagesDirAbs);
		for (const r of summary.reports ?? []) {
			if (r.action === "skipped" || (inputFile && path.resolve(r.filePath) === path.resolve(inputFile))) {continue;}
			let text: string;
			try {
				text = await fs.readFile(r.filePath, "utf8");
			} catch {
				continue;
			}
			if (!/@(Test|ParameterizedTest|RepeatedTest)\b/.test(text)) {continue;}
			const res = addMissingPageImports(text, pageClasses);
			if (res.added.length) {
				await fs.writeFile(r.filePath, res.source, "utf8");
				added.push(...res.added.map((a) => `${path.basename(r.filePath)}: ${a}`));
			}
		}
		if (added.length) {trace(runId, "addPageImports", added);}
	} catch (e) {
		trace(runId, "addPageImports:error", String(e));
	}
	return added;
}

// Direction 2: fix mechanical Java mistakes (missing library imports, old wait code, wrong package of a project
// class, lost @Order of the test) in every file this conversion wrote. Never the original test.
async function fixMechanicalInWrittenFiles(summary: MaterializeSummary, rootsAbs: string[], inputFile: string | undefined, sourceText: string, runId: string): Promise<string[]> {
	const out: string[] = [];
	try {
		const classes = new Map<string, Set<string>>();
		const seen = new Set<string>();
		const walk = async (dir: string) => {
			const abs = path.resolve(dir);
			if (seen.has(abs)) {return;}
			seen.add(abs);
			let entries;
			try {
				entries = await fs.readdir(abs, { withFileTypes: true });
			} catch {
				return;
			}
			for (const e of entries) {
				const full = path.join(abs, e.name);
				if (e.isDirectory()) {await walk(full);}
				else if (e.name.endsWith(".java")) {
					const d = declaredClasses(await fs.readFile(full, "utf8"));
					for (const n of d.names) {
						if (!classes.has(n)) {classes.set(n, new Set());}
						classes.get(n)!.add(d.pkg);
					}
				}
			}
		};
		for (const r of rootsAbs) {await walk(r);}
		for (const r of summary.reports ?? []) {
			if (r.action === "skipped" || (inputFile && path.resolve(r.filePath) === path.resolve(inputFile))) {continue;}
			let text: string;
			try {
				text = await fs.readFile(r.filePath, "utf8");
			} catch {
				continue;
			}
			const ordered = keepTestOrder(sourceText, text);
			const res = fixMechanicalJava(ordered.source, classes);
			res.fixes.unshift(...ordered.fixes);
			if (res.fixes.length) {
				await fs.writeFile(r.filePath, res.source, "utf8");
				out.push(...res.fixes.map((f) => `${path.basename(r.filePath)}: ${f}`));
			}
		}
		if (out.length) {trace(runId, "fixMechanicalJava", out);}
	} catch (e) {
		trace(runId, "fixMechanicalJava:error", String(e));
	}
	return out;
}

// Direction 2: move Page Object methods to the class of their screen (screens from the original tests, no model call).
// A move that would change the steps of a test is left out.
async function splitPageObjects(
	wsRoot: string,
	pagesDirAbs: string,
	testsRootAbs: string,
	map: SuiteMap,
	inputFile: string | undefined,
	summary: MaterializeSummary,
	runId: string
): Promise<RunRecord["split"]> {
	try {
		const input = inputFile ? path.resolve(inputFile).toLowerCase() : "";
		const readAll = async (dir: string, out: SrcFile[], skip: (f: string) => boolean): Promise<void> => {
			let entries;
			try {
				entries = await fs.readdir(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const e of entries) {
				const full = path.join(dir, e.name);
				if (e.isDirectory()) {await readAll(full, out, skip);}
				else if (e.name.endsWith(".java") && !skip(full)) {out.push({ file: full, source: await fs.readFile(full, "utf8") });}
			}
		};
		const pages: SrcFile[] = [];
		await readAll(pagesDirAbs, pages, () => false);
		const pageFiles = new Set(pages.map((p) => path.resolve(p.file).toLowerCase()));
		const others: SrcFile[] = [];
		await readAll(testsRootAbs, others, (f) => pageFiles.has(path.resolve(f).toLowerCase()) || path.resolve(f).toLowerCase() === input);

		const names = new Map(map.screens.map((s) => [s.key, s.name]));
		const { res, undone, changedTests } = splitSafely(await loadProject(wsRoot), pages, others, { screenOf: map.screenOf, names, multi: map.multi });
		const out: NonNullable<RunRecord["split"]> = {
			moves: res.moves.map((m) => `${m.from}.${m.method} -> ${m.to}${m.merged ? " (merged)" : ""}`),
			created: res.created,
			deleted: res.deleted.map((f) => path.relative(wsRoot, f)),
			skipped: res.skipped.map((x) => `${x.from}.${x.method} -> ${x.to}: ${x.reason}`),
		};
		if (undone.length) {
			out.undone = changedTests;
			out.undoneMoves = undone.map((m) => `${m.from}.${m.method} -> ${m.to}`);
			trace(runId, "split:undone", { tests: changedTests, moves: out.undoneMoves });
		}
		if (!res.moves.length) {
			trace(runId, "split", { moves: 0, skipped: res.skipped.length });
			return out;
		}
		for (const f of res.files) {await fs.writeFile(f.file, f.source, "utf8");}
		for (const f of res.deleted) {await fs.rm(f, { force: true });}
		summary.reports = summary.reports ?? [];
		for (const r of summary.reports) {
			if (res.deleted.some((d) => path.resolve(d) === path.resolve(r.filePath))) {
				r.action = "skipped";
				r.reason = "split by screen: all methods moved to other Page Objects";
			}
		}
		for (const name of res.created) {
			const file = res.files.find((f) => path.basename(f.file) === `${name}.java`)?.file;
			if (file) {summary.reports.push({ filePath: file, addedMethods: 0, skippedExisting: 0, addedImports: 0, action: "created", reason: "split by screen" });}
		}
		trace(runId, "split", { moves: res.moves.length, created: res.created, deleted: out.deleted, skipped: res.skipped.length });
		return out;
	} catch (e) {
		trace(runId, "split:error", String(e));
		return undefined;
	}
}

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
