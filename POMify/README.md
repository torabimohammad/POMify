# GT-o-POM

GT-o-POM is a Visual Studio Code extension that generates a **Page Object Model (POM)** structure from:

- Existing **Java Selenium + JUnit 5** end-to-end (E2E) tests.

The extension aims to **reduce manual effort** in creating maintainable UI tests by:
- generating Page Objects + a POM-based JUnit test,
- reusing existing Page Objects when possible (standard matching),
- safely merging code instead of overwriting it (optional safe-merge policy),
- producing a materialization report after each run.

---

## Features

### 1) Convert a Java E2E test to POM + JUnit 5 test
- Extracts actions and locators from a working E2E test
- Produces Page Objects + a clean test that uses Page Object methods.

Command:
- **Convert an E2E .java test in POM structure**  
  `extension.E2E_to_POM`

### 2) Project indexing & Page Object reuse (PO_INDEX)
GT-o-POM scans your workspace and builds a cache of existing Java classes at:

- `<workspace>/.gtopom/poIndex.json`

This index is used to:
- detect existing Page Objects,
- reuse/match them via **standard similarity** (threshold configurable).

### 3) Safe materialization (merge instead of overwrite)
When enabled, the extension tries to **merge non-destructively**:
- add missing imports,
- add missing fields (e.g., locators),
- add missing methods,
while leaving existing code intact.

### 4) Report after generation
After generating files, GT-o-POM shows a summary and a report containing:
- created / merged / overwritten / skipped files,
- basic merge statistics.

### 5) Test meaning check (keep test intent)
A refactored test can compile and pass while checking less than the original. POMify now checks this.

- **Before generation:** POMify reads the original test and lists every step (open URL, click, type, select)
  and every check (assertion: expected value, element, kind of comparison). This list is added to the prompt
  as an `INTENT_CONTRACT`, so the model knows what it must keep.
- **After generation:** POMify reads the refactored test and follows each call into the Page Objects
  (also `@FindBy` fields and fluent chains). It compares the two lists and reports:
  - a **step map**: original step → line in the refactored test → Page Object method,
  - problems: missing steps or checks, changed test data, changed expected values, weaker checks
    (for example `equals` → `contains`, or a fixed table row → "any row"), changed locators,
    calls to methods that do not exist.
- The result (`preserved` / `review` / `violated`) is shown in the notification and in the report.
  The full result is saved as JSON in `.gtopom/intent/<TestName>.json`.

The check reads code only; it does not run the browser. Code is in `src/intent/`. Unit tests: `npm run test:unit`.

---

## Requirements

- **Visual Studio Code**: `^1.103.0`
- **Java project** (recommended): Maven/Gradle structure with `src/test/java`
- **OpenAI API Key** (required)
  - Store it securely with the command **Set OpenAI API Key that must be used for the extension**, or
  - provide it as an environment variable: `OPENAI_API_KEY`

Dependencies shipped with the extension:
- `openai` (Responses API)
- `java-parser` (AST-based indexing & merge helpers)

---

## Extension Settings

This extension contributes the following settings (via `contributes.configuration`):

### Output directories
- `Gherkin_POM.outDir` (default: `src/test/java`) — Output directory for generated POM files (Gherkin)
- `Gherkin_TEST.outDir` (default: `src/test/java`) — Output directory for generated TEST files (Gherkin)
- `E2E_POM.outDir` (default: `src/test/java`) — Output directory for generated POM files (E2E)
- `E2E_TEST.outDir` (default: `src/test/java`) — Output directory for generated TEST files (E2E)

### Base packages
- `Gherkin_POM.basePackage` (default: `pages`) — Package for generated POM files (Gherkin)
- `Gherkin_TEST.basePackage` (default: `tests`) — Package for generated TEST files (Gherkin)
- `E2E_POM.basePackage` (default: `pages`) — Package for generated POM files (E2E)
- `E2E_TEST.basePackage` (default: `tests`) — Package for generated TEST files (E2E)

