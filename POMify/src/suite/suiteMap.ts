// src/suite/suiteMap.ts
// Direction 2, shared components: one map of the WHOLE suite, made from the original tests, before any conversion.
//
// Runs 03-07 showed two design problems in the generated suites (compared with the human Page Objects of BEWT):
//   - classes are too big: 6-9 generated classes against 22 human ones; one class mixes many screens
//     (pair precision against the human split only 0.23-0.35);
//   - shared parts (admin menu links, settings tabs, Save buttons) are copied into many classes
//     (e.g. the settings Save button in 5 classes). The human suite has them once (AdminSidebar,
//     GeneralSettingsAbstractPage).
// The model converts one test at a time and only sees the Page Objects made so far, so it cannot know that
// "linkText:Users" will be needed by 8 tests. The original tests of the project DO show this, already at step 1:
//   - elements used by many tests -> must exist once, in a shared component (menu, tabs) or a shared page (login);
//   - elements used right after the same navigation click -> one screen -> one Page Object.
// The map is the same for every test of the suite, so every conversion gets the same design hints.

import { traceTestClass, type Project } from "../intent/evaluate.js";
import { isPageObjectFile } from "./pageContext.js";

export interface MapStep {
  act: string; // click | type | select | clear | submit | ... | read
  loc: string;
}

export interface SharedElement {
  loc: string;
  tests: number; // in how many tests it is used
  uses: string[]; // e.g. ["click"], ["type"], ["read"]
}

export interface Screen {
  after: string; // "click linkText:Users", or "start"
  tests: number;
  elements: string[];
}

export interface SuiteMap {
  tests: string[];
  shared: SharedElement[];
  screens: Screen[];
}

const MAX_SCREENS = 12;
const MAX_ELEMENTS = 8;

// Minimum number of tests that use an element before we call it "shared".
export function sharedThreshold(testCount: number): number {
  return testCount >= 6 ? 3 : 2;
}

// Pure part (unit tested): tests with their steps in order -> shared elements and screens.
export function buildSuiteMap(tests: { name: string; steps: MapStep[] }[]): SuiteMap {
  const empty: SuiteMap = { tests: tests.map((t) => t.name), shared: [], screens: [] };
  if (tests.length < 3) {return empty;}
  const usedBy = new Map<string, Set<string>>();
  const uses = new Map<string, Set<string>>();
  for (const t of tests) {
    for (const s of t.steps) {
      (usedBy.get(s.loc) ?? usedBy.set(s.loc, new Set()).get(s.loc)!).add(t.name);
      (uses.get(s.loc) ?? uses.set(s.loc, new Set()).get(s.loc)!).add(s.act);
    }
  }
  const min = sharedThreshold(tests.length);
  const shared = [...usedBy.entries()]
    .filter(([, ts]) => ts.size >= min)
    .map(([loc, ts]) => ({ loc, tests: ts.size, uses: [...uses.get(loc)!].sort() }))
    .sort((a, b) => b.tests - a.tests || a.loc.localeCompare(b.loc));
  const isShared = new Set(shared.map((s) => s.loc));

  // screen of an element = the last click on a shared element before it (most frequent over all tests).
  // Only actions count when the element has any: an assert that reads a field after "Save" would otherwise
  // move the field to the screen after Save.
  const seenAfter = new Map<string, { act: Map<string, Set<string>>; read: Map<string, Set<string>> }>();
  const order: string[] = []; // first time we saw each element (stable output)
  for (const t of tests) {
    let after = "start";
    for (const s of t.steps) {
      if (isShared.has(s.loc)) {
        if (s.act === "click" || s.act === "submit") {after = `${s.act} ${s.loc}`;}
        continue;
      }
      if (!seenAfter.has(s.loc)) {
        seenAfter.set(s.loc, { act: new Map(), read: new Map() });
        order.push(s.loc);
      }
      const m = s.act === "read" ? seenAfter.get(s.loc)!.read : seenAfter.get(s.loc)!.act;
      (m.get(after) ?? m.set(after, new Set()).get(after)!).add(t.name);
    }
  }
  const screens = new Map<string, { tests: Set<string>; elements: string[] }>();
  for (const loc of order) {
    const seen = seenAfter.get(loc)!;
    const best = [...(seen.act.size ? seen.act : seen.read).entries()].sort((a, b) => b[1].size - a[1].size)[0];
    const sc = screens.get(best[0]) ?? screens.set(best[0], { tests: new Set(), elements: [] }).get(best[0])!;
    sc.elements.push(loc);
    for (const n of best[1]) {sc.tests.add(n);}
  }
  const screenList = [...screens.entries()]
    .map(([after, v]) => ({ after, tests: v.tests.size, elements: v.elements }))
    .filter((s) => s.elements.length >= 2 || s.tests >= 2)
    .sort((a, b) => b.tests - a.tests || b.elements.length - a.elements.length)
    .slice(0, MAX_SCREENS);
  return { tests: tests.map((t) => t.name), shared, screens: screenList };
}

