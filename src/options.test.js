import {
  applyConfigUpdates,
  collectJestFlags,
  formatOptionsSummary,
  OPTION_DEFAULTS,
  parseBooleanOption,
  parseEnumOption,
  parseIntInRange,
  parseLimitOption,
  parseNonFlagValue,
  resolveCliOptions,
  validateConfigObject,
  VALID_ENGINES,
  VALID_FALLBACKS,
  VALID_MODES
} from './options.js';

describe('options parsers', () => {
  describe('parseBooleanOption', () => {
    it('accepts boolean values and case-insensitive true/false strings', () => {
      expect(parseBooleanOption(true, 'quiet')).toBe(true);
      expect(parseBooleanOption(false, 'quiet')).toBe(false);
      expect(parseBooleanOption('true', 'ci')).toBe(true);
      expect(parseBooleanOption(' TRUE ', 'ci')).toBe(true);
      expect(parseBooleanOption('False', 'dryRun')).toBe(false);
    });

    it('rejects invalid boolean strings', () => {
      expect(() => parseBooleanOption('maybe', 'quiet')).toThrow('Invalid quiet: maybe. Expected true or false.');
      expect(() => parseBooleanOption('', 'ci')).toThrow('Invalid ci: . Expected true or false.');
      expect(() => parseBooleanOption('1', 'dryRun')).toThrow('Invalid dryRun: 1. Expected true or false.');
    });
  });

  describe('parseEnumOption', () => {
    it('normalizes valid values case-insensitively', () => {
      expect(parseEnumOption('SMART', VALID_MODES, 'mode')).toBe('smart');
      expect(parseEnumOption(' jest ', VALID_ENGINES, 'engine')).toBe('jest');
      expect(parseEnumOption('Native', VALID_FALLBACKS, 'fallback')).toBe('native');
    });

    it('rejects values outside the allow-list', () => {
      expect(() => parseEnumOption('turbo', VALID_MODES, 'mode')).toThrow('Invalid mode: turbo. Expected one of: fast, smart, full.');
    });
  });

  describe('parseIntInRange', () => {
    it('accepts integers within range', () => {
      expect(parseIntInRange(1, 1, 10, 'depth')).toBe(1);
      expect(parseIntInRange('10', 1, 10, 'depth')).toBe(10);
      expect(parseIntInRange(' 4 ', 1, 16, 'discoveryWorkers')).toBe(4);
    });

    it('rejects floats, trailing text, negatives, and out-of-range values', () => {
      expect(() => parseIntInRange('1.5', 1, 16, 'discoveryWorkers')).toThrow('Invalid discoveryWorkers: 1.5. Expected an integer between 1 and 16.');
      expect(() => parseIntInRange('2abc', 1, 10, 'depth')).toThrow('Invalid depth: 2abc. Expected an integer between 1 and 10.');
      expect(() => parseIntInRange('0', 1, 10, 'depth')).toThrow('Invalid depth: 0. Expected an integer between 1 and 10.');
      expect(() => parseIntInRange('17', 1, 16, 'discoveryWorkers')).toThrow('Invalid discoveryWorkers: 17. Expected an integer between 1 and 16.');
      expect(() => parseIntInRange('-2', 1, 10, 'depth')).toThrow('Invalid depth: -2. Expected an integer between 1 and 10.');
    });
  });

  describe('parseLimitOption', () => {
    it('accepts integers and decimals in [0, 100]', () => {
      expect(parseLimitOption(0)).toBe(0);
      expect(parseLimitOption('80')).toBe(80);
      expect(parseLimitOption('80.5')).toBe(80.5);
      expect(parseLimitOption(100)).toBe(100);
    });

    it('rejects negative, >100, and non-numeric values', () => {
      expect(() => parseLimitOption(-1)).toThrow('Invalid limit: -1. Expected a number between 0 and 100.');
      expect(() => parseLimitOption('101')).toThrow('Invalid limit: 101. Expected a number between 0 and 100.');
      expect(() => parseLimitOption('abc')).toThrow('Invalid limit: abc. Expected a number between 0 and 100.');
      expect(() => parseLimitOption('80abc')).toThrow('Invalid limit: 80abc. Expected a number between 0 and 100.');
      expect(() => parseLimitOption(NaN)).toThrow('Invalid limit: NaN. Expected a number between 0 and 100.');
    });
  });

  describe('parseNonFlagValue', () => {
    it('returns trimmed non-flag strings', () => {
      expect(parseNonFlagValue(' origin/main ', 'base')).toBe('origin/main');
      expect(parseNonFlagValue('coverage/lcov.info', 'lcov')).toBe('coverage/lcov.info');
    });

    it('rejects empty strings and flag-like values', () => {
      expect(() => parseNonFlagValue('', 'base')).toThrow('Invalid base: value cannot be empty.');
      expect(() => parseNonFlagValue('--quiet', 'lcov')).toThrow('Invalid lcov: "--quiet" looks like a CLI flag.');
    });
  });

  describe('collectJestFlags and validateConfigObject', () => {
    it('collects comma-separated and repeated flags in order', () => {
      let acc = collectJestFlags('--maxWorkers=2, --silent');
      acc = collectJestFlags('--runInBand', acc);
      expect(acc).toEqual(['--maxWorkers=2', '--silent', '--runInBand']);
    });

    it('rejects non-object config values', () => {
      expect(() => validateConfigObject([], '.mo3ta-coverage.json')).toThrow('expected a JSON object.');
      expect(() => validateConfigObject(null, '.mo3ta-coverage.json')).toThrow('expected a JSON object.');
      expect(validateConfigObject({ mode: 'smart' }, '.mo3ta-coverage.json')).toEqual({ mode: 'smart' });
    });
  });
});

