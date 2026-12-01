import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { exit } from 'process';
import { verifyBaseBranchExists, verifyGitRepoExists } from './gitUtils.js';
import jestLoader from './engines/jestLoader.cjs';
import { resolveNativePlan } from './engines/nativeEngine.js';
import { resolveJestPlan } from './engines/jestEngine.js';
import {
  getJsOnlyFiles,
  separateSourceAndTestFiles
} from './fileUtils.js';
import {
  formatOptionsSummary,
  OPTION_DEFAULTS,
  parseBooleanOption,
  parseIntInRange,
  parseLimitOption
} from './options.js';

// Set when Jest exits non-zero. `main` resets it so a later in-process call
// does not inherit the previous failure. The CLI process still exits.
let testsFailed = false;
let lastTestLogPath = null;

export const DEFAULT_TEST_LOG_PATH = path.join('coverage', 'mo3ta-coverage-tests.log');

/**
 * Resolves the log file path used when `--quiet` redirects Jest output.
 * @param {string} [logPath]
 * @param {string} [root]
 * @returns {string}
 */
export function resolveTestLogPath(logPath = DEFAULT_TEST_LOG_PATH, root = process.cwd()) {
  return path.resolve(root, logPath || DEFAULT_TEST_LOG_PATH);
}

export function main(options) {
  // A single CLI process exits after one run. Reset anyway so an in-process
  // caller does not inherit a failure from an earlier invocation.
  testsFailed = false;
  lastTestLogPath = null;
  try {
    // Check if current directory is a git repository
    verifyGitRepoExists();

    const BASE_BRANCH = options.base || OPTION_DEFAULTS.base;
    const LCOV_PATH = options.lcov || OPTION_DEFAULTS.lcov;
    const COVERAGE_LIMIT = parseLimitOption(options.limit ?? OPTION_DEFAULTS.limit);
    const SHOW_COVERED = parseBooleanOption(options.showCovered ?? OPTION_DEFAULTS.showCovered, 'showCovered');
    const MODE = String(options.mode || OPTION_DEFAULTS.mode).toLowerCase();
    const DEPTH = MODE === 'smart'
      ? parseIntInRange(options.depth ?? OPTION_DEFAULTS.depth, 1, 10, 'depth')
      : null;
    const ENGINE = MODE === 'smart' ? (options.engine || OPTION_DEFAULTS.engine) : null;
    const DISCOVERY_WORKERS = parseIntInRange(
      options.discoveryWorkers ?? OPTION_DEFAULTS.discoveryWorkers,
      1,
      16,
      'discoveryWorkers'
    );
    const EXPLAIN = parseBooleanOption(options.explain ?? OPTION_DEFAULTS.explain, 'explain');
    const FALLBACK = options.fallback || OPTION_DEFAULTS.fallback;
    const DRY_RUN = parseBooleanOption(options.dryRun ?? OPTION_DEFAULTS.dryRun, 'dryRun');
    const QUIET = parseBooleanOption(options.quiet ?? OPTION_DEFAULTS.quiet, 'quiet');
    const CI = parseBooleanOption(options.ci ?? OPTION_DEFAULTS.ci, 'ci');
    const CI_REPORT_PATH = options.ciReport
      ? path.resolve(options.ciReport)
      : path.resolve(OPTION_DEFAULTS.ciReport);
    const JEST_FLAGS = parseJestArgs(options.jest);
    const FILTER = parseFilter(options.filter);
    const engineOptions = {
      engine: ENGINE,
      discoveryWorkers: DISCOVERY_WORKERS,
      explain: EXPLAIN,
      fallback: FALLBACK
    };

    // In dry run, stdout must stay a clean one-path-per-line list, so
    // diagnostics go to stderr instead of stdout.
    const infoLog = DRY_RUN ? console.error : console.log;

    infoLog(formatOptionsSummary({
      base: BASE_BRANCH,
      lcov: LCOV_PATH,
      limit: COVERAGE_LIMIT,
      showCovered: SHOW_COVERED,
      mode: MODE,
      engine: ENGINE,
      depth: DEPTH,
      discoveryWorkers: DISCOVERY_WORKERS,
      explain: EXPLAIN,
      fallback: FALLBACK,
      dryRun: DRY_RUN,
      quiet: QUIET,
      testLogPath: QUIET ? resolveTestLogPath() : null,
      ci: CI,
      ciReport: CI_REPORT_PATH,
      jestFlags: JEST_FLAGS,
      filterSource: FILTER ? FILTER.source : null
    }));

    const explicitFiles = getExplicitFiles(options);
    let changedFiles;

    if (explicitFiles.length > 0) {
      // A base branch is still needed to compute the changed lines of each file.
      verifyBaseBranchExists(BASE_BRANCH);
      infoLog(`Scanning ${explicitFiles.length} explicitly provided file(s) (git changed-file detection skipped):\n${explicitFiles.join('\n')}`);
      changedFiles = explicitFiles;
    } else {
      changedFiles = getChangedFiles(BASE_BRANCH, infoLog, process.cwd(), {
        includeSnapshots: MODE === 'smart' && ENGINE === 'jest'
      });
    }

    if (DRY_RUN) {
      dryRun(changedFiles, MODE, DEPTH, FILTER, JEST_FLAGS, engineOptions);
      return;
    }

    runRelatedTests(changedFiles, MODE, DEPTH, JEST_FLAGS, FILTER, engineOptions, { quiet: QUIET });

    if (testsFailed) {
      if (lastTestLogPath) {
        console.error(`\n❌ Stopping because tests failed (see Jest output in: ${lastTestLogPath}).`);
      } else {
        console.error('\n❌ Stopping because tests failed (see Jest output above).');
      }
      exit(1);
    }

    reportUncoveredChangedLines(changedFiles, LCOV_PATH, BASE_BRANCH, COVERAGE_LIMIT, SHOW_COVERED, CI, CI_REPORT_PATH);
  } catch (error) {
    console.error(`❌ ${error.message || error}`);
    if (error && error.hint) {
      console.error(`   ${error.hint}`);
    }
    exit(1);
  }
}


