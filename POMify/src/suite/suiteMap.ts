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
//   - screens: which elements belong to the same page -> one Page Object per screen.
// The map is the same for every test of the suite, so every conversion gets the same design hints.
//
// Screens (second version, after run 08): the model did not follow "one Page Object per screen", so POMify
// now also splits the classes itself (screenSplit.ts) with the same screens. Rules, all from the test steps:
//   1. a click on a LINK opens a new screen (linkText, or an xpath that ends with an <a>); tabs and buttons do not;
//   2. text links that many tests click, or that are clicked on the first page after the start page (the page
//      after login), are the MENU: one shared component class (NavigationMenu);
//   3. every other element belongs to the screen where it is used most (reads count half);
//      a link belongs to the screen where it is clicked, not to the screen it opens.
// Checked against the human Page Objects of 5 BEWT apps (pair F1): old screens 0.28-0.46, new screens 0.53-0.61 (docs/12).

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
  key: string; // START, MENU, or the link that opens the screen (e.g. "linkText:Users")
  name: string; // suggested Page Object class name, e.g. "UsersPage", "NavigationMenu"
  tests: number; // how many tests use the screen
  elements: string[];
}

export interface SuiteMap {
  tests: string[];
  shared: SharedElement[];
  screens: Screen[];
  screenOf: Map<string, string>; // element -> screen key
  multi: Set<string>; // elements used on more than one screen (e.g. the same Save button id on two forms)
}

export const START = "START";
export const MENU = "MENU";
const HOME = "HOME"; // the first page after the start page (e.g. after login); its elements count for START
export const MENU_CLASS = "NavigationMenu";

const MAX_SCREENS = 14;
const MAX_ELEMENTS = 8;

// Minimum number of tests that use an element before we call it "shared".
export function sharedThreshold(testCount: number): number {
  return testCount >= 6 ? 3 : 2;
}

const isTextLink = (loc: string) => /^(linkText|partialLinkText):/.test(loc);
export const isLink = (loc: string) => isTextLink(loc) || /^xpath:.*\/a(\[\d+\])?$/.test(loc);
const isClick = (s: MapStep) => s.act === "click" || s.act === "submit";
// links to different rows of the same table open the same kind of screen: ignore the row number
export const screenKey = (loc: string) => (loc.startsWith("xpath:") ? loc.replace(/\btr\[\d+\]/g, "tr") : loc);

// Pure part (unit tested): tests with their steps in order -> shared elements and screens.
export function buildSuiteMap(tests: { name: string; steps: MapStep[] }[]): SuiteMap {
  const empty: SuiteMap = { tests: tests.map((t) => t.name), shared: [], screens: [], screenOf: new Map(), multi: new Set() };
  if (tests.length < 3) {return empty;}
  const usedBy = new Map<string, Set<string>>();
  const uses = new Map<string, Set<string>>();
  const linkTests = new Map<string, Set<string>>();
  for (const t of tests) {
    for (const s of t.steps) {
      (usedBy.get(s.loc) ?? usedBy.set(s.loc, new Set()).get(s.loc)!).add(t.name);
      (uses.get(s.loc) ?? uses.set(s.loc, new Set()).get(s.loc)!).add(s.act);
      if (isClick(s) && isTextLink(s.loc)) {(linkTests.get(s.loc) ?? linkTests.set(s.loc, new Set()).get(s.loc)!).add(t.name);}
    }
  }
  const min = sharedThreshold(tests.length);
  const shared = [...usedBy.entries()]
    .filter(([, ts]) => ts.size >= min)
    .map(([loc, ts]) => ({ loc, tests: ts.size, uses: [...uses.get(loc)!].sort() }))
    .sort((a, b) => b.tests - a.tests || a.loc.localeCompare(b.loc));
  const sharedMenu = new Set([...linkTests].filter(([, ts]) => ts.size >= min).map(([loc]) => loc));

  // votes: element -> screen key -> weight; tests: screen key -> tests
  const votes = new Map<string, Map<string, number>>();
  const screenTests = new Map<string, Set<string>>();
  const order: string[] = [];
  const vote = (loc: string, key: string, w: number, test: string) => {
    if (!votes.has(loc)) {
      votes.set(loc, new Map());
      order.push(loc);
    }
    const m = votes.get(loc)!;
    m.set(key, (m.get(key) ?? 0) + w);
    (screenTests.get(key) ?? screenTests.set(key, new Set()).get(key)!).add(test);
  };
  const keyLoc = new Map<string, string>(); // screen key -> the link that opens it (first one seen)
  for (const t of tests) {
    let screen = START;
    for (const s of t.steps) {
      const here = screen === HOME ? START : screen;
      if (s.act === "read") {
        vote(s.loc, here, 0.5, t.name);
        continue;
      }
      if (isClick(s) && isLink(s.loc)) {
        const menu = isTextLink(s.loc) && (sharedMenu.has(s.loc) || screen === HOME);
        vote(s.loc, menu ? MENU : here, menu ? 100 : 1, t.name);
        screen = screenKey(s.loc);
        if (!keyLoc.has(screen)) {keyLoc.set(screen, s.loc);}
        continue;
      }
      vote(s.loc, here, 1, t.name);
      if (isClick(s) && screen === START) {screen = HOME;}
    }
  }
  const screenOf = new Map<string, string>();
  const multi = new Set<string>();
  for (const loc of order) {
    let best = "";
    let w = -1;
    for (const [k, v] of votes.get(loc)!) {
      if (v > w) {
        best = k;
        w = v;
      }
    }
    screenOf.set(loc, best);
    // also used on another screen (at least one action or two reads there)?
    if (best !== MENU && [...votes.get(loc)!].some(([k, v]) => k !== best && v >= 1)) {multi.add(loc);}
  }
  const byKey = new Map<string, string[]>();
  for (const [loc, key] of screenOf) {(byKey.get(key) ?? byKey.set(key, []).get(key)!).push(loc);}

  // names: menu, start page, then screens in order of their opening link
  const names = new Map<string, string>();
  const used = new Set<string>();
  const unique = (n: string) => {
    let out = n;
    for (let i = 2; used.has(out); i++) {out = `${n.replace(/Page$/, "")}${i}Page`;}
    used.add(out);
    return out;
  };
  const nameOf = (key: string, depth = 0): string => {
    if (names.has(key)) {return names.get(key)!;}
    let n: string;
    if (key === MENU) {n = MENU_CLASS;}
    else if (key === START) {n = (byKey.get(START) ?? []).some((l) => /pass/i.test(l)) ? "LoginPage" : "StartPage";}
    else {
      const text = /^(?:linkText|partialLinkText):(.*)$/.exec(key)?.[1];
      if (text && /^[A-Za-z][A-Za-z\s-]*$/.test(text.trim())) {
        n = `${pascal(text)}Page`;
      } else {
        // a link in a table row or a link with data in its text (e.g. "Category001"): the detail page of the
        // screen where the link is clicked
        const parent = screenOf.get(keyLoc.get(key) ?? key);
        const pn = parent && parent !== key && depth < 5 ? nameOf(parent, depth + 1) : "";
        n = pn && pn !== MENU_CLASS ? `${pn.replace(/Page$/, "").replace(/(Detail)?\d*$/, "")}DetailPage` : "DetailPage";
      }
    }
    n = unique(n);
    names.set(key, n);
    return n;
  };
  const screens: Screen[] = [...byKey.entries()].map(([key, elements]) => ({
    key,
    name: nameOf(key),
    tests: screenTests.get(key)?.size ?? 0,
    elements,
  }));
  screens.sort((a, b) => (a.key === MENU ? -1 : b.key === MENU ? 1 : b.tests - a.tests || b.elements.length - a.elements.length));
  return { tests: tests.map((t) => t.name), shared, screens, screenOf, multi };
}

