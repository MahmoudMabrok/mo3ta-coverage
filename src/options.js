export const VALID_MODES = ['fast', 'smart', 'full'];
export const VALID_ENGINES = ['native', 'jest'];
export const VALID_FALLBACKS = ['error', 'native'];

export const OPTION_DEFAULTS = {
  base: 'origin/main',
  lcov: 'coverage/lcov.info',
  limit: 80,
  ciReport: 'coverage/mo3ta-coverage-report.md',
  mode: 'smart',
  engine: 'native',
  depth: 2,
  discoveryWorkers: 2,
  fallback: 'error',
  showCovered: false,
  ci: false,
  explain: false,
  dryRun: false,
  quiet: false
};

export const CLI_OPTION_KEYS = [
  'base',
  'lcov',
  'limit',
  'showCovered',
  'ci',
  'ciReport',
  'mode',
  'engine',
  'depth',
  'discoveryWorkers',
  'explain',
  'fallback',
  'files',
  'filesFrom',
  'jest',
  'dryRun',
  'filter',
  'quiet'
];

export const CONFIG_OPTION_KEYS = [
  'base',
  'mode',
  'engine',
  'depth',
  'discoveryWorkers',
  'fallback',
  'explain',
  'filter',
  'jest',
  'quiet'
];

/**
 * Parses a boolean flag from a boolean or `'true'` / `'false'` string.
 * @param {boolean|string} value
 * @param {string} name
 * @returns {boolean}
 */
export function parseBooleanOption(value, name) {
  if (typeof value === 'boolean') return value;
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Invalid ${name}: ${value}. Expected true or false.`);
}

/**
 * Validates and normalizes an enum flag against an allow-list.
 * @param {string} value
 * @param {readonly string[]} allowed
 * @param {string} name
 * @returns {string}
 */
export function parseEnumOption(value, allowed, name) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new Error(`Invalid ${name}: ${value}. Expected one of: ${allowed.join(', ')}.`);
  }
  return normalized;
}

/**
 * Parses an integer option within `[min, max]`, rejecting floats or trailing text.
 * @param {number|string} value
 * @param {number} min
 * @param {number} max
 * @param {string} name
 * @returns {number}
 */
export function parseIntInRange(value, min, max, name) {
  let parsed;
  if (typeof value === 'number') {
    parsed = Number.isInteger(value) ? value : NaN;
  } else {
    const trimmed = String(value ?? '').trim();
    parsed = /^-?\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : NaN;
  }
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}: ${value}. Expected an integer between ${min} and ${max}.`);
  }
  return parsed;
}

/**
 * Parses a coverage percentage limit in `[0, 100]`.
 * @param {number|string} value
 * @returns {number}
 */
export function parseLimitOption(value) {
  let parsed;
  if (typeof value === 'number') {
    parsed = Number.isFinite(value) ? value : NaN;
  } else {
    const trimmed = String(value ?? '').trim();
    parsed = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : NaN;
  }
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`Invalid limit: ${value}. Expected a number between 0 and 100.`);
  }
  return parsed;
}

/**
 * Ensures a string flag value (branch, file path) is non-empty and was not
 * accidentally populated with a following `--flag` token.
 * @param {string} value
 * @param {string} name
 * @returns {string}
 */
export function parseNonFlagValue(value, name) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    throw new Error(`Invalid ${name}: value cannot be empty.`);
  }
  if (trimmed.startsWith('--')) {
    throw new Error(`Invalid ${name}: "${trimmed}" looks like a CLI flag. Provide a value after --${name}.`);
  }
  return trimmed;
}

/**
 * Commander accumulator for repeatable/comma-separated `--jest` flags.
 * @param {string} value
 * @param {string[]} [previous]
 * @returns {string[]}
 */
export function collectJestFlags(value, previous) {
  const list = Array.isArray(previous) && previous.length > 0 ? previous : [];
  return list.concat(String(value).split(',').map(flag => flag.trim()).filter(Boolean));
}

/**
 * Validates that a parsed `.mo3ta-coverage.json` payload is a plain object.
 * @param {unknown} parsed
 * @param {string} configPath
 * @returns {Record<string, unknown>}
 */
