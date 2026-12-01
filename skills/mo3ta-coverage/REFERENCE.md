# mo3ta-coverage Reference

## Modes & Engines

| Mode + Engine | Discovery | Traversal | Best For |
| --- | --- | --- | --- |
| `fast` | Changed spec files only (no discovery) | None | Enforcing new/updated tests with every change |
| `smart` + `native` (default) | Naming + `tsconfig`/`jsconfig` + workspace + regex graph | Bounded (`--depth`, default `2`) | Most JS/TS repos and monorepos |
| `smart` + `jest` (opt-in) | Project-local Jest 29/30 HasteFS + `DependencyResolver` | Bounded (`--depth`, default `2`) | Custom `resolver`, `moduleNameMapper`, `__mocks__`, RN extensions, `projects`, `.snap` |
| `full` | `jest --findRelatedTests` | Unbounded | Intentional full-graph expansion |

### Stopping on test failures

When Jest exits non-zero, both the CLI and `check_changed_line_coverage` stop immediately without reading `lcov.info`, printing coverage tables, or writing `--ciReport`. Fix failing tests first, then re-run.

## CLI Options

| Flag | Description | Default |
| --- | --- | --- |
| `--base <branch>` | Git ref to compare against (branch, tag, or commit) | `origin/main` |
| `--lcov <path>` | Path to `lcov.info` | `coverage/lcov.info` |
| `--limit <percent>` | Minimum changed-line coverage percentage (`0`–`100`) | `80` |
| `--files <files...>` | Scan explicit files instead of git diff (space- or comma-separated) | — |
| `--filesFrom <path>` | Read newline-separated file list to scan | — |
| `--mode <mode>` | `fast`, `smart`, or `full` | `smart` |
| `--engine <engine>` | Smart-mode engine: `native` or `jest` | `native` |
| `--depth <number>` | Smart-mode reverse-import depth (`1`–`10`) | `2` |
| `--discoveryWorkers <n>` | Worker count for `--engine jest` (`1`–`16`) | `2` |
| `--fallback <policy>` | When `--engine jest` fails: `error` or `native` | `error` |
| `--explain [bool]` | Print dependency paths for selected tests (`--engine jest`) | `false` |
| `--filter <regex>` | Regex matched against selected spec file paths | — |
| `--jest <value>` | Extra Jest CLI flag (repeatable or comma-separated) | — |
| `--showCovered [bool]` | Show covered changed line numbers in output | `false` |
| `--ci [bool]` | Output markdown table and save to `--ciReport` | `false` |
| `--ciReport <path>` | Output path for CI markdown report | `coverage/mo3ta-coverage-report.md` |
| `--quiet [bool]` | Redirect Jest output to `coverage/mo3ta-coverage-tests.log` | `false` |
| `--dryRun [bool]` | Print selected test files (one per line) and exit | `false` |

## Configuration File (`.mo3ta-coverage.json`)

Persist defaults with `npx mo3ta-coverage config ...`:

Supported keys: `base`, `mode`, `depth`, `engine`, `discoveryWorkers`, `fallback`, `jest`, `filter`, `quiet`.

Precedence: **CLI flags > `.mo3ta-coverage.json` > built-in defaults**.
If `engine: "jest"` is saved in `.mo3ta-coverage.json`, switching to `--mode fast` or `--mode full` ignores it; explicitly passing `--engine jest` with `fast` or `full` exits with an error.

## MCP Server (`mo3ta-coverage-mcp`)

Run via stdio:

```bash
npx -y --package mo3ta-coverage mo3ta-coverage-mcp
```

Tools:
- `list_changed_files` — Lists changed JS/TS files vs `base` (all authors since merge base + staged + unstaged), or an explicit `files` / `filesFrom` list.
- `map_related_tests` — Resolves which test files `fast`, `smart`, or `full` mode would run without running Jest.
- `check_changed_line_coverage` — Runs local Jest (unless `runTests: false`), stops early if tests fail, otherwise parses `lcov.info` and returns per-file uncovered changed lines with source snippets.

Common MCP parameters: `root`, `base`, `files`, `filesFrom`, `mode`, `depth`, `engine`, `discoveryWorkers`, `explain`, `fallback`, `filter`, `jest`, `limit`, `lcov`, `runTests`, `showCovered`, `timeoutMs`, `ciReport`, `useConfig`.

## GitHub Actions

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: MahmoudMabrok/mo3ta-coverage-action@v1
  with:
    base: origin/main
    mode: smart
    depth: 2
    limit: 80
```

## Troubleshooting

- **`INVALID_BASE_REF`**: Run `git fetch` or pass a local ref (`--base main`).
- **`JEST_NOT_FOUND`**: Ensure `node_modules/jest/bin/jest.js` is installed in the target repo; `mo3ta-coverage` uses the project's local Jest binary.
- **`INVALID_JEST_FLAG_FOR_ENGINE`**: With `--engine jest`, avoid conflicting discovery/watch flags like `--findRelatedTests`, `--watch`, `--runTestsByPath`, `--onlyChanged`.
- **No tests selected in `fast` mode**: `fast` mode only runs changed spec files. Add or update a test file in the diff, or switch to `--mode smart`.