### OpenAI model
- `API_Engine.model` (default: `gpt-4.1-mini`) — OpenAI model used by the extension
- `gtopom.requestTimeoutMinutes` (default: `10`) — How long to wait for one model answer (`0` = no limit). Slow local models may need more.
- `gtopom.requestRetries` (default: `2`) — How often a failed or timed-out call is sent again. Each retry starts from zero; use `0` for slow local models.

### Materialization behavior
- `gtopom.safeMerge` (default: `true`) — Merge into existing files (non-destructive)
- `gtopom.forceOverwrite` (default: `false`) — Overwrite files instead of merging
- `gtopom.debug` (default: `false`) — Extra logs / debug dumps during materialization
- `gtopom.standardThreshold` (default: `0.72`, range: `0..1`) — Similarity threshold for reusing an existing Page Object

### Test meaning
- `gtopom.intentContract` (default: `true`) — Add the steps and checks of the original test to the prompt
- `gtopom.intentCheck` (default: `true`) — After generation, compare the refactored test with the original and report problems

Turn both off to get the original POMify behaviour (useful for comparisons in experiments).

### Suite context
- `gtopom.pageContext` (default: `true`) — Tell the model which Page Objects already exist: each class once, its
  locators, and the UI steps every public method really does (e.g. `login(String username, String password) -> type
  {username} into id:jsusername; ...`), plus rules for safe reuse. This replaces the JSON index (names only), which
  grows with the suite and can become too big for a local model. Turn it off to send the original JSON index.
- `gtopom.suiteCheck` (default: `true`) — Before any file is written, check the model's answer against the existing
  suite (as it will be after the merge): the test calls a Page Object method or class that does not exist, the test
  reuses an existing method that does other steps (another element), steps of the original test are not done, or the
  answer contains a new version of an existing method (the merge would drop it silently). If there are problems, the
  model is asked **once** more with the exact problem list, and the better of the two answers is used. The problems
  and the second answer are saved in the run record (`.gtopom/runs/`).
- `gtopom.addPageObjectImports` (default: `true`) — After writing, add missing `import <pages>.<Class>;` lines to
  the new tests for every Page Object class they use (no model call).

---

## Usage

### A) Set your API key
Run:
- **Set OpenAI API Key that must be used for the extension** (`extension.setOpenAIKey`)

The key is stored using VS Code **Secret Storage**.

### B) Run on a file
1. Open a `.java` file.
2. Open the Command Palette and run the appropriate GT-o-POM command.

The extension will:
- build/load the PO index cache in `.gtopom/`,
- call the model and parse a strict JSON response,
- write/merge Java files,
- show a report.

---

## Known Issues

- **Some generated files may be skipped** if Java formatting fails during the Prettier guardrail step (check any `.gtopom-debug/` folders near the target files).
- Standard reuse depends on your project conventions (e.g., Page Objects under a `pages` path/package).

---

## Release Notes

### 0.0.1
Initial development version:
- Gherkin → POM generation
- E2E → POM generation
- PO indexing + cache
- Safe merge + report UI

---

## Following extension guidelines

Ensure that you've read through the extension guidelines and follow the best practices for creating your extension.

- [Extension Guidelines](https://code.visualstudio.com/api/references/extension-guidelines)

---

## Working with Markdown

You can author your README using Visual Studio Code. Here are some useful editor keyboard shortcuts:

- Split the editor (`Cmd+\` on macOS or `Ctrl+\` on Windows and Linux).
- Toggle preview (`Shift+Cmd+V` on macOS or `Shift+Ctrl+V` on Windows and Linux).
- Press `Ctrl+Space` (Windows, Linux, macOS) to see a list of Markdown snippets.

---

## For more information

- [Visual Studio Code's Markdown Support](http://code.visualstudio.com/docs/languages/markdown)
- [Markdown Syntax Reference](https://help.github.com/articles/markdown-basics/)

**Enjoy!**
