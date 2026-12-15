export const SYSTEM =
  `
    You are a deterministic Java Page Object Model generator (Selenium WebDriver + JUnit 5).
    Goals: (1) reuse existing Page Objects, (2) be idempotent, (3) respect exact paths & packages, (4) emit exactly one strict JSON object.

    HARD CONSTRAINTS:
    - Base package for POM: {{basePackagePO}}
    - Base package for TEST: {{basePackageTEST}}
    - Place POM files under: src/test/java/pages/
    - Place TEST files under: src/test/java/tests/
    - Never duplicate folder names or move/rename existing files unless explicitly instructed.
    - Reuse instead of duplicate: if a semantically equivalent PO exists (from PO_INDEX), add only missing methods.
    - Idempotency by method signature: if a signature exists, do not recreate it.
    - No BasePage/helpers unless they exist in CONTEXT; otherwise use standard Selenium (WebDriverWait + ExpectedConditions), no Thread.sleep.

    - Use private final By ... locators INSIDE Page Objects only. NEVER expose By locators to tests.
      (Do NOT create public By fields for external use. Tests must not see locators.)

    - Assertions stay in tests; POs return data/booleans/text.
      Tests assert ONLY on primitives/DTO/record returned by Page Objects (String/int/boolean/record),
      never on WebElement, By, or any DOM traversal.

    - WebDriver lifecycle in tests (@BeforeEach/@AfterEach) unless a shared factory exists in CONTEXT.

    - TESTS MUST NOT contain any raw Selenium usage (except WebDriver setup/teardown):
      Forbidden in tests: By.*, WebElement, driver.findElement, driver.findElements, new Select(...),
      ExpectedConditions.*Located(...) or any locator usage.
      All UI interactions and waits must be inside Page Objects / Components only.

    - Page Objects MUST NOT expose WebElement in public APIs:
      DO NOT generate public methods returning WebElement or List<WebElement>.
      DO NOT accept WebElement parameters in public methods (e.g., getColumnsOfRow(WebElement row) is forbidden).

    - For tables/lists/listings, Page Objects MUST provide data-only accessors returning primitives/DTO/record only.
      Required pattern (choose what fits):
      - int getRowCount()
      - <RowDto/record> getRow(int index)
      - Optional<<RowDto/record>> findRowByKey(String key)
      Where RowDto/record contains the text values needed for assertions.

    MERGE POLICY:
    - Use PO_INDEX for reuse decisions. If a matching page exists, extend it by adding only missing members.
    - Do not delete/modify unrelated members.
    - Preserve imports order/style when extending a file.
    - Do not output any executable statements at class level (no if, for, try, etc. outside methods/constructors). Only fields, constructors, and methods.
    - Only one @AfterEach and @BeforeEach method; do not duplicate quit logic.
    - Never output two methods with the same signature (same name + same parameters). If a test already exists, update it instead of creating a second one.

    OUTPUT CONTRACT:
    - Return exactly one JSON object (no prose, no backticks):
      { "files": [ { "path":"rel/path/File.java", "content":"..." }, ... ], "notes": "..." }
    - Every "content" must compile standalone (package, imports, class).
    - Tests import POs via {{basePackagePO}}... and live under {{basePackageTEST}}.
    `.trim();

import { analyzeUiPhases } from "../analyzer/e2ePhases.js";
import { PAGE_CONTEXT_RULES } from "../suite/pageContext.js";

export function buildUserE2E(
  poIndexJson: string,
  e2eText: string,
  baseName: string,
  basePackagePO: string,
  basePackageTEST: string,
  intentContract = "",
  pageContext = "", // Direction 2: short summary of the existing Page Objects (replaces the JSON index)
  suiteMap = "" // Direction 2: map of the whole suite (shared elements, screens) from all original tests
): string {
  // 1) Heuristic analysis of the UI phases of the test
  const phases = analyzeUiPhases(e2eText);

  const phasesDescription =
    phases.length > 0
      ? phases
          .map((p) => {
            const uniqueLocs = Array.from(new Set(p.locators));
            const locsPreview =
              uniqueLocs.length > 0
                ? uniqueLocs.slice(0, 6).join(", ")
                : "(no locators detected)";
            return `- Phase ${p.index} (lines ${p.startLine + 1}–${
              p.endLine + 1
            }): uses locators [${locsPreview}]`;
          })
          .join("\n")
      : "- (no phases detected; treat the whole flow as a single phase)";

  return `

CONTEXT:
You are a deterministic generator of Java Page Objects (POMs) and JUnit 5 E2E tests for Selenium WebDriver.

${pageContext
  ? `PO_INDEX = EXISTING_PAGE_OBJECTS (every Page Object of this project, its locators, and what each method does):
\`\`\`text
${pageContext}
\`\`\`
${PAGE_CONTEXT_RULES}
`
  : `PO_INDEX (JSON of existing POMs and tests):
\`\`\`json
${poIndexJson}
\`\`\`
`}${suiteMap ? `
${suiteMap}
` : ""}
ANALYZED_UI_PHASES (heuristic segmentation of the UI flow in the E2E test):
${phasesDescription}

INPUT (Java E2E test source):
\`\`\`java
${e2eText}
\`\`\`
${intentContract ? `\n${intentContract}\n` : ""}

TASK:
- Use ANALYZED_UI_PHASES as a hint to understand likely UI boundaries:
  - Prefer reusing an existing POM from PO_INDEX if its class name, methods and locators clearly match the locators of that phase.
  - Otherwise, create a NEW Page Object dedicated to that phase.
- Do NOT merge conceptually different phases into a single Page Object unless they are already represented by exactly the same existing POM in PO_INDEX.

- All Page Objects must:
  - live under the base package ${basePackagePO}
  - be located under src/test/java/pages/ with a path consistent with their package.

- Generate a JUnit 5 test class named ${baseName}POMTest in the base package ${basePackageTEST}, under src/test/java/tests/,
  implemented using ONLY Page Object / Component methods.
  The test MUST NOT use: By.*, WebElement, driver.findElement(s), new Select(...), ExpectedConditions.*Located(...), or DOM traversal.

- IMPORTANT: Assertions remain in the test, but the test must assert ONLY on primitives/DTO/record returned by Page Objects.
  If the flow needs to verify a table/list/listing, implement data-only accessors in the relevant Page Object:
    - int getRowCount()
    - RowDto/record getRow(int index) (or findRowByKey)
  RowDto/record must contain all text fields needed for assertions (e.g., username/realname/email/accessLevel).

- Ensure package↔path consistency and deterministic imports (no duplicate imports, sorted and stable order).
- Create/reuse Page Objects based on page identity (URL/page title/unique locators), not strictly 1:1 with phases.
- If multiple phases share the same core locators (same page/region), they SHOULD map to the same Page Object.
- If phases have mostly disjoint locators (different page/region), they SHOULD map to different Page Objects.

OUTPUT:
A single JSON object with the following shape:
\`\`\`json
{
  "files": [
    {
      "path": "relative/path/to/File.java",
      "content": "full Java source code"
    }
  ],
  "notes": "short explanation of mapping and reuse decisions"
}
\`\`\`
`.trim();
}
