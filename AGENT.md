# AGENT.md

Guidance for coding agents working in this repository.

## What this project is

`mo3ta-coverage` is a Node.js CLI (published to npm) that:

1. Finds source files changed on the current branch vs a base branch.
2. Finds the test files related to those changed files.
3. Runs Jest only for those tests (or lets Jest expand them).
4. Parses `coverage/lcov.info` and checks coverage of the changed lines.

The primary use case is CI on pull requests: fail only when changed lines are not
covered enough, without running the entire test suite.

## Tech stack

- Node.js ESM (`"type": "module"`), no build step required for normal use.
- `commander` for the CLI.
- Jest 30 for this project's own tests.
- Babel (`@babel/preset-env`) only to transform JS for Jest.
- Runtime code lives in `index.js` and `src/`; `dist/` is not committed.

## Commands

```bash
npm install
npm test                    # jest --coverage

# Basic CLI run from another project
node /path/to/mo3ta-coverage/index.js --mode smart --base origin/main --limit 80

# This repository's CLI options
node index.js --help
```

There is no lint/typecheck/format script. `npm run build` currently outputs
`dist/index.js` from `index.js` only; it is not part of the normal workflow.

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.js` | CLI entry point: option parsing, config file read/write, calls `main()`. |
| `src/options.js` | Centralized CLI option parsing, validation, `CLI > config > defaults` merging, and summary formatting. |
| `src/cli.js` | Orchestration: changed files, test selection, Jest invocation, lcov reporting. |
| `src/api.js` | Programmatic/MCP API (`listChangedFiles`, `mapRelatedTests`, `checkChangedLineCoverage`). |
| `src/fileUtils.js` | File classification and changed-file → test-file mapping. |
| `src/gitUtils.js` | Git repo/base-branch validation. |
| `src/engines/reverseGraph.js` | Reverse dependency graph builder and bounded BFS traversal with path reconstruction. |
| `src/engines/nativeEngine.js` | Default `fast` / `smart` test-plan resolver backed by `src/fileUtils.js`. |
| `src/engines/jestEngine.js` | Opt-in `smart` mode engine: flag validation, worker orchestration, project narrowing, `--explain` shaping. |
| `src/engines/jestLoader.cjs` | Project-local Jest 29/30 package resolver (npm/yarn/pnpm) with leak guard and realpath normalization. |
| `src/engines/jestWorker.cjs` | Isolated CommonJS subprocess running Jest `readConfigs`, `Runtime.createContext`, `DependencyResolver`, `SearchSource`, and `SnapshotResolver`. |
| `src/options.test.js` | Unit tests for `src/options.js` parsers, precedence, warnings, and summary formatting. |
| `src/cli.test.js` | Tests for lcov parsing, changed-line classification, summaries. |
| `src/fileUtils.test.js` | Tests for file filtering, naming conventions, import scanning. |
| `src/engines/reverseGraph.test.js` | Unit tests for `reverseGraph.js`. |
| `src/engines/jestEngine.test.js` | Unit and integration tests for `jestLoader.cjs`, `jestWorker.cjs`, and `jestEngine.js`. |
| `scripts/benchmark-engines.mjs` | Standalone benchmark comparing `nativeEngine`, `jestEngine`, and `jest --findRelatedTests --listTests --json`. |
| `skills/mo3ta-coverage/` | Agent Skill (`SKILL.md` and `REFERENCE.md`) installable via `npx skills add MahmoudMabrok/mo3ta-coverage`. |
| `jest.config.json` | Jest config: `**/src/**/*.test.js`, node env, babel-jest transform. |
| `.github/workflows/dependency-audit.yml` | Daily dependency security audit; opens/updates a tracked issue on findings. |
| `.github/scripts/audit-open-issue.mjs` | Issue manager for the audit workflow (`gh` CLI). |
| `.mo3ta-coverage.json` | Optional per-project config (gitignored here). |

## Execution flow

```text
index.js
  └─ main(options)                         src/cli.js
       ├─ verifyGitRepoExists()            src/gitUtils.js
       ├─ getExplicitFiles(options)        --files / --filesFrom, or
       ├─ getChangedFiles(base)            merge-base diff + working tree, all authors
       ├─ dryRun(files, mode, depth, filter)  --dryRun: print the would-run (filtered) test list, exit 0
        ├─ runRelatedTests(files, mode, depth, jestFlags)
       │    └─ npx jest ... --coverage [--jest flags]
       └─ reportUncoveredChangedLines(...)
            ├─ parseLcov(path)
            ├─ getChangedLines(file, base) git diff -U0
            ├─ classifyChangedLineCoverage(...)
            └─ exit 1 when overall coverage < limit
