import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import {
  buildCapturedJestArgs,
  checkChangedLineCoverage,
  listChangedFiles,
  mapRelatedTests,
  Mo3taError
} from './api.js';

function git(repo, command) {
  execSync(command, { cwd: repo, stdio: 'pipe' });
}

function linkFixtureNodeModules(root, repoRoot = process.cwd()) {
  const targetModules = path.join(repoRoot, 'node_modules');
  const fixtureModules = path.join(root, 'node_modules');
  fs.mkdirSync(fixtureModules, { recursive: true });
  for (const entry of fs.readdirSync(targetModules)) {
    const src = path.join(targetModules, entry);
    const dest = path.join(fixtureModules, entry);
    if (entry === 'jest') {
      fs.cpSync(src, dest, { recursive: true });
    } else {
      fs.symlinkSync(src, dest, 'dir');
    }
  }
}

function initRepo(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  git(root, 'git init -b main -q');
  git(root, 'git config user.email test@example.com');
  git(root, 'git config user.name Test');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'keep.js'), 'module.exports = { keep: 1 };\n');
  git(root, 'git add src/keep.js && git commit -q -m base');
  return root;
}

function writeMathFeature(root) {
  git(root, 'git checkout -q -b feature');
  fs.writeFileSync(path.join(root, 'src', 'math.js'), [
    'function add(a, b) {',
    '  return a + b;',
    '}',
    'function sub(a, b) {',
    '  return a - b;',
    '}',
    'module.exports = { add, sub };',
    ''
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'src', 'math.test.js'), [
    "const { add } = require('./math');",
    "test('add', () => {",
    '  expect(add(1, 2)).toBe(3);',
    '});',
    ''
  ].join('\n'));
  fs.mkdirSync(path.join(root, 'specs'));
  fs.writeFileSync(path.join(root, 'src', 'bare.js'), 'module.exports = { bare: 1 };\n');
  fs.writeFileSync(path.join(root, 'specs', 'custom-name.spec.js'), "const { bare } = require('../src/bare');\ntest('bare', () => expect(bare.bare).toBe(1));\n");
  git(root, 'git add src/math.js src/math.test.js src/bare.js specs/custom-name.spec.js && git commit -q -m feature');
}