function isTestSource(src: string): boolean {
  return /@(Test|ParameterizedTest|RepeatedTest)\b/.test(src);
}

// The original (not yet refactored) tests of the project: test classes outside the Page Object folder whose own
// code still does UI steps directly (driver.findElement ...). Generated tests (which only call Page Objects) are skipped.
export function originalTestSteps(project: Project, pagesDirAbs: string): { name: string; steps: MapStep[] }[] {
  const out: { name: string; steps: MapStep[] }[] = [];
  const seen = new Set<string>();
  for (const c of project.classes.values()) {
    if (seen.has(c.file) || isPageObjectFile(c.file, pagesDirAbs) || !isTestSource(c.source)) {continue;}
    let trace;
    try {
      trace = traceTestClass(project, c.name, c.source);
    } catch {
      continue;
    }
    const steps: MapStep[] = [];
    let direct = 0;
    for (const e of trace.events) {
      const pageObject = e.via.some((v) => !project.chain(c.name).some((b) => v.startsWith(`${b.name}.`)));
      if (e.type === "action" && e.loc) {
        steps.push({ act: e.act, loc: e.loc });
        if (!pageObject) {direct++;}
      } else if (e.type === "check" && e.check.obs?.loc) {
        steps.push({ act: "read", loc: e.check.obs.loc });
        if (!pageObject) {direct++;}
      }
    }
    // a test is "original" when most of its steps are written directly in it (or in its base class)
    if (steps.length && direct * 2 >= steps.length) {
      out.push({ name: c.name, steps });
      seen.add(c.file);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Text block for the prompt.
export function formatSuiteMap(map: SuiteMap): string {
  if (!map.shared.length && !map.screens.length) {return "";}
  const lines = [
    `SUITE_MAP (made from all ${map.tests.length} original tests of this project; it is the same for every test, so that all`,
    "tests get ONE common design):",
  ];
  if (map.shared.length) {
    lines.push("Elements used by many tests (each one must exist only ONCE in the whole suite):");
    for (const s of map.shared) {lines.push(`  ${s.loc} — ${s.uses.join("/")}, ${s.tests} tests`);}
  }
  if (map.screens.length) {
    lines.push("Screens (elements used after the same click; the elements of one screen belong in ONE Page Object):");
    for (const s of map.screens) {
      const els = s.elements.slice(0, MAX_ELEMENTS).join(", ") + (s.elements.length > MAX_ELEMENTS ? ", …" : "");
      lines.push(`  after ${s.after} (${s.tests} test${s.tests === 1 ? "" : "s"}): ${els}`);
    }
  }
  lines.push(SHARED_COMPONENT_RULES);
  return lines.join("\n");
}

export const SHARED_COMPONENT_RULES = [
  "How to use SUITE_MAP:",
  "  - One Page Object per screen (a page, or a part of a page such as a tab). Do not put elements of different",
  "    screens into one class. Name the class after the screen or component (e.g. UsersPage, CategoriesPage,",
  "    AdminMenu), never after the test.",
  "  - Menu links, tabs and buttons that are used by many tests and are shown on many screens are a SHARED COMPONENT:",
  "    put them in one component class (e.g. AdminMenu, SettingsTabs) with one method per element. The test creates",
  "    the component (new AdminMenu(driver)) and calls its method. A form that many tests use (e.g. login) is one page.",
  "  - If an element of SUITE_MAP is already in EXISTING_PAGE_OBJECTS, call the method of that class. Never copy its",
  "    locator into another class. If no class has it yet, create it in the right component or screen class.",
].join("\n");

// The whole map for one conversion (helper for extension.ts).
export function suiteMapText(project: Project, pagesDirAbs: string): { text: string; map: SuiteMap } {
  const map = buildSuiteMap(originalTestSteps(project, pagesDirAbs));
  return { text: formatSuiteMap(map), map };
}