describe('resolveCliOptions', () => {
  it('applies CLI > config > defaults precedence and clears saved filter when CLI passes empty string', () => {
    const { options, warnings } = resolveCliOptions(
      { ...OPTION_DEFAULTS, engine: 'jest', filter: '' },
      { engine: 'cli', filter: 'cli' },
      { base: 'develop', engine: 'native', depth: 4, filter: 'src/old', quiet: true }
    );

    expect(warnings).toEqual([]);
    expect(options.base).toBe('develop');
    expect(options.engine).toBe('jest');
    expect(options.depth).toBe(4);
    expect(options.quiet).toBe(true);
    expect(options.filter).toBeUndefined();
  });

  it('rejects --engine jest from CLI when mode is not smart', () => {
    expect(() => resolveCliOptions(
      { ...OPTION_DEFAULTS, mode: 'fast', engine: 'jest' },
      { mode: 'cli', engine: 'cli' },
      {}
    )).toThrow('--engine jest is only supported in smart mode (got mode: fast).');
  });

  it('ignores saved config engine when mode is fast or full', () => {
    const { options, warnings } = resolveCliOptions(
      { ...OPTION_DEFAULTS, mode: 'fast' },
      { mode: 'cli' },
      { engine: 'jest', discoveryWorkers: 4, fallback: 'native' }
    );

    expect(options.mode).toBe('fast');
    expect(options.engine).toBeNull();
    expect(options.depth).toBeNull();
    expect(warnings).toEqual([]);
  });

  it('warns only for CLI-supplied flags ignored in the active mode/engine', () => {
    const { options, warnings } = resolveCliOptions(
      {
        ...OPTION_DEFAULTS,
        mode: 'fast',
        depth: '3',
        discoveryWorkers: '4',
        fallback: 'native',
        explain: true,
        ci: false,
        ciReport: 'out.md'
      },
      {
        mode: 'cli',
        depth: 'cli',
        discoveryWorkers: 'cli',
        fallback: 'cli',
        explain: 'cli',
        ciReport: 'cli'
      },
      {}
    );

    expect(options.engine).toBeNull();
    expect(options.depth).toBeNull();
    expect(warnings).toEqual([
      '--depth is only used in smart mode (ignored in fast mode).',
      '--discoveryWorkers is only used with --engine jest (current: mode=fast, engine=n/a).',
      '--fallback is only used with --engine jest (current: mode=fast, engine=n/a).',
      '--explain is only used with --engine jest (current: mode=fast, engine=n/a).',
      '--ciReport is only used when --ci is enabled.'
    ]);
  });
});

describe('applyConfigUpdates', () => {
  it('validates, persists, and clears config fields cleanly', () => {
    const { config, updated, messages } = applyConfigUpdates(
      { filter: 'old' },
      { engine: 'jest', explain: 'true', quiet: true, filter: '' },
      { engine: 'cli', explain: 'cli', quiet: 'cli', filter: 'cli' }
    );

    expect(updated).toBe(true);
    expect(config).toEqual({
      engine: 'jest',
      explain: true,
      quiet: true
    });
    expect(messages).toContain('Default spec filter cleared.');
    expect(messages).toContain('Default explain mode set to: true');
  });

  it('rejects invalid config values via hooks and parsers', () => {
    expect(() => applyConfigUpdates({}, { depth: '1.5' }, { depth: 'cli' }))
      .toThrow('Invalid depth: 1.5');
    expect(() => applyConfigUpdates(
      {},
      { filter: '(unclosed' },
      { filter: 'cli' },
      { validateFilter: () => { throw new Error('Invalid filter regex'); } }
    )).toThrow('Invalid filter regex');
  });
});

describe('formatOptionsSummary', () => {
  it('hides smart/jest-only fields in fast mode and shows CI Report only when ci is enabled', () => {
    const fastSummary = formatOptionsSummary({
      base: 'main',
      lcov: 'coverage/lcov.info',
      limit: 80,
      showCovered: false,
      mode: 'fast',
      engine: null,
      depth: null,
      discoveryWorkers: 2,
      explain: false,
      fallback: 'error',
      dryRun: false,
      quiet: false,
      ci: false,
      ciReport: 'coverage/mo3ta-coverage-report.md',
      jestFlags: [],
      filterSource: null
    });

    expect(fastSummary).not.toContain('Engine:');
    expect(fastSummary).not.toContain('Depth:');
    expect(fastSummary).not.toContain('Discovery Workers:');
    expect(fastSummary).not.toContain('CI Report:');

    const jestSummary = formatOptionsSummary({
      base: 'main',
      lcov: 'coverage/lcov.info',
      limit: 80,
      showCovered: true,
      mode: 'smart',
      engine: 'jest',
      depth: 2,
      discoveryWorkers: 4,
      explain: true,
      fallback: 'native',
      dryRun: false,
      quiet: true,
      testLogPath: '/tmp/tests.log',
      ci: true,
      ciReport: 'coverage/report.md',
      jestFlags: ['--runInBand'],
      filterSource: 'src/'
    });

    expect(jestSummary).toContain('Engine: jest');
    expect(jestSummary).toContain('Depth: 2');
    expect(jestSummary).toContain('Discovery Workers: 4');
    expect(jestSummary).toContain('Fallback: native');
    expect(jestSummary).toContain('Explain: true');
    expect(jestSummary).toContain('CI Report: coverage/report.md');
    expect(jestSummary).toContain('Quiet: true (/tmp/tests.log)');
    expect(jestSummary).toContain('Jest Flags: --runInBand');
    expect(jestSummary).toContain('Filter: src/');
  });
});
