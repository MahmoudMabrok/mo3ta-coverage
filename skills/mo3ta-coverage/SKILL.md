---
name: mo3ta-coverage
description: Run Jest tests for changed JS/TS files and check changed-line coverage against a base git ref using mo3ta-coverage CLI or MCP tools. Use when checking PR diff coverage, finding uncovered changed lines, selecting related Jest specs, configuring mo3ta-coverage modes or engines, or adding tests to meet a coverage threshold.
---

# mo3ta-coverage

Run targeted Jest tests for changed JS/TS files and verify changed-line coverage from `lcov.info` against a threshold (default `80%`).

## Quick start

```bash
# Default smart mode (naming + reverse-import walk, depth 2)
npx mo3ta-coverage --base origin/main --limit 80

# Preview which spec files would run without executing Jest
npx mo3ta-coverage --base origin/main --dryRun true

# Fast mode: run only changed spec files (enforces adding/updating tests)
npx mo3ta-coverage --mode fast --base origin/main
```

## Choosing a mode

- `fast` — Runs only spec files present in the current diff (no source-to-test discovery). Use to enforce adding or updating tests with every code change.
- `smart` (default) — Naming conventions plus reverse-import traversal bounded by `--depth` (default `2`). Supports `--engine native` (default, zero-dependency) and `--engine jest` (uses project-local Jest 29/30 HasteFS + `DependencyResolver`, `--explain`, `--fallback native`).
- `full` — Delegates changed files directly to `jest --findRelatedTests` (unbounded traversal).

If Jest tests fail, `mo3ta-coverage` stops immediately and skips the coverage check. Fix failing tests before grading coverage.

## Standard coverage-fix workflow

1. **Inspect changed files** (or pass `--files` / `--filesFrom` for an explicit list):
   - MCP: `list_changed_files({ base: "origin/main" })`
   - CLI: `npx mo3ta-coverage --base origin/main --dryRun true`
2. **Verify test selection** before running Jest:
   - MCP: `map_related_tests({ base: "origin/main", mode: "smart" })`
   - Narrow noisy runs with `--filter "<regex>"` or inspect paths with `--engine jest --explain`.
3. **Run tests and check changed-line coverage**:
   - MCP: `check_changed_line_coverage({ base: "origin/main", limit: 80 })`
   - CLI: `npx mo3ta-coverage --base origin/main --limit 80 --quiet`
4. **Close coverage gaps**:
   - If `testsFailed` is true, fix the failing tests first (coverage is not evaluated on failed runs).
   - If coverage is below `--limit`, inspect the reported uncovered changed lines, add targeted tests, and re-run until passing.

## Common flags

```bash
# Use Jest's own module resolver (moduleNameMapper, custom resolvers, __mocks__, .snap)
npx mo3ta-coverage --mode smart --engine jest --depth 2 --base origin/main

# Filter selected specs and forward extra Jest flags
npx mo3ta-coverage --base origin/main --filter "src/__tests__/auth" --jest --maxWorkers=2

# CI markdown table output + quiet Jest logs
npx mo3ta-coverage --base origin/main --ci --ciReport coverage/report.md --quiet

# Persist project defaults to .mo3ta-coverage.json
npx mo3ta-coverage config --base origin/main --mode smart --depth 2
```

## Detailed reference

For all CLI options, `.mo3ta-coverage.json` keys, MCP tool schemas, GitHub Actions setup, and troubleshooting, see [REFERENCE.md](REFERENCE.md).