describe('programmatic coverage API', () => {
  let root;

  afterEach(() => {
    if (root && fs.existsSync(root)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
    root = undefined;
  });

  it('adds --runInBand by default for captured runs', () => {
    expect(buildCapturedJestArgs(['--coverage'])).toEqual(['--coverage', '--watchAll=false', '--runInBand']);
  });

  it('drops --runInBand when the caller sets a worker strategy', () => {
    expect(buildCapturedJestArgs(['--maxWorkers=2'])).toEqual(['--maxWorkers=2', '--watchAll=false']);
    expect(buildCapturedJestArgs(['--maxWorkers', '2'])).toEqual(['--maxWorkers', '2', '--watchAll=false']);
    expect(buildCapturedJestArgs(['-w', '2'])).toEqual(['-w', '2', '--watchAll=false']);
    expect(buildCapturedJestArgs(['--runInBand'])).toEqual(['--runInBand', '--watchAll=false']);
    expect(buildCapturedJestArgs(['-i'])).toEqual(['-i', '--watchAll=false']);
  });

  it('rejects a directory that is not a git repo', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mo3ta-not-git-'));
    expect(() => listChangedFiles({ root, useConfig: false })).toThrow(Mo3taError);
    try {
      listChangedFiles({ root, useConfig: false });
    } catch (error) {
      expect(error.code).toBe('NOT_A_GIT_REPO');
      expect(error.hint).toMatch(/checkout/);
    }
  });

  it('rejects a missing base ref with a fetch hint', () => {
    root = initRepo('mo3ta-bad-base-');
    expect(() => listChangedFiles({ root, base: 'origin/missing', useConfig: false })).toThrow(Mo3taError);
    try {
      listChangedFiles({ root, base: 'origin/missing', useConfig: false });
    } catch (error) {
      expect(error.code).toBe('INVALID_BASE_REF');
      expect(error.message).toContain('origin/missing');
      expect(error.hint).toMatch(/git fetch/);
    }
  });

  it('lists committed and unstaged JS/TS changes versus the base ref', () => {
    root = initRepo('mo3ta-list-');
    writeMathFeature(root);
    fs.writeFileSync(path.join(root, 'src', 'keep.js'), 'module.exports = { keep: 2 };\n');

    const result = listChangedFiles({ root, base: 'main', useConfig: false });

    expect(result.detection).toBe('git');
    expect(result.sourceFiles).toEqual(['src/bare.js', 'src/keep.js', 'src/math.js']);
    expect(result.testFiles).toEqual(['specs/custom-name.spec.js', 'src/math.test.js']);
    expect(result.summary).toContain('src/math.js');
  });

  it('scans an explicit list and does not fall back to git when nothing scannable remains', () => {
    root = initRepo('mo3ta-explicit-');
    writeMathFeature(root);

    const explicit = listChangedFiles({
      root,
      base: 'main',
      files: ['src/math.js'],
      useConfig: false
    });
    expect(explicit.detection).toBe('explicit');
    expect(explicit.sourceFiles).toEqual(['src/math.js']);

    const empty = listChangedFiles({
      root,
      base: 'main',
      files: ['node_modules/pkg/index.js'],
      useConfig: false
    });
    expect(empty.files).toEqual([]);
    expect(empty.warning).toMatch(/was not used/);
  });

  it('selects only changed spec files in fast mode without source-to-test discovery', () => {
    root = initRepo('mo3ta-map-');
    writeMathFeature(root);

    const sourceOnly = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js', 'src/bare.js'],
      mode: 'fast',
      useConfig: false
    });

    expect(sourceOnly.mappings).toEqual([]);
    expect(sourceOnly.testsToRun).toEqual([]);
    expect(sourceOnly.allTestsToRun).toEqual([]);

    const withChangedSpec = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js', 'src/bare.js', 'specs/custom-name.spec.js'],
      mode: 'fast',
      useConfig: false
    });

    expect(withChangedSpec.mappings).toEqual([]);
    expect(withChangedSpec.testsToRun).toEqual(['specs/custom-name.spec.js']);
    expect(withChangedSpec.summary).toContain('specs/custom-name.spec.js');
  });

  it('tells the caller that full mode cannot expand tests without Jest', () => {
    root = initRepo('mo3ta-full-');
    writeMathFeature(root);

    const result = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'full',
      useConfig: false
    });

    expect(result.delegatedToJest).toBe(true);
    expect(result.testsToRun).toEqual([]);
    expect(result.jestTargets).toEqual(['src/math.js']);
    expect(result.warning).toMatch(/findRelatedTests/);
  });

  it('reads base and mode from .mo3ta-coverage.json unless arguments override them', () => {
    root = initRepo('mo3ta-config-');
    fs.writeFileSync(path.join(root, '.mo3ta-coverage.json'), JSON.stringify({
      base: 'main',
      mode: 'fast',
      depth: 1
    }));

    const fromFile = mapRelatedTests({ root, files: ['src/keep.js'] });
    expect(fromFile.base).toBe('main');
    expect(fromFile.mode).toBe('fast');

    const override = mapRelatedTests({ root, files: ['src/keep.js'], mode: 'full' });
    expect(override.mode).toBe('full');
  });

  it('accepts extra Jest flags and reads a jest default from the config file', () => {
    root = initRepo('mo3ta-jest-config-');
    writeMathFeature(root);
    const source = path.join(root, 'src', 'math.js');
    const lcov = path.join(root, 'coverage', 'lcov.info');
    fs.mkdirSync(path.dirname(lcov), { recursive: true });
    fs.writeFileSync(lcov, ['TN:', `SF:${source}`, 'DA:2,1', 'end_of_record', ''].join('\n'));

    const explicit = checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'fast',
      runTests: false,
      jest: ['--maxWorkers=2', '--silent'],
      useConfig: false
    });
    expect(explicit.jestArgs).toEqual(['--maxWorkers=2', '--silent']);

    fs.writeFileSync(path.join(root, '.mo3ta-coverage.json'), JSON.stringify({
      base: 'main',
      mode: 'fast',
      jest: ['--bail']
    }));

    const fromConfig = checkChangedLineCoverage({
      root,
      files: ['src/math.js'],
      runTests: false
    });
    expect(fromConfig.jestArgs).toEqual(['--bail']);

    const override = checkChangedLineCoverage({
      root,
      files: ['src/math.js'],
      runTests: false,
      jest: '--maxWorkers=1,--silent'
    });
    expect(override.jestArgs).toEqual(['--maxWorkers=1', '--silent']);
  });

  it('reports an invalid config file instead of throwing a raw parse error', () => {
    root = initRepo('mo3ta-bad-config-');
    fs.writeFileSync(path.join(root, '.mo3ta-coverage.json'), '{');

    expect(() => listChangedFiles({ root })).toThrow(Mo3taError);
    try {
      listChangedFiles({ root });
    } catch (error) {
      expect(error.code).toBe('INVALID_CONFIG');
    }
  });

  it('grades an existing lcov file and returns the uncovered source line', () => {
    root = initRepo('mo3ta-lcov-');
    writeMathFeature(root);
    const source = path.join(root, 'src', 'math.js');
    const lcov = path.join(root, 'coverage', 'lcov.info');
    fs.mkdirSync(path.dirname(lcov), { recursive: true });
    fs.writeFileSync(lcov, [
      'TN:',
      `SF:${source}`,
      'DA:2,1',
      'DA:5,0',
      'end_of_record',
      ''
    ].join('\n'));

    const result = checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'fast',
      limit: 80,
      runTests: false,
      showCovered: true,
      ciReport: 'coverage/mo3ta-coverage-report.md',
      useConfig: false
    });

    expect(result.coveragePassed).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.cliWouldExit).toBe(1);
    expect(result.totals).toEqual({ changed: 2, covered: 1, uncovered: 1, coverage: 50 });
    const math = result.files.find(file => file.file === 'src/math.js');
    expect(math.uncoveredLines).toEqual([5]);
    expect(math.coveredLines).toEqual([2]);
    expect(math.uncovered).toEqual([{ line: 5, text: '  return a - b;' }]);
    expect(result.summary).toContain('FAILED');
    expect(result.summary).toContain('return a - b');
    const report = fs.readFileSync(path.join(root, 'coverage', 'mo3ta-coverage-report.md'), 'utf8');
    expect(report).toContain('src/math.js');
    expect(report).toContain('50.00%');
  });

  it('fails clearly when Jest is not installed and tests were requested', () => {
    root = initRepo('mo3ta-no-jest-');
    writeMathFeature(root);

    expect(() => checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/math.js'],
      runTests: true,
      useConfig: false
    })).toThrow(Mo3taError);

    try {
      checkChangedLineCoverage({
        root,
        base: 'main',
        files: ['src/math.js'],
        runTests: true,
        useConfig: false
      });
    } catch (error) {
      expect(error.code).toBe('JEST_NOT_FOUND');
      expect(error.hint).toMatch(/node_modules\/jest/);
    }
  });

  it('does not run Jest when no test file is selected', () => {
    root = initRepo('mo3ta-no-tests-');

    const result = checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/keep.js'],
      mode: 'fast',
      runTests: true,
      useConfig: false
    });

    expect(result.ok).toBe(false);
    expect(result.testsNotRunReason).toBe('no-tests');
    expect(result.cliWouldExit).toBe(0);
    expect(result.jest.ran).toBe(false);
    expect(result.summary).toMatch(/exit 0/);
  });

  it('reports a missing lcov file instead of crashing', () => {
    root = initRepo('mo3ta-no-lcov-');
    writeMathFeature(root);

    expect(() => checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/math.js'],
      runTests: false,
      useConfig: false
    })).toThrow(Mo3taError);

    try {
      checkChangedLineCoverage({
        root,
        base: 'main',
        files: ['src/math.js'],
        runTests: false,
        useConfig: false
      });
    } catch (error) {
      expect(error.code).toBe('LCOV_NOT_FOUND');
      expect(error.hint).toMatch(/runTests/);
    }
  });

  it('rejects an unknown mode and an out-of-range limit', () => {
    root = initRepo('mo3ta-invalid-');

    expect(() => mapRelatedTests({ root, mode: 'turbo', useConfig: false })).toThrow(Mo3taError);
    try {
      mapRelatedTests({ root, mode: 'turbo', useConfig: false });
    } catch (error) {
      expect(error.code).toBe('INVALID_MODE');
    }

    try {
      checkChangedLineCoverage({ root, limit: 140, runTests: false, useConfig: false });
      throw new Error('expected limit to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(Mo3taError);
      expect(error.code).toBe('INVALID_LIMIT');
    }
  });

  it('narrowing tests with a filter keeps the pre-filter list for validation', () => {
    root = initRepo('mo3ta-filter-');
    writeMathFeature(root);

    const result = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js', 'src/bare.js'],
      mode: 'smart',
      filter: 'math',
      useConfig: false
    });

    expect(result.filter).toBe('math');
    expect(result.allTestsToRun).toEqual(expect.arrayContaining([
      'src/math.test.js',
      'specs/custom-name.spec.js'
    ]));
    expect(result.allTestsToRun).toHaveLength(2);
    expect(result.testsToRun).toEqual(['src/math.test.js']);
    expect(result.summary).toContain('Filter /math/ kept 1 of 2 candidate test file(s).');
  });

  it('accepts a filter default from .mo3ta-coverage.json and overrides it explicitly', () => {
    root = initRepo('mo3ta-filter-config-');
    writeMathFeature(root);
    fs.writeFileSync(path.join(root, '.mo3ta-coverage.json'), JSON.stringify({
      base: 'main',
      mode: 'smart',
      filter: 'specs/'
    }));

    const fromConfig = mapRelatedTests({ root, files: ['src/math.js'] });
    expect(fromConfig.filter).toBe('specs\\/');
    expect(fromConfig.testsToRun).toEqual([]);

    const override = mapRelatedTests({ root, files: ['src/math.js'], filter: 'math' });
    expect(override.filter).toBe('math');
    expect(override.testsToRun).toEqual(['src/math.test.js']);
  });

  it('fails fast on an invalid filter regex before running anything', () => {
    root = initRepo('mo3ta-bad-filter-');
    writeMathFeature(root);

    expect(() => mapRelatedTests({ root, base: 'main', files: ['src/math.js'], filter: '(unclosed', useConfig: false })).toThrow(Mo3taError);
    try {
      mapRelatedTests({ root, base: 'main', files: ['src/math.js'], filter: '(unclosed', useConfig: false });
    } catch (error) {
      expect(error.code).toBe('INVALID_FILTER');
      expect(error.hint).toMatch(/regular expression/i);
    }
  });

  it('validates engine, discoveryWorkers, fallback, and incompatible Jest flags', () => {
    root = initRepo('mo3ta-engine-validation-');
    writeMathFeature(root);

    for (const [opts, expectedCode] of [
      [{ mode: 'smart', engine: 'vitest' }, 'INVALID_ENGINE'],
      [{ mode: 'fast', engine: 'jest' }, 'INVALID_ENGINE_MODE'],
      [{ mode: 'full', engine: 'jest' }, 'INVALID_ENGINE_MODE'],
      [{ mode: 'smart', discoveryWorkers: 0 }, 'INVALID_DISCOVERY_WORKERS'],
      [{ mode: 'smart', discoveryWorkers: 17 }, 'INVALID_DISCOVERY_WORKERS'],
      [{ mode: 'smart', discoveryWorkers: '2abc' }, 'INVALID_DISCOVERY_WORKERS'],
      [{ mode: 'smart', fallback: 'ignore' }, 'INVALID_FALLBACK'],
      [{ mode: 'smart', engine: 'jest', jest: ['--findRelatedTests'] }, 'INVALID_JEST_FLAG_FOR_ENGINE'],
      [{ mode: 'smart', engine: 'jest', jest: ['--watch'] }, 'INVALID_JEST_FLAG_FOR_ENGINE']
    ]) {
      let caught = null;
      try {
        mapRelatedTests({ root, base: 'main', files: ['src/math.js'], useConfig: false, ...opts });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Mo3taError);
      expect(caught.code).toBe(expectedCode);
    }
  });

  it('throws JEST_NOT_FOUND when engine is jest and Jest is not installed', () => {
    root = initRepo('mo3ta-engine-no-jest-');
    writeMathFeature(root);

    let caught = null;
    try {
      mapRelatedTests({
        root,
        base: 'main',
        files: ['src/math.js'],
        mode: 'smart',
        engine: 'jest',
        useConfig: false
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Mo3taError);
    expect(caught.code).toBe('JEST_NOT_FOUND');
    expect(caught.hint).toBeTruthy();
  });

  it('reads engine, discoveryWorkers, and fallback from .mo3ta-coverage.json and ignores saved engine: jest when mode is fast', () => {
    root = initRepo('mo3ta-engine-config-');
    writeMathFeature(root);
    fs.writeFileSync(path.join(root, '.mo3ta-coverage.json'), JSON.stringify({
      base: 'main',
      mode: 'smart',
      engine: 'jest',
      discoveryWorkers: 4,
      fallback: 'native'
    }));

    const fastOverride = mapRelatedTests({
      root,
      files: ['src/math.js', 'src/math.test.js'],
      mode: 'fast'
    });
    expect(fastOverride.mode).toBe('fast');
    expect(fastOverride.engine).toBeNull();
    expect(fastOverride.testsToRun).toEqual(['src/math.test.js']);

    const fallbackFromConfig = mapRelatedTests({
      root,
      files: ['src/math.js']
    });
    expect(fallbackFromConfig.requestedEngine).toBe('jest');
    expect(fallbackFromConfig.engine).toBe('native');
    expect(fallbackFromConfig.fallbackUsed).toBe(true);
    expect(fallbackFromConfig.warnings.length).toBeGreaterThan(0);

    const listed = listChangedFiles({
      root,
      files: ['src/math.js']
    });
    expect(listed.engine).toBe('jest');
    expect(listed.discoveryWorkers).toBe(4);
    expect(listed.fallback).toBe('native');
  });

  it('falls back to native discovery with a warning when fallback is native and Jest is missing', () => {
    root = initRepo('mo3ta-engine-fallback-');
    writeMathFeature(root);

    const mapped = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'smart',
      engine: 'jest',
      fallback: 'native',
      useConfig: false
    });
    expect(mapped.requestedEngine).toBe('jest');
    expect(mapped.engine).toBe('native');
    expect(mapped.fallbackUsed).toBe(true);
    expect(mapped.warnings.length).toBeGreaterThan(0);
    expect(mapped.warning).toBeTruthy();
    expect(mapped.testsToRun).toEqual(['src/math.test.js']);
    expect(mapped.summary).toContain('fell back');
  });

  it('maps and checks coverage with engine: jest on a Jest 30 fixture', () => {
    root = initRepo('mo3ta-engine-jest30-');
    writeMathFeature(root);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'mo3ta-engine-jest30-fixture',
      jest: {
        testEnvironment: 'node',
        transform: {},
        coverageReporters: ['lcov', 'text-summary']
      }
    }));
    git(root, 'git add package.json && git commit -q -m pkg');
    linkFixtureNodeModules(root);

    const mapped = mapRelatedTests({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'smart',
      engine: 'jest',
      explain: true,
      useConfig: false
    });
    expect(mapped.engine).toBe('jest');
    expect(mapped.requestedEngine).toBe('jest');
    expect(mapped.fallbackUsed).toBe(false);
    expect(mapped.jestVersion).toMatch(/^30\./);
    expect(mapped.metrics).toBeTruthy();
    expect(mapped.testsToRun).toEqual(['src/math.test.js']);
    expect(Array.isArray(mapped.explanation)).toBe(true);
    expect(mapped.explanation.length).toBeGreaterThan(0);
    expect(mapped.summary).toContain('engine: jest');

    const checked = checkChangedLineCoverage({
      root,
      base: 'main',
      files: ['src/math.js'],
      mode: 'smart',
      engine: 'jest',
      explain: true,
      limit: 100,
      useConfig: false
    });
    expect(checked.engine).toBe('jest');
    expect(checked.requestedEngine).toBe('jest');
    expect(checked.fallbackUsed).toBe(false);
    expect(checked.jestVersion).toMatch(/^30\./);
    expect(checked.metrics).toBeTruthy();
    expect(Array.isArray(checked.explanation)).toBe(true);
    expect(checked.coveragePassed).toBe(false);
    const math = checked.files.find(file => file.file === 'src/math.js');
    expect(math).toBeTruthy();
    expect(math.uncovered).toEqual(expect.arrayContaining([
      expect.objectContaining({ line: 5, text: '  return a - b;' })
    ]));
  });

  it('stops before coverage checking when Jest tests fail', () => {
    root = initRepo('mo3ta-fail-stop-');
    git(root, 'git checkout -q -b feature');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fail-stop-repo', private: true }, null, 2));
    fs.writeFileSync(path.join(root, 'src', 'math.js'), 'exports.add = (a, b) => a + b;\n');
    fs.writeFileSync(path.join(root, 'src', 'math.test.js'), "const { add } = require('./math');\ntest('fails', () => expect(add(1, 2)).toBe(999));\n");
    git(root, 'git add -A && git commit -q -m failing-test');
    linkFixtureNodeModules(root);

    const ciReportPath = path.join(root, 'coverage', 'mo3ta-coverage-report.md');
    const result = checkChangedLineCoverage({
      root,
      base: 'main',
      mode: 'fast',
      ciReport: 'coverage/mo3ta-coverage-report.md',
      useConfig: false
    });

    expect(result.ok).toBe(false);
    expect(result.testsFailed).toBe(true);
    expect(result.coveragePassed).toBeNull();
    expect(result.cliWouldExit).toBe(1);
    expect(result.files).toEqual([]);
    expect(result.totals).toEqual({ changed: 0, covered: 0, uncovered: 0, coverage: null });
    expect(result.ciReport).toBeNull();
    expect(fs.existsSync(ciReportPath)).toBe(false);
    expect(result.jest.ran).toBe(true);
    expect(result.jest.testsFailed).toBe(true);
    expect(result.summary).toContain('Stopping before changed-line coverage check');
  });
});