/**
 * Normalizes a user-provided file list into repo-relative paths.
 * Accepts an array or a comma-separated string, trims entries, removes
 * duplicates, converts absolute paths under `root` to relative ones, and
 * drops dependency/build artifacts.
 * @param {string|string[]} input
 * @param {string} [root]
 * @returns {string[]}
 */
export function normalizeExplicitFiles(input, root = process.cwd()) {
  const values = Array.isArray(input) ? input : [input];

  const files = values
    .flatMap(value => String(value ?? '').split(','))
    .map(file => file.trim())
    .filter(Boolean)
    .map(file => {
      const absolute = path.resolve(root, file);
      const relative = path.relative(root, absolute);
      // Keep paths outside the repo root as provided.
      if (relative.startsWith('..') || path.isAbsolute(relative)) return file;
      return relative;
    })
    .map(file => file.replace(/\\/g, '/'))
    .filter(file => !file.match(/(^|\/)(node_modules|coverage|dist|build)\/|(^|\/)\.git\//));

  return Array.from(new Set(files));
}

/**
 * Reads a newline-separated list of files (for example the output of
 * `git diff --name-only`) from disk.
 * @param {string} listPath
 * @param {string} [root]
 * @returns {string[]}
 */
export function readExplicitFilesFromFile(listPath, root = process.cwd()) {
  const absolute = path.resolve(root, listPath);
  const content = fs.readFileSync(absolute, 'utf8');
  return normalizeExplicitFiles(content.split(/\r?\n/), root);
}

/**
 * Resolves the files to scan from CLI options. Returns an empty array when
 * the user did not provide an explicit list.
 * @param {{files?: string|string[], filesFrom?: string}} options
 * @returns {string[]}
 */
export function getExplicitFiles(options = {}, root = process.cwd()) {
  const files = [];

  if (options.files !== undefined && options.files !== null && options.files !== false) {
    files.push(...normalizeExplicitFiles(options.files, root));
  }

  if (options.filesFrom) {
    files.push(...readExplicitFilesFromFile(options.filesFrom, root));
  }

  return Array.from(new Set(files));
}

/**
 * Normalizes user-provided extra Jest CLI flags into an argument array.
 * Accepts a single value, a comma-separated string, or an array (the CLI's
 * repeatable `--jest` option collects each flag as its own entry). Each flag
 * is trimmed, empty entries dropped, and duplicates removed preserving order.
 *
 * Values may start with `--` (they are Jest flags, e.g. `--maxWorkers=2`).
 * @param {string|string[]} [input]
 * @returns {string[]}
 */
export function parseJestArgs(input) {
  if (input === undefined || input === null) return [];

  const values = Array.isArray(input) ? input : [input];

  return values
    .flatMap(value => String(value ?? '').split(','))
    .map(flag => flag.trim())
    .filter(flag => flag.length > 0)
    .filter((flag, index, all) => all.indexOf(flag) === index);
}

/**
 * Compiles a user-provided spec filter into a RegExp. Returns null when the
 * filter is empty. Global/sticky flags are dropped so repeated `.test()` calls
 * do not depend on `lastIndex`.
 * @param {string|RegExp} [input]
 * @returns {RegExp|null}
 */
export function parseFilter(input) {
  if (input === undefined || input === null) return null;

  if (input instanceof RegExp) {
    return new RegExp(input.source, input.flags.replace(/[gy]/g, ''));
  }

  const pattern = String(input).trim();
  if (pattern === '') return null;

  try {
    return new RegExp(pattern);
  } catch (error) {
    const invalid = new Error(`Invalid filter regex "${pattern}": ${error.message}`);
    invalid.code = 'INVALID_FILTER';
    throw invalid;
  }
}

/**
 * Keeps the test file paths that match a user-provided regex. An empty filter
 * returns a copy of the input unchanged.
 * @param {string[]} files
 * @param {string|RegExp|null} [filter]
 * @returns {string[]}
 */
export function filterTestFiles(files, filter) {
  const regex = parseFilter(filter);
  if (!regex) return [...files];
  return files.filter(file => regex.test(file));
}

/**
 * Lists changed JS/TS (and optionally Jest snapshot) files vs `baseBranch`
 * without logging or exiting.
 * Includes commits from every author since the merge base, plus staged and
 * unstaged edits. Throws when git itself fails.
 * @param {string} baseBranch
 * @param {string} [root]
 * @param {{ includeSnapshots?: boolean }} [options]
 * @returns {string[]}
 */
export function listChangedSourceFiles(baseBranch, root = process.cwd(), options = {}) {
  // Compare the merge base with HEAD so every file changed on this branch is
  // included, regardless of which author committed it.
  //
  // Git is always invoked with an argument array (never through a shell) so
  // refs and file paths can't inject commands, and output is de-duplicated
  // in JS instead of piping through `sort -u`.
  const gitFiles = (args) => execFileSync('git', args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore']
  }).toString();

  const mergeBase = gitFiles(['merge-base', 'HEAD', baseBranch]).trim();
  const filePattern = options?.includeSnapshots === true
    ? /\.(js|ts|jsx|tsx|snap)$/
    : /\.(js|ts|jsx|tsx)$/;

  const seen = new Set();
  const changedFiles = [
    // Added or modified files between the merge base and HEAD
    gitFiles(['diff', '--name-only', '--diff-filter=AM', `${mergeBase}..HEAD`]),
    // Unstaged changes in the working tree
    gitFiles(['diff', '--name-only', '--diff-filter=AM']),
    // Staged changes
    gitFiles(['diff', '--cached', '--name-only', '--diff-filter=AM'])
  ]
    .flatMap(output => output.split(/\r?\n/))
    .map(file => file.trim())
    .filter(file => file.length > 0 && filePattern.test(file))
    // Defensive: ignore dependency/build/coverage artifacts even if git tracked them
    .filter(file => !file.match(/(^|\/)(node_modules|coverage|dist|build)\/|(^|\/)\.git\//))
    // De-duplicate (replaces `sort -u`); insertion order keeps first-seen wins
    .filter(file => (seen.has(file) ? false : (seen.add(file), true)));

  changedFiles.sort();
  return changedFiles;
}

export function getChangedFiles(BASE_BRANCH, log = console.log, root = process.cwd(), options = {}) {
  // Check if BASE_BRANCH exists (also rejects ref-like options before use)
  verifyBaseBranchExists(BASE_BRANCH, root);

  try {
    const changedFiles = listChangedSourceFiles(BASE_BRANCH, root, options);
    log(`Changed files:\n${changedFiles.join('\n')}`);
    return changedFiles;
  } catch (error) {
    console.error('Error getting changed files:', error.message || error);
    return [];
  }
}

/**
 * Absolute path of the Jest binary the CLI invokes directly (no shell, no npx).
 * @param {string} [root]
 * @returns {string}
 */
export function resolveJestBin(root = process.cwd()) {
  return jestLoader.resolveJestBinary(root);
}

function runJest(jestArgs, { quiet = false, testLogPath = DEFAULT_TEST_LOG_PATH } = {}) {
  console.log(`   Jest command: npx jest ${jestArgs.join(' ')}`);

  // The locally installed Jest entry point is invoked directly (no shell,
  // no npx), with an argument array, so file paths with spaces or special
  // characters can't break the invocation.
  let logFileCreated = false;
  let resolvedLogPath = null;
  try {
    const jestBin = resolveJestBin();

    if (quiet) {
      resolvedLogPath = resolveTestLogPath(testLogPath);
      fs.mkdirSync(path.dirname(resolvedLogPath), { recursive: true });
      const fd = fs.openSync(resolvedLogPath, 'w');
      lastTestLogPath = resolvedLogPath;
      logFileCreated = true;
      console.log(`🔇 Quiet mode: writing test execution output to: ${resolvedLogPath}`);

      const childEnv = { ...process.env, FORCE_COLOR: '0' };
      delete childEnv.NO_COLOR;

      try {
        execFileSync(process.execPath, [jestBin, ...jestArgs], {
          stdio: ['ignore', fd, fd],
          env: childEnv
        });
      } finally {
        fs.closeSync(fd);
      }

      console.log(`📄 Test execution output saved to: ${resolvedLogPath}`);
    } else {
      execFileSync(process.execPath, [jestBin, ...jestArgs], { stdio: 'inherit' });
    }
  } catch (err) {
    // Mark failure so `main` stops immediately and skips the coverage check.
    testsFailed = true;
    console.error('❌ Tests failed:', err.message || err);
    if (logFileCreated) {
      console.error(`📄 Test execution output saved to: ${resolvedLogPath}`);
    }
  }
}

/**
 * Resolves the test files a mode would run, without logging, running Jest, or exiting.
 * `testsToRun` keeps CLI insertion order (changed tests first, then matches) and
 * is filtered by `filter` when provided. `allTestsToRun` keeps the unfiltered
 * list so callers can log both and let the user validate the filter.
 * Full mode cannot discover related tests without Jest; `testsToRun` is then
 * only the changed test files, and `jestTargets` is what `--findRelatedTests` receives.
 * @param {string[]} files
 * @param {string} mode
 * @param {number} [depth]
 * @param {string} [root]
 * @param {string[]} [jestArgs] extra Jest CLI flags to append (e.g. `--maxWorkers=2`)
 * @param {string|RegExp|null} [filter] regex matched against the final test paths
 * @param {{
 *   engine?: 'native'|'jest'|null,
 *   discoveryWorkers?: number,
 *   explain?: boolean,
 *   fallback?: 'error'|'native',
 *   discoveryTimeoutMs?: number
 * }} [engineOptions]
 */
export function resolveTestPlan(files, mode, depth = 2, root = process.cwd(), jestArgs = [], filter = null, engineOptions = {}) {
  const { sourceFiles, testFiles } = separateSourceAndTestFiles(files);
  const filterRegex = parseFilter(filter);
  const extra = parseJestArgs(jestArgs);

  const engine = engineOptions?.engine || (mode === 'smart' ? 'native' : null);
  const discoveryWorkers = engineOptions?.discoveryWorkers ?? 2;
  const explain = Boolean(engineOptions?.explain);
  const fallback = engineOptions?.fallback || 'error';
  const discoveryTimeoutMs = engineOptions?.discoveryTimeoutMs ?? 120000;

  if (mode === 'full') {
    const allTestsToRun = [...testFiles];
    const testsToRun = filterTestFiles(allTestsToRun, filterRegex);
    const jestTargets = [...sourceFiles, ...testsToRun];
    // Jest discovers the related specs itself in full mode, so the filter must
    // also reach Jest. Modern Jest spells the option in the plural.
    const fullExtra = filterRegex && !hasJestPathPattern(extra)
      ? [...extra, '--testPathPatterns', filterRegex.source]
      : extra;
    const coverageReporterFlags = hasCoverageReportersFlag(extra)
      ? []
      : ['--coverageReporters=lcovonly'];

    return {
      mode,
      depth,
      filter: filterRegex ? filterRegex.source : null,
      sourceFiles,
      testFiles,
      mappings: [],
      allTestsToRun,
      testsToRun,
      jestTargets,
      jestArgs: ['--findRelatedTests', '--passWithNoTests', ...coverageReporterFlags, '--coverage', ...jestTargets, ...fullExtra],
      delegatedToJest: true,
      engine: null,
      requestedEngine: null,
      fallbackUsed: false,
      warnings: [],
      metrics: null,
      projects: null,
      projectMatches: null,
      explanation: null,
      jestVersion: null
    };
  }

  if (mode === 'smart' && engine !== 'native' && engine !== 'jest') {
    const err = new Error(`Invalid smart-mode engine "${engine}". Expected "native" or "jest".`);
    err.code = 'INVALID_ENGINE';
    throw err;
  }

  if (mode === 'smart' && engine === 'jest') {
    try {
      return resolveJestPlan({
        files,
        mode,
        depth,
        root,
        extraJestArgs: extra,
        filterRegex,
        discoveryWorkers,
        explain,
        discoveryTimeoutMs
      });
    } catch (error) {
      if (fallback === 'native') {
        const nativePlan = resolveNativePlan({
          files,
          mode,
          depth,
          root,
          extraJestArgs: extra,
          filterRegex
        });
        return {
          ...nativePlan,
          requestedEngine: 'jest',
          fallbackUsed: true,
          warnings: [`Jest discovery failed (${error.message}); falling back to native engine.`]
        };
      }
      throw error;
    }
  }

  return resolveNativePlan({
    files,
    mode,
    depth,
    root,
    extraJestArgs: extra,
    filterRegex
  });
}

function hasJestPathPattern(jestArgs) {
  return jestArgs.some(arg =>
    arg === '--testPathPatterns' ||
    arg.startsWith('--testPathPatterns=') ||
    arg === '--testPathPattern' ||
    arg.startsWith('--testPathPattern=')
  );
}

function hasCoverageReportersFlag(jestArgs) {
  return jestArgs.some(arg => {
    const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    return flagName === '--coverageReporters';
  });
}

/**
 * Logs the full candidate list and the filtered list so the user can validate
 * the regex before any tests run.
 * @param {ReturnType<typeof resolveTestPlan>} plan
 * @param {(...args: any[]) => void} [log]
 */
function logFilteredTestFiles(plan, log = console.log) {
  if (!plan.filter) return;

  log(`\n🔎 Filter regex: /${plan.filter}/`);
  log(`   All test files before filter (${plan.allTestsToRun.length}):`);
  plan.allTestsToRun.forEach(file => log(`     - ${file}`));
  log(`   Test files after filter (${plan.testsToRun.length}):`);
  if (plan.testsToRun.length === 0) {
    log('     (none)');
  } else {
    plan.testsToRun.forEach(file => log(`     - ${file}`));
  }
}

function logPlanWarnings(plan, log = console.error) {
  if (!Array.isArray(plan?.warnings) || plan.warnings.length === 0) return;
  plan.warnings.forEach(warning => log(`⚠️  ${warning}`));
}

function logPlanExplanations(plan, explain, log = console.error) {
  if (!explain || !Array.isArray(plan?.explanation) || plan.explanation.length === 0) return;
  log('\n🧭 Dependency explanations:');
  plan.explanation.forEach(item => {
    const pathStr = Array.isArray(item.path) && item.path.length > 0
      ? item.path.join(' -> ')
      : `${item.source} -> ${item.test}`;
    const projectStr = item.projectName ? ` [${item.projectName}]` : '';
    log(`   ${item.source} -> ${item.test} (depth ${item.depth}, path: ${pathStr})${projectStr}`);
  });
}

function runRelatedTests(files, mode, depth = 2, jestArgs = [], filter = null, engineOptions = {}, runOptions = {}) {
  if (files.length === 0) {
    console.log('✅ No changed source files found.');
    exit(0);
  }

  console.log('🔍 Analyzing changed files for optimal test execution...');

  const plan = resolveTestPlan(files, mode, depth, process.cwd(), jestArgs, filter, engineOptions);
  const { sourceFiles, testFiles } = plan;

  logPlanWarnings(plan, console.warn);

  console.log(`\n📊 Changed files breakdown:`);
  console.log(`   Source files: ${sourceFiles.length}`);
  console.log(`   Test files: ${testFiles.length}`);
  if (sourceFiles.length > 0) {
    console.log('   Source file list:');
    sourceFiles.forEach(file => console.log(`     - ${file}`));
  }
  if (testFiles.length > 0) {
    console.log('   Changed test file list:');
    testFiles.forEach(file => console.log(`     - ${file}`));
  }

  logFilteredTestFiles(plan);

  // Full mode delegates discovery to Jest, so pass the changed files themselves.
  if (mode === 'full') {
    const jestTargets = plan.jestTargets;

    if (jestTargets.length === 0) {
      console.log('\n⚠️  No changed source or test files found to run.');
      exit(0);
    }

    console.log(`\n📝 Test strategy: full (Jest --findRelatedTests, unbounded traversal)`);
    console.log(`   Running tests related to ${sourceFiles.length} source file(s) + ${plan.testsToRun.length} changed test(s)`);
    console.log(`   ⚠️  If this expands to too many tests, switch to --mode smart`);
    console.log('   Files passed to Jest:');
    jestTargets.forEach(file => console.log(`     - ${file}`));

    runJest(plan.jestArgs, runOptions);
    return;
  }

  plan.mappings.forEach(({ source, tests, allTests, matchType }) => {
    if (tests.length > 0) {
      console.log(`   ✓ ${source} → ${tests.length} test file(s) (${matchType})`);
    } else if (allTests.length > 0) {
      console.log(`   ⚠ ${source} → No test file after filter (${allTests.length} matched before filter)`);
    } else {
      console.log(`   ⚠ ${source} → No test file found`);
    }
  });

  const finalTestFiles = plan.testsToRun;

  if (finalTestFiles.length === 0) {
    console.log('\n⚠️  No test files found to run.');
    if (mode === 'fast') {
      console.log('fast mode only runs changed spec files. Add or update a test file for your changes, or switch to --mode smart.');
    } else {
      console.log('Consider creating test files for your changed source files.');
    }
    exit(0);
  }

  logPlanExplanations(plan, Boolean(engineOptions?.explain), console.log);

  console.log(`\n🧪 Running ${finalTestFiles.length} test file(s):\n`, finalTestFiles.join('\n'));
  console.log('   Files passed to Jest:');
  finalTestFiles.forEach(file => console.log(`     - ${file}`));

  if (mode === 'smart') {
    if (plan.engine === 'jest') {
      const versionLabel = plan.jestVersion ? `Jest ${plan.jestVersion}` : 'Jest';
      const timingLabel = plan.metrics && typeof plan.metrics.totalMs === 'number'
        ? `, discovery ${plan.metrics.totalMs}ms`
        : '';
      console.log(`\n📝 Test strategy: smart (jest engine, depth ≤ ${depth}, ${versionLabel}${timingLabel})`);
    } else {
      console.log(`\n📝 Test strategy: smart (naming + reverse imports, depth ≤ ${depth})`);
    }
    console.log(`   Test files: ${finalTestFiles.length}`);
    console.log(`   Source files for coverage: ${sourceFiles.length}`);
  } else {
    console.log(`\n📝 Test strategy: fast (Changed spec files only, no test discovery)`);
    console.log(`   Test files: ${finalTestFiles.length}`);
    console.log(`   Source files detected: ${sourceFiles.length}`);
  }

  runJest(plan.jestArgs, runOptions);
}

/**
 * Dry run: only resolve the test files that the selected mode would run,
 * then print one path per line and exit without running Jest or checking
 * coverage. The stdout is clean enough for another tool to consume:
 *   node index.js --dryRun true --files src/a.js --base origin/main
 * When a filter is given, the before/after filter log goes to stderr so
 * stdout stays a clean one-path-per-line list.
 * Errors still go to stderr via the catch in main().
 *
 * @param {string[]} files - Changed source and test files (repo-relative)
 * @param {string} mode - Execution mode (fast, smart, or full)
 * @param {number} depth - Max reverse-dependency depth for smart mode
 * @param {string|RegExp|null} [filter] regex matched against the final test paths
 * @param {string[]} [jestArgs] extra Jest CLI flags
 * @param {object} [engineOptions] engine selection and discovery options
 */
export function dryRun(files, mode, depth = 2, filter = null, jestArgs = [], engineOptions = {}) {
  if (files.length === 0) {
    // Keep stdout a clean file list; informational messages go to stderr.
    console.error('✅ No changed source files found.');
    exit(0);
  }

  const plan = resolveTestPlan(files, mode, depth, process.cwd(), jestArgs, filter, engineOptions);

  logPlanWarnings(plan, console.error);

  // Filter diagnostics stay on stderr so stdout remains a clean list.
  logFilteredTestFiles(plan, console.error);

  // Explanations stay on stderr so stdout remains a clean list.
  logPlanExplanations(plan, Boolean(engineOptions?.explain), console.error);

  // Full mode delegates discovery to Jest; without running it, the only
  // guaranteed output is the changed test files themselves.
  if (mode === 'full') {
    // Keep stdout clean (one path per line) for other tools; warn on stderr.
    console.error('⚠️  full mode relies on Jest --findRelatedTests; --dry-run prints only the changed test files.');
  }

  // In full mode testsToRun is the changed test files (already filtered),
  // which is the same as plan.testFiles when no filter is given.
  [...plan.testsToRun].sort().forEach(file => console.log(file));
  exit(0);
}

export function getChangedLines(filePath, BASE_BRANCH, root = process.cwd()) {
  // Argument array + `--` separator keeps file paths (and the ref, already
  // validated in verifyBaseBranchExists) out of any shell interpretation.
  const diff = execFileSync('git', ['diff', '-U0', BASE_BRANCH, '--', filePath], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore']
  }).toString();
  const lines = [];

  const hunkRegex = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;
  let match;
  while ((match = hunkRegex.exec(diff)) !== null) {
    const start = parseInt(match[1]);
    const count = match[2] ? parseInt(match[2]) : 1;
    for (let i = 0; i < count; i++) {
      lines.push(start + i);
    }
  }

  return lines;
}

export function parseLcov(LCOV_PATH, root = process.cwd()) {
  const lcovRaw = fs.readFileSync(LCOV_PATH, 'utf8');
  const files = {};
  let currentFile = null;

  lcovRaw.split('\n').forEach(line => {
    if (line.startsWith('SF:')) {
      // Absolute SF paths stay absolute. Relative ones resolve against `root`,
      // which is the process cwd for the CLI.
      currentFile = path.resolve(root, line.substring(3).trim());
      files[currentFile] = {
        coverableLines: new Set(),
        uncoveredLines: new Set()
      };
    } else if (line.startsWith('DA:') && currentFile) {
      const [lineNo, hits] = line.substring(3).split(',').map(Number);
      files[currentFile].coverableLines.add(lineNo);
      if (hits === 0) {
        files[currentFile].uncoveredLines.add(lineNo);
      }
    }
  });

  return files;
}

export function classifyChangedLineCoverage(changedLines, fileCoverage) {
  const coverage = fileCoverage || {
    coverableLines: new Set(),
    uncoveredLines: new Set()
  };

  const coveredLines = [];
  const uncoveredLines = [];

  changedLines.forEach(line => {
    // Only classify lines that appear in LCOV (are coverable).
    // Lines not in LCOV (imports, non-executable lines) are filtered out.
    if (!coverage.coverableLines.has(line)) {
      return;
    }

    if (coverage.uncoveredLines.has(line)) {
      uncoveredLines.push(line);
    } else {
      coveredLines.push(line);
    }
  });

  return {
    coveredLines,
    uncoveredLines
  };
}

export function summarizeCoverageResult(totalChanged, totalNotCovered, coverageLimit) {
  if (totalChanged === 0) {
    return {
      overallCoverage: null,
      passed: true,
      icon: '✅'
    };
  }

  const overallCoverage = ((totalChanged - totalNotCovered) / totalChanged) * 100;
  const passed = overallCoverage >= coverageLimit;

  return {
    overallCoverage,
    passed,
    icon: passed ? '✅' : '🚨'
  };
}

export function buildMarkdownCoverageReport(rows, { overallCoverage, changedLinesLimit, totalChanged, totalNotCovered }) {
  const lines = [
    '# mo3ta-coverage report',
    '',
    '| Status | File | Changed coverable lines | Covered | Uncovered | Coverage |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  ];

  rows.forEach(({ filePath, covered, uncovered, trackedChangedLines, fileCoverage, status }) => {
    lines.push(
      `| ${status} | \`${filePath}\` | ${trackedChangedLines} | ${covered} | ${uncovered} | ${fileCoverage} |`
    );
  });

  if (totalChanged > 0) {
    lines.push(
      `| **Overall** | — | ${totalChanged} | ${totalChanged - totalNotCovered} | ${totalNotCovered} | ${overallCoverage}% |`
    );
    lines.push('');
    lines.push(
      `Overall coverage: **${overallCoverage}%** (limit: ${changedLinesLimit}%) — ` +
      `${totalChanged - totalNotCovered}/${totalChanged} changed lines covered, ${totalNotCovered} uncovered.`
    );
  } else {
    lines.push('');
    lines.push('**No coverable changed lines found.**');
  }

  return lines.join('\n');
}

export function writeMarkdownReport(markdown, reportPath) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, markdown + '\n', 'utf8');
}

export function formatMissedLinesSummary(uncoveredByFile) {
  if (uncoveredByFile.length === 0) {
    return [];
  }

  return [
    '',
    'Missed changed lines by file:',
    ...uncoveredByFile.flatMap(({ filePath, lines }) => {
      const absolutePath = path.resolve(filePath);

      return lines.map(line => ` - ${absolutePath}:${line}`);
    })
  ];
}

/**
 * Reads lcov and keeps only source files that participate in the coverage check.
 * Throws an error with code LCOV_NOT_FOUND when the report file is missing.
 * @param {string[]} changedFiles
 * @param {string} lcovPath
 * @param {string} [root]
 */
export function loadCoverageIndex(changedFiles, lcovPath, root = process.cwd()) {
  const resolvedLcov = path.resolve(root, lcovPath);
  if (!fs.existsSync(resolvedLcov)) {
    const error = new Error('lcov.info not found. Make sure coverage ran correctly.');
    error.code = 'LCOV_NOT_FOUND';
    error.lcovPath = resolvedLcov;
    throw error;
  }

  return {
    lcovPath: resolvedLcov,
    coverageByFile: parseLcov(resolvedLcov, root),
    relevantFiles: getJsOnlyFiles(changedFiles)
  };
}

/**
 * Classifies one file's changed lines against an lcov index.
 * Line numbers come from `git diff -U0 <base> -- <file>` (working tree vs the ref).
 * @param {string} relPath
 * @param {Record<string, {coverableLines: Set<number>, uncoveredLines: Set<number>}>} coverageByFile
 * @param {string} baseBranch
 * @param {string} [root]
 */
export function analyzeChangedFile(relPath, coverageByFile, baseBranch, root = process.cwd()) {
  const absolutePath = path.resolve(root, relPath);
  const changedLines = getChangedLines(relPath, baseBranch, root);
  const fileCoverage = coverageByFile[absolutePath];
  const { coveredLines, uncoveredLines } = classifyChangedLineCoverage(changedLines, fileCoverage);
  const trackedChangedLines = coveredLines.length + uncoveredLines.length;

  return {
    filePath: relPath,
    absolutePath,
    changedLines,
    coveredLines,
    uncoveredLines,
    trackedChangedLines,
    hasCoverageInfo: Boolean(fileCoverage),
    fileCoverage: trackedChangedLines > 0
      ? `${((coveredLines.length / trackedChangedLines) * 100).toFixed(2)}%`
      : '-',
    status: uncoveredLines.length > 0 ? '🚨' : trackedChangedLines > 0 ? '✅' : 'ℹ️'
  };
}

/**
 * Totals coverable changed lines the same way the CLI threshold does.
 * Files with an empty diff are ignored. Lines absent from lcov are not counted.
 * @param {ReturnType<typeof analyzeChangedFile>[]} fileResults
 * @param {number} coverageLimit
 */
export function summarizeChangedLineResults(fileResults, coverageLimit) {
  let totalChanged = 0;
  let totalNotCovered = 0;
  const uncoveredByFile = [];
  const rows = [];

  fileResults.forEach(result => {
    if (result.changedLines.length === 0) return;

    totalChanged += result.trackedChangedLines;
    totalNotCovered += result.uncoveredLines.length;

    if (result.uncoveredLines.length > 0) {
      uncoveredByFile.push({
        filePath: result.filePath,
        lines: result.uncoveredLines
      });
    }

    rows.push({
      filePath: result.filePath,
      covered: result.coveredLines.length,
      uncovered: result.uncoveredLines.length,
      trackedChangedLines: result.trackedChangedLines,
      fileCoverage: result.fileCoverage,
      status: result.status
    });
  });

  const summary = totalChanged > 0
    ? summarizeCoverageResult(totalChanged, totalNotCovered, coverageLimit)
    : { overallCoverage: null, passed: true, icon: '✅' };

  return {
    totalChanged,
    totalNotCovered,
    uncoveredByFile,
    rows,
    ...summary
  };
}

function reportUncoveredChangedLines(changedFiles, LCOV_PATH, BASE_BRANCH, COVERAGE_LIMIT, SHOW_COVERED, CI = false, CI_REPORT_PATH) {
  if (!fs.existsSync(LCOV_PATH)) {
    console.error('❌ lcov.info not found. Make sure coverage ran correctly.');
    process.exit(1);
  }

  if (CI) {
    // In CI mode keep the console output clean: results go in the markdown
    // table below and are also saved to a file for CI to read.
    console.error(`ℹ️  CI mode enabled. Coverage table will be saved to: ${CI_REPORT_PATH}`);
  } else {
    console.log(`\n🔍 Checking coverage of changed lines vs branch: ${BASE_BRANCH}\n`);
  }

  const { coverageByFile, relevantFiles } = loadCoverageIndex(changedFiles, LCOV_PATH);

  if (relevantFiles.length === 0) {
    if (!CI) {
      console.log('✅ No relevant files found for coverage check.');
    }
    return;
  }

  if (!CI) {
    console.log('Files with changed lines:', relevantFiles.join('\n'));
  }

  const fileResults = [];

  relevantFiles.forEach(relPath => {
    const result = analyzeChangedFile(relPath, coverageByFile, BASE_BRANCH);
    fileResults.push(result);

    if (result.changedLines.length === 0) {
      if (!CI) {
        console.log(`ℹ️  ${result.absolutePath} - No changed lines detected.`);
      }
      return;
    }

    if (!result.hasCoverageInfo && !CI) {
      console.log(`⚠️  No coverage info for: ${result.absolutePath}`);
    }

    if (!CI) {
      if (result.uncoveredLines.length > 0) {
        console.log(`🚨 ${result.absolutePath} - Uncovered changed lines: [${result.uncoveredLines.join(', ')}]`);
      } else if (result.trackedChangedLines > 0) {
        console.log(`✅ ${result.absolutePath} - All changed lines are covered`);
      }

      console.log(`   Total coverable changed lines: ${result.trackedChangedLines}, Covered: ${result.coveredLines.length}, Uncovered: ${result.uncoveredLines.length}`)
      if (SHOW_COVERED && result.coveredLines.length > 0) {
        console.log(`   Covered lines: [${result.coveredLines.join(', ')}]`);
      }
      if (result.trackedChangedLines > 0) {
        console.log(`   Coverage for changed lines: ${((result.coveredLines.length / result.trackedChangedLines) * 100).toFixed(2)}%`);
      } else {
        console.log(`   No coverable lines in this file's changed lines (e.g., imports, comments).`);
      }
    }
  });

  // Cumulative coverage check
  const {
    overallCoverage,
    passed,
    icon,
    totalChanged,
    totalNotCovered,
    rows,
    uncoveredByFile
  } = summarizeChangedLineResults(fileResults, COVERAGE_LIMIT);

  if (CI) {
    const report = buildMarkdownCoverageReport(rows, {
      overallCoverage: overallCoverage === null ? null : overallCoverage.toFixed(2),
      changedLinesLimit: COVERAGE_LIMIT,
      totalChanged,
      totalNotCovered
    });

    writeMarkdownReport(report, CI_REPORT_PATH);
    console.log(report);
    console.error(`📄 Coverage table saved to: ${CI_REPORT_PATH}`);
  }

  if (totalChanged > 0) {
    if (!CI) {
      console.log(`\n${icon} Overall coverage for all changed lines: ${overallCoverage.toFixed(2)}% (limit: ${COVERAGE_LIMIT}%)`);
      console.log(`Not covered lines: ${totalNotCovered} out of ${totalChanged} changed lines`);
      formatMissedLinesSummary(uncoveredByFile).forEach(line => console.log(line));
    }

    if (!passed) {
      process.exit(1);
    }
  }
}