```

### Changed-file detection

`getChangedFiles()` unions:

- files changed between `merge-base HEAD <base>` and `HEAD` (all authors),
- unstaged changes,
- staged changes.

It keeps only `.js/.ts/.jsx/.tsx` and drops `node_modules`, `coverage`, `dist`,
`build`, and `.git` paths. Paths are relative to `process.cwd()`.

When `--files` or `--filesFrom` is provided, `getExplicitFiles()` normalizes the
list (comma/space separated, relative or absolute, de-duplicated) and auto
detection is skipped. Changed lines for those files are still computed against
`--base`, because `git diff -U0 <base> -- <file>` drives the coverage check.

### Modes

- `fast`: changed spec files only (no naming-convention lookup, no import scan,
  no dependency traversal). Forces adding or updating tests alongside changes.
- `smart` (default): naming-convention matches **plus** a reverse-dependency
  search over the import graph, limited by `--depth` (default `2`). Supports
  two discovery engines via `--engine`:
  - `native` (default): uses `src/engines/nativeEngine.js` + `src/fileUtils.js`
    (regex import scanner + `tsconfig`/`jsconfig` + workspace `package.json`
    resolution).
  - `jest` (opt-in): uses `src/engines/jestEngine.js` + `jestLoader.cjs` +
    `jestWorker.cjs` to run Jest 29/30's own `HasteFS`, `DependencyResolver`,
    `SearchSource`, and `SnapshotResolver` in an isolated subprocess, then
    runs bounded BFS via `src/engines/reverseGraph.js`.
- `full`: passes the changed source and test files to
  `jest --findRelatedTests`, letting Jest do unbounded traversal.

Depth semantics for `smart`: one edge = an import. `--depth 1` finds test files
that import the changed file directly. `--depth 2` also finds test files that
import a module which imports the changed file.

### Smart-mode Jest engine architecture (`src/engines/`)

- **CommonJS worker subprocess (`jestLoader.cjs` + `jestWorker.cjs`)**:
  `jestEngine.js` writes a JSON request to a temp directory (`0o700`) and spawns
  `jestWorker.cjs` via `execFileSync(process.execPath, [WORKER_PATH, reqPath, resPath])`.
  Using `.cjs` files avoids `babel-jest` + `import.meta.url` transformation
  issues in this repo's test suite and lets `createRequire` resolve Jest 29/30
  packages (`jest`, `jest-cli`, `@jest/core`, `jest-config`, `jest-runtime`,
  `jest-resolve-dependencies`, `jest-snapshot`) directly from the target repo's
  `package.json` across npm, yarn, and pnpm symlinked layouts—while refusing to
  leak `mo3ta-coverage`'s own `node_modules` (`isLeakingPackageRootModules`).
- **macOS realpath normalization**: `jestLoader.cjs` (`realpathOrClosest`) and
  `jestWorker.cjs` normalize `root` and file paths with `fs.realpathSync` so
  macOS `/var` -> `/private/var` symlinks match Jest's internal HasteFS keys.
- **Multi-project (`selectProjects` / `ignoreProjects`) handling**:
  `jestWorker.cjs` honors `--projects`, `--selectProjects`, and `--ignoreProjects`
  passed through `--jest` (`extractDiscoveryJestArgs`) via `selectProjectConfigs()`.
  When multiple Jest projects are configured and no explicit `--selectProjects`
  or `--ignoreProjects` was passed, `resolveJestPlan()` narrows execution with
  `--selectProjects <names...>` to only projects with matched tests (or emits a
  warning if any active project lacks `displayName`).
- **`--runTestsByPath` execution & incompatible flags**:
  `resolveJestPlan()` builds `executionJestArgs` with
  `--passWithNoTests --coverageReporters=lcovonly --coverage --runTestsByPath ...testsToRun`
  (omitting `--coverageReporters=lcovonly` when the caller passes `--coverageReporters`).
  All modes (`fast`, `smart`, `full`) default `--coverageReporters=lcovonly` before `--coverage`
  so Jest writes `lcov.info` without printing its console coverage table and `yargs` array
  parsing does not consume positional test paths. `validateJestEngineFlags()` rejects
  `INCOMPATIBLE_JEST_FLAGS` (such as
  `--findRelatedTests`, `--watch`, `--watchAll`, `--listTests`, `--showConfig`,
  `--clearCache`, `--runTestsByPath`, `--onlyChanged`, `-o`, etc.).
- **Error codes**:
  - `JEST_NOT_FOUND`: Jest is missing in the target repo (or would leak from `PACKAGE_ROOT`).
  - `JEST_UNSUPPORTED_VERSION`: Jest major is not 29 or 30, or required internal APIs are missing.
  - `JEST_CONFIG_ERROR`: `buildArgv` / `readConfigs` failed or project selection left zero projects.
  - `INVALID_JEST_FLAG_FOR_ENGINE`: Caller passed a flag in `INCOMPATIBLE_JEST_FLAGS`.
  - `JEST_DISCOVERY_TIMEOUT`: `jestWorker.cjs` exceeded `discoveryTimeoutMs`.
  - `JEST_DISCOVERY_FAILED`: Worker crashed, timed out without output, or returned malformed JSON.

### Spec filter

`--filter <regex>` (CLI, config `"filter"`, or the API/MCP `filter` argument)
compiles to a regex via `parseFilter()` and is applied to the **final** list
of selected spec paths by `filterTestFiles()` inside `resolveTestPlan()`.
`resolveTestPlan` returns both `allTestsToRun` (before the filter) and
`testsToRun` (after it); `logFilteredTestFiles()` prints both lists so the
user can validate the regex. An invalid regex throws
`INVALID_FILTER`, which `main()` turns into exit 1. In `full` mode the regex
is also appended to Jest's args as `--testPathPatterns` (skipped when the
caller already supplied a Jest path pattern via `--jest`). Config values are
merged in `index.js` before `main()`.

### Coverage reporting

- `parseLcov()` absolutizes `SF:` paths.
- Changed lines are the added line numbers from `git diff -U0 <base> -- <file>`.
- Only lines present in lcov (`DA:`) are counted; imports/comments are ignored.
- The overall ratio is computed across all changed, coverable lines.
- A missing lcov file exits with code 1; below-limit coverage exits with code 1.
- `main()` wraps everything and exits 1 on unexpected errors.

## Conventions

- Use ESM `import`/`export`; no CommonJS in `src/`.
- Keep functions small, pure where possible, and exported only when tested.
- File-path logic uses `fs`/`path` and must work with both relative git paths and
  absolute lcov paths.
- Walkers skip `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`,
  `.turbo`, and dot-directories (`SKIP_DIRS` plus the dot-prefix check).
- Import parsing is regex-based (`IMPORT_SPECIFIER_RE`), intentionally
  dependency-free. It handles `import`, `export ... from`, `require`, dynamic
  `import()`, and `jest.mock()`.
- Test files are recognized by `(\.test|\.spec)\.(js|ts|jsx|tsx)$`.
- New behavior in `src/fileUtils.js` or `src/cli.js` should come with tests in
  the matching `*.test.js` file.
- Do not add runtime dependencies without a clear need; the package ships only
  `commander`.
- All dependencies in `package.json` are pinned to exact versions (no `^`/`~`);
  transitive fixes go through `overrides`. `npm audit` must be clean before
  dependency changes are merged.

## Gotchas

- `findTestFilesForSource` and `findRelatedTestFilesBySource` return paths
  relative to the scan root; `findTestFilesByImport` also accepts a `root` for
  tests using temp fixtures.
- Import-graph and test-file scans (along with the resolver context: `tsconfig`/`jsconfig` `paths` and workspace `package.json` map) are cached per root for the lifetime of the process; `clearScanCaches()` resets all of them. Tests must use a fresh temp directory per fixture (they do).
- Non-relative specifier resolution resolves `tsconfig.json`/`tsconfig.base.json`/`jsconfig.json` `paths` & `baseUrl` (with `extends`) first, then workspace `package.json` names (`exports`/`source`/`module`/`main`, mapping `dist/`/`build/` to `src/`), and finally falls back to heuristic `@/` / `~/` / `@scope/path` suffix matching. Over-matching is acceptable (it may run extra tests) but under-matching is not.
- `runRelatedTests` exits the process (`exit(0)`/`exit(1)`) rather than throwing.
- Extra Jest flags come from `--jest` (repeatable or comma-separated, parsed by
  `parseJestArgs`) and are appended after the selected test files in
  `resolveTestPlan`. `.mo3ta-coverage.json` can store a `jest` array as a default;
  a CLI `--jest` overrides it. The API/MCP path reads the same `jest` option.
- The API's captured run (`buildCapturedJestArgs`) adds `--runInBand` for
  timeout control, but drops it when the caller passes `--maxWorkers`/`-w`/`-i`
  because Jest rejects `--runInBand` together with `--maxWorkers`.
- `--dryRun` must keep stdout a clean one-path-per-line list (other tools
  consume it); informational messages go to stderr, including the
  before/after filter log (`dryRun` receives the filter and prints the log
  via `console.error`).
- `--quiet [bool]` (CLI or `.mo3ta-coverage.json` `"quiet"`) redirects Jest
  stdout/stderr in `runJest` to `coverage/mo3ta-coverage-tests.log` (via a file
  descriptor, avoiding pipe buffer limits) and prints the resolved log file path
  to the terminal.
- The config subcommand writes `.mo3ta-coverage.json` in `process.cwd()`.
- CLI options with commander defaults (`mode`, `depth`) override config unless
  you check `program.getOptionValueSource(...) === 'cli'`.
- Git and Jest are always invoked with argument arrays (`execFileSync`),
  never through a shell, so refs and file paths cannot inject commands.
  `--base` values are validated with `git rev-parse --verify` before use;
  file paths in `git diff` are protected by the `--` pathspec separator.