export function validateConfigObject(parsed, configPath) {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Could not parse ${configPath}: expected a JSON object.`);
  }
  return parsed;
}

function pickOption(key, cliOptions, cliSources, config) {
  if (cliSources[key] === 'cli') {
    return cliOptions[key];
  }
  if (config[key] !== undefined && config[key] !== null) {
    return config[key];
  }
  if (cliOptions[key] !== undefined && cliOptions[key] !== null) {
    return cliOptions[key];
  }
  return OPTION_DEFAULTS[key];
}

/**
 * Merges CLI options, `.mo3ta-coverage.json`, and defaults with strict
 * `CLI > config > defaults` precedence, returning normalized options and
 * non-fatal warnings for ignored CLI flags.
 *
 * @param {Record<string, unknown>} [cliOptions]
 * @param {Record<string, string|undefined>} [cliSources]
 * @param {Record<string, unknown>} [config]
 * @returns {{ options: Record<string, unknown>, warnings: string[] }}
 */
export function resolveCliOptions(cliOptions = {}, cliSources = {}, config = {}) {
  const warnings = [];

  const base = parseNonFlagValue(pickOption('base', cliOptions, cliSources, config), 'base');
  const lcov = parseNonFlagValue(pickOption('lcov', cliOptions, cliSources, config), 'lcov');
  const ciReport = parseNonFlagValue(pickOption('ciReport', cliOptions, cliSources, config), 'ciReport');
  const limit = parseLimitOption(pickOption('limit', cliOptions, cliSources, config));

  const showCovered = parseBooleanOption(pickOption('showCovered', cliOptions, cliSources, config), 'showCovered');
  const ci = parseBooleanOption(pickOption('ci', cliOptions, cliSources, config), 'ci');
  const dryRun = parseBooleanOption(pickOption('dryRun', cliOptions, cliSources, config), 'dryRun');
  const quiet = parseBooleanOption(pickOption('quiet', cliOptions, cliSources, config), 'quiet');
  const explain = parseBooleanOption(pickOption('explain', cliOptions, cliSources, config), 'explain');

  const mode = parseEnumOption(pickOption('mode', cliOptions, cliSources, config), VALID_MODES, 'mode');

  const candidateEngine = parseEnumOption(
    pickOption('engine', cliOptions, cliSources, config),
    VALID_ENGINES,
    'engine'
  );
  if (cliSources.engine === 'cli' && candidateEngine === 'jest' && mode !== 'smart') {
    throw new Error(`--engine jest is only supported in smart mode (got mode: ${mode}).`);
  }
  const engine = mode === 'smart' ? candidateEngine : null;

  let depth = null;
  if (mode === 'smart') {
    depth = parseIntInRange(pickOption('depth', cliOptions, cliSources, config), 1, 10, 'depth');
  } else if (cliSources.depth === 'cli') {
    parseIntInRange(cliOptions.depth, 1, 10, 'depth');
    warnings.push(`--depth is only used in smart mode (ignored in ${mode} mode).`);
  }

  const discoveryWorkers = parseIntInRange(
    pickOption('discoveryWorkers', cliOptions, cliSources, config),
    1,
    16,
    'discoveryWorkers'
  );
  if (cliSources.discoveryWorkers === 'cli' && engine !== 'jest') {
    warnings.push(`--discoveryWorkers is only used with --engine jest (current: mode=${mode}, engine=${engine || 'n/a'}).`);
  }

  const fallback = parseEnumOption(
    pickOption('fallback', cliOptions, cliSources, config),
    VALID_FALLBACKS,
    'fallback'
  );
  if (cliSources.fallback === 'cli' && engine !== 'jest') {
    warnings.push(`--fallback is only used with --engine jest (current: mode=${mode}, engine=${engine || 'n/a'}).`);
  }

  if (cliSources.explain === 'cli' && explain && engine !== 'jest') {
    warnings.push(`--explain is only used with --engine jest (current: mode=${mode}, engine=${engine || 'n/a'}).`);
  }

  if (cliSources.ciReport === 'cli' && !ci) {
    warnings.push('--ciReport is only used when --ci is enabled.');
  }

  const resolved = {
    base,
    lcov,
    limit,
    showCovered,
    ci,
    ciReport,
    mode,
    engine,
    depth,
    discoveryWorkers,
    explain,
    fallback,
    dryRun,
    quiet
  };

  if (cliOptions.files !== undefined) {
    resolved.files = cliOptions.files;
  }

  if (cliOptions.filesFrom !== undefined) {
    resolved.filesFrom = parseNonFlagValue(cliOptions.filesFrom, 'filesFrom');
  }

  const jestVal = cliSources.jest === 'cli'
    ? cliOptions.jest
    : (config.jest !== undefined && config.jest !== null ? config.jest : cliOptions.jest);
  if (jestVal !== undefined && jestVal !== null) {
    resolved.jest = jestVal;
  }

  const filterVal = cliSources.filter === 'cli'
    ? cliOptions.filter
    : (config.filter !== undefined && config.filter !== null ? config.filter : cliOptions.filter);
  if (filterVal !== undefined && filterVal !== null && String(filterVal).trim() !== '') {
    resolved.filter = String(filterVal).trim();
  }

  return { options: resolved, warnings };
}

/**
 * Validates and applies `mo3ta-coverage config` updates to a copy of the
 * existing config object.
 *
 * @param {Record<string, unknown>} [currentConfig]
 * @param {Record<string, unknown>} [cliOptions]
 * @param {Record<string, string|undefined>} [cliSources]
 * @param {{ verifyBase?: (base: string) => void, validateFilter?: (pattern: string) => unknown }} [hooks]
 * @returns {{ config: Record<string, unknown>, updated: boolean, messages: string[] }}
 */
export function applyConfigUpdates(currentConfig = {}, cliOptions = {}, cliSources = {}, hooks = {}) {
  const nextConfig = { ...currentConfig };
  const messages = [];
  let updated = false;

  const isSet = (key) => cliSources[key] === 'cli';

  if (isSet('base')) {
    const base = parseNonFlagValue(cliOptions.base, 'base');
    if (hooks.verifyBase) {
      hooks.verifyBase(base);
    }
    nextConfig.base = base;
    updated = true;
    messages.push(`Default base branch set to: ${base}`);
  }

  if (isSet('mode')) {
    nextConfig.mode = parseEnumOption(cliOptions.mode, VALID_MODES, 'mode');
    updated = true;
    messages.push(`Default mode set to: ${nextConfig.mode}`);
  }

  if (isSet('engine')) {
    nextConfig.engine = parseEnumOption(cliOptions.engine, VALID_ENGINES, 'engine');
    updated = true;
    messages.push(`Default smart-mode engine set to: ${nextConfig.engine}`);
  }

  if (isSet('depth')) {
    nextConfig.depth = parseIntInRange(cliOptions.depth, 1, 10, 'depth');
    updated = true;
    messages.push(`Default smart-mode depth set to: ${nextConfig.depth}`);
  }

  if (isSet('discoveryWorkers')) {
    nextConfig.discoveryWorkers = parseIntInRange(cliOptions.discoveryWorkers, 1, 16, 'discoveryWorkers');
    updated = true;
    messages.push(`Default discovery workers set to: ${nextConfig.discoveryWorkers}`);
  }

  if (isSet('fallback')) {
    nextConfig.fallback = parseEnumOption(cliOptions.fallback, VALID_FALLBACKS, 'fallback');
    updated = true;
    messages.push(`Default Jest discovery fallback set to: ${nextConfig.fallback}`);
  }

  if (isSet('explain')) {
    nextConfig.explain = parseBooleanOption(cliOptions.explain, 'explain');
    updated = true;
    messages.push(`Default explain mode set to: ${nextConfig.explain}`);
  }

  if (isSet('filter')) {
    const pattern = String(cliOptions.filter ?? '').trim();
    if (pattern === '') {
      delete nextConfig.filter;
      updated = true;
      messages.push('Default spec filter cleared.');
    } else {
      if (hooks.validateFilter) {
        hooks.validateFilter(pattern);
      }
      nextConfig.filter = pattern;
      updated = true;
      messages.push(`Default spec filter set to: ${pattern}`);
    }
  }

  if (isSet('jest')) {
    nextConfig.jest = cliOptions.jest;
    updated = true;
    messages.push(`Default Jest flags set to: ${Array.isArray(cliOptions.jest) ? cliOptions.jest.join(' ') : cliOptions.jest}`);
  }

  if (isSet('quiet')) {
    nextConfig.quiet = parseBooleanOption(cliOptions.quiet, 'quiet');
    updated = true;
    messages.push(`Default quiet mode set to: ${nextConfig.quiet}`);
  }

  return { config: nextConfig, updated, messages };
}

/**
 * Formats the startup `Options:` summary block, showing only options
 * applicable to the active mode and engine.
 *
 * @param {{
 *   base: string,
 *   lcov: string,
 *   limit: number,
 *   showCovered: boolean,
 *   mode: string,
 *   engine: string|null,
 *   depth: number|null,
 *   discoveryWorkers: number,
 *   explain: boolean,
 *   fallback: string,
 *   dryRun: boolean,
 *   quiet: boolean,
 *   testLogPath?: string|null,
 *   ci: boolean,
 *   ciReport?: string,
 *   jestFlags?: string[],
 *   filterSource?: string|null
 * }} options
 * @returns {string}
 */
export function formatOptionsSummary(options) {
  const lines = [
    'Options:',
    `  Base Branch: ${options.base}`,
    `  Mode: ${options.mode}`
  ];

  if (options.mode === 'smart') {
    lines.push(`  Engine: ${options.engine || 'native'}`);
    lines.push(`  Depth: ${options.depth}`);

    if (options.engine === 'jest') {
      lines.push(`  Discovery Workers: ${options.discoveryWorkers}`);
      lines.push(`  Fallback: ${options.fallback}`);
      lines.push(`  Explain: ${options.explain}`);
    }
  }

  lines.push(`  Coverage Limit: ${options.limit}%`);
  lines.push(`  LCOV Path: ${options.lcov}`);
  lines.push(`  Show Covered Lines: ${options.showCovered}`);
  lines.push(`  CI Mode: ${options.ci}`);

  if (options.ci && options.ciReport) {
    lines.push(`  CI Report: ${options.ciReport}`);
  }

  if (options.quiet && options.testLogPath) {
    lines.push(`  Quiet: true (${options.testLogPath})`);
  } else {
    lines.push(`  Quiet: ${options.quiet}`);
  }

  lines.push(`  Dry Run: ${options.dryRun}`);
  lines.push(`  Jest Flags: ${options.jestFlags && options.jestFlags.length ? options.jestFlags.join(' ') : '(none)'}`);
  lines.push(`  Filter: ${options.filterSource || '(none)'}`);

  return lines.join('\n');
}