const STOP_WORDS = new Set(["a", "an", "the", "of", "to"]);
function pascal(text: string): string {
  const words = text.split(/[^A-Za-z]+/).filter((w) => w && !STOP_WORDS.has(w.toLowerCase())).slice(0, 4);
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join("") || "Screen";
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
    lines.push("Elements used by many tests (each one must exist only ONCE in the whole suite, except where noted):");
    for (const s of map.shared) {lines.push(`  ${s.loc} — ${s.uses.join("/")}, ${s.tests} tests${map.multi.has(s.loc) ? " (on several screens: each of these screens has its own)" : ""}`);}
  }
  const shown = map.screens.filter((s) => s.elements.length >= 2 || s.key === MENU).slice(0, MAX_SCREENS);
  if (shown.length) {
    lines.push("Screens (the elements of one screen belong in ONE Page Object, with this class name):");
    for (const s of shown) {
      const els = s.elements.slice(0, MAX_ELEMENTS).join(", ") + (s.elements.length > MAX_ELEMENTS ? ", …" : "");
      const what = s.key === MENU ? "shared menu component" : s.key === START ? "start page" : `opened by click ${s.key}`;
      lines.push(`  ${s.name} (${what}, ${s.tests} test${s.tests === 1 ? "" : "s"}): ${els}`);
    }
  }
  lines.push(SHARED_COMPONENT_RULES);
  return lines.join("\n");
}

export const SHARED_COMPONENT_RULES = [
  "How to use SUITE_MAP:",
  "  - One Page Object per screen, named as in SUITE_MAP (if that class already exists, add to it). Do not put",
  "    elements of different screens into one class, and never name a class after the test.",
  `  - Menu links used on many screens are a SHARED COMPONENT (${MENU_CLASS}): one method per link. The test creates`,
  `    the component (new ${MENU_CLASS}(driver)) and calls its method. A form that many tests use (e.g. login) is one page.`,
  "  - If an element of SUITE_MAP is already in EXISTING_PAGE_OBJECTS, call the method of that class. Never copy its",
  "    locator into another class. If no class has it yet, create it in the right component or screen class.",
  "    Exception: an element marked \"on several screens\" (e.g. a Save button). Write it in the class of the screen",
  "    that the test is on, and do not use the class of another screen for it.",
  "  - POMify moves methods that are in the wrong class to the class of their screen after your answer.",
].join("\n");

// The whole map for one conversion (helper for extension.ts).
export function suiteMapText(project: Project, pagesDirAbs: string): { text: string; map: SuiteMap } {
  const map = buildSuiteMap(originalTestSteps(project, pagesDirAbs));
  return { text: formatSuiteMap(map), map };
}
