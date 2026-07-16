#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { emitKeypressEvents } from 'node:readline';

const HOME = path.resolve(process.env.HOME || '');
const TESTING = process.env.CLAUDE_CLEANUP_TESTING === '1';
const APPLICATIONS_ROOT = path.resolve(
  TESTING && process.env.CLAUDE_CLEANUP_APPLICATIONS_ROOT
    ? process.env.CLAUDE_CLEANUP_APPLICATIONS_ROOT
    : '/Applications',
);
const SECURITY_BIN =
  TESTING && process.env.CLAUDE_CLEANUP_SECURITY_BIN
    ? process.env.CLAUDE_CLEANUP_SECURITY_BIN
    : '/usr/bin/security';
const CREDENTIAL_SERVICES = ['Claude Code-credentials', 'Claude Safe Storage'];

const HELP = `Claude 应用残留查询与清理工具（仅 macOS）

用法：
  node claude-cleanup.mjs
  node claude-cleanup.mjs --delete
  node claude-cleanup.mjs --delete --include-integrations
  node claude-cleanup.mjs --delete --include-credentials
  node claude-cleanup.mjs --content-scan PATH

默认只扫描并报告，不会删除任何文件。

选项：
  --delete                打开多选界面，空格选择，Enter 删除已选项目
  --include-integrations  同时处理编辑器、Agent Studio 等第三方 Claude 集成
  --include-credentials   同时处理精确匹配的 Claude 钥匙串凭据
  --content-scan PATH     报告指定目录中内容含 claude/anthropic 的文件，永不自动删除
  --help                  显示帮助
`;

function fail(message) {
  console.error(`错误：${message}`);
  process.exitCode = 2;
}

function parseArguments(argv) {
  const options = {
    contentScan: null,
    delete: false,
    help: false,
    includeCredentials: false,
    includeIntegrations: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--delete') options.delete = true;
    else if (argument === '--include-integrations') {
      options.includeIntegrations = true;
    } else if (argument === '--include-credentials') {
      options.includeCredentials = true;
    } else if (argument === '--content-scan') {
      const scanPath = argv[index + 1];
      if (!scanPath || scanPath.startsWith('--')) {
        throw new Error('--content-scan 缺少目录参数');
      }
      options.contentScan = path.resolve(scanPath);
      index += 1;
    } else if (argument === '--help' || argument === '-h') options.help = true;
    else throw new Error(`未知参数：${argument}`);
  }

  return options;
}

function readableChildren(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch {
    return null;
  }
}

function safeChildren(directory) {
  return readableChildren(directory) ?? [];
}

function pathExists(filePath) {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function isClaudeLauncher(filePath) {
  if (!pathExists(filePath)) return false;
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      return /claude-code|anthropic/i.test(readlinkSync(filePath));
    }
    if (stat.isFile()) {
      return /claude-code|anthropic/i.test(readFileSync(filePath, 'utf8'));
    }
  } catch {
    return false;
  }
  return false;
}

function collectCandidates() {
  const candidates = new Map();

  function add(category, filePath, reason) {
    const absolutePath = path.resolve(filePath);
    if (!pathExists(absolutePath)) return;
    const existing = candidates.get(absolutePath);
    if (!existing || (existing.category !== 'core' && category === 'core')) {
      candidates.set(absolutePath, { category, path: absolutePath, reason });
    }
  }

  function addMatchingChildren(directory, expression, category, reason) {
    for (const entry of safeChildren(directory)) {
      if (expression.test(entry.name)) {
        add(category, path.join(directory, entry.name), reason);
      }
    }
  }

  const fixedCorePaths = [
    path.join(HOME, '.claude'),
    path.join(HOME, '.claude.json'),
    path.join(HOME, '.anthropic'),
    path.join(HOME, '.config', 'claude'),
    path.join(HOME, '.config', 'anthropic'),
    path.join(HOME, '.cache', 'claude'),
    path.join(HOME, '.cache', 'anthropic'),
    path.join(HOME, '.local', 'share', 'claude'),
    path.join(HOME, '.local', 'state', 'claude'),
    path.join(HOME, 'Library', 'Application Support', 'claude-agent-desktop'),
    path.join(HOME, 'Library', 'Caches', 'claude-cli-nodejs'),
    path.join(HOME, 'Library', 'Logs', 'Claude'),
    path.join(HOME, 'Applications', 'Claude.app'),
    path.join(HOME, 'Applications', 'Claude Code URL Handler.app'),
    path.join(APPLICATIONS_ROOT, 'Claude.app'),
    path.join(APPLICATIONS_ROOT, 'Claude Code URL Handler.app'),
  ];
  for (const filePath of fixedCorePaths) add('core', filePath, 'Claude 应用固定路径');
  const possibleLaunchers = [
    path.join(HOME, '.local', 'bin', 'claude'),
    path.join(HOME, '.npm-global', 'bin', 'claude'),
  ];
  if (!TESTING) {
    possibleLaunchers.push(
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    );
  }
  for (const launcher of possibleLaunchers) {
    if (isClaudeLauncher(launcher)) {
      add('core', launcher, 'Claude Code 启动命令');
    }
  }
  addMatchingChildren(
    HOME,
    /^(?:\.claude(?:\.json.*)?|\.anthropic)$/i,
    'core',
    'Claude 用户级配置',
  );

  const libraryRules = [
    ['Application Support', /^claude(?:$|[-_. ])/i, 'Claude Application Support'],
    ['Caches', /^(?:claude(?:$|[-_. ])|com\.anthropic\.claude)/i, 'Claude 缓存'],
    ['Preferences', /^com\.anthropic\.claude.*\.plist$/i, 'Claude 偏好设置'],
    ['HTTPStorages', /^com\.anthropic\.claude/i, 'Claude HTTP storage'],
    ['WebKit', /^(?:com\.anthropic\.claude|com\.claude-code-)/i, 'Claude WebKit 数据'],
    ['Saved Application State', /^com\.anthropic\.claude/i, 'Claude Saved State'],
    ['Containers', /^com\.anthropic\.claude/i, 'Claude sandbox container'],
    ['Group Containers', /anthropic.*claude|claude.*anthropic/i, 'Claude group container'],
    ['Application Scripts', /^com\.anthropic\.claude/i, 'Claude application scripts'],
    ['Cookies', /^com\.anthropic\.claude/i, 'Claude cookies'],
    ['LaunchAgents', /claude|anthropic/i, 'Claude LaunchAgent'],
  ];
  for (const [relativeDirectory, expression, reason] of libraryRules) {
    addMatchingChildren(
      path.join(HOME, 'Library', relativeDirectory),
      expression,
      'core',
      reason,
    );
  }
  addMatchingChildren(
    path.join(HOME, 'Library', 'Preferences', 'ByHost'),
    /^com\.anthropic\.claude.*\.plist$/i,
    'core',
    'Claude ByHost 偏好设置',
  );
  addMatchingChildren(
    path.join(HOME, 'Library', 'Application Support', 'CrashReporter'),
    /^Claude_.*\.plist$/i,
    'core',
    'Claude 崩溃记录',
  );

  const browserRoots = [
    ['Arc', 'User Data'],
    ['BraveSoftware', 'Brave-Browser'],
    ['Chromium'],
    ['Google', 'Chrome'],
    ['Microsoft Edge'],
    ['Vivaldi'],
    ['com.operasoftware.Opera'],
    ['Mozilla'],
  ];
  for (const segments of browserRoots) {
    addMatchingChildren(
      path.join(
        HOME,
        'Library',
        'Application Support',
        ...segments,
        'NativeMessagingHosts',
      ),
      /^com\.anthropic\.claude.*\.json$/i,
      'core',
      'Claude 浏览器 Native Messaging manifest',
    );
  }

  const editorIntegrationRoots = [
    path.join(HOME, '.vscode', 'extensions'),
    path.join(HOME, '.cursor', 'extensions'),
    path.join(HOME, 'Library', 'Application Support', 'Code', 'CachedExtensionVSIXs'),
    path.join(HOME, 'Library', 'Application Support', 'Cursor', 'CachedExtensionVSIXs'),
  ];
  for (const directory of editorIntegrationRoots) {
    addMatchingChildren(
      directory,
      /^anthropic\.claude-code(?:-|$)/i,
      'integration',
      '编辑器 Claude Code 集成',
    );
  }

  const agentStudioRoot = path.join(
    HOME,
    'Library',
    'Application Support',
    'com.agentstudiolab.agent-studio',
    'ccr',
  );
  for (const name of ['.claude-code-router', '.claude.json']) {
    add('integration', path.join(agentStudioRoot, name), 'Agent Studio Claude 集成');
  }

  const nvmVersionsRoot = path.join(HOME, '.nvm', 'versions', 'node');
  for (const version of safeChildren(nvmVersionsRoot)) {
    if (!version.isDirectory()) continue;
    const versionRoot = path.join(nvmVersionsRoot, version.name);
    const modulesRoot = path.join(versionRoot, 'lib', 'node_modules');
    const anthropicScope = path.join(modulesRoot, '@anthropic-ai');
    const scopeEntries = readableChildren(anthropicScope);
    const scopeContainsOnlyClaudeCode = Boolean(
      scopeEntries &&
      scopeEntries.every((entry) => entry.name === 'claude-code')
    );
    if (scopeContainsOnlyClaudeCode) {
      add(
        'core',
        anthropicScope,
        '只包含 Claude Code（或为空）的 NVM @anthropic-ai scope',
      );
    } else {
      add(
        'core',
        path.join(modulesRoot, '@anthropic-ai', 'claude-code'),
        'NVM 全局 Claude Code 包',
      );
    }
    add(
      'core',
      path.join(modulesRoot, 'claude-code-source-snapshot'),
      'NVM 全局 Claude Code snapshot 包',
    );
    const launcher = path.join(versionRoot, 'bin', 'claude');
    if (isClaudeLauncher(launcher)) add('core', launcher, 'Claude Code 命令链接');
  }

  if (!TESTING) {
    const npmRootResult = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' });
    if (npmRootResult.status === 0) {
      const modulesRoot = npmRootResult.stdout.trim();
      if (path.isAbsolute(modulesRoot)) {
        add(
          'core',
          path.join(modulesRoot, '@anthropic-ai', 'claude-code'),
          '当前 npm 全局 Claude Code 包',
        );
        add(
          'core',
          path.join(modulesRoot, 'claude-code-source-snapshot'),
          '当前 npm 全局 Claude Code snapshot 包',
        );
      }
    }
  }

  const applicationSearchRoots = [
    path.join(HOME, '.config'),
    path.join(HOME, '.cache'),
    path.join(HOME, '.local'),
    path.join(HOME, '.nvm', 'versions', 'node'),
    path.join(HOME, 'Applications'),
    path.join(HOME, 'Library', 'Application Support'),
    path.join(HOME, 'Library', 'Application Scripts'),
    path.join(HOME, 'Library', 'Caches'),
    path.join(HOME, 'Library', 'Containers'),
    path.join(HOME, 'Library', 'Cookies'),
    path.join(HOME, 'Library', 'Group Containers'),
    path.join(HOME, 'Library', 'HTTPStorages'),
    path.join(HOME, 'Library', 'LaunchAgents'),
    path.join(HOME, 'Library', 'Logs'),
    path.join(HOME, 'Library', 'Preferences'),
    path.join(HOME, 'Library', 'Saved Application State'),
    path.join(HOME, 'Library', 'WebKit'),
    APPLICATIONS_ROOT,
  ];
  if (!TESTING) {
    applicationSearchRoots.push(
      '/Library/Application Support',
      '/Library/Caches',
      '/Library/LaunchAgents',
      '/Library/LaunchDaemons',
      '/Library/Preferences',
    );
  }
  const existingSearchRoots = applicationSearchRoots.filter(pathExists);
  if (existingSearchRoots.length > 0) {
    const findResult = spawnSync(
      '/usr/bin/find',
      [
        ...existingSearchRoots,
        '-maxdepth',
        '5',
        '(',
        '-iname',
        '*claude*',
        '-o',
        '-iname',
        '*anthropic*',
        ')',
        '-print0',
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const output = findResult.stdout
      ? findResult.stdout.toString('utf8')
      : '';
    for (const match of output.split('\0').filter(Boolean)) {
      const absoluteMatch = path.resolve(match);
      const covered = [...candidates.keys()].some(
        (knownPath) =>
          absoluteMatch === knownPath ||
          absoluteMatch.startsWith(`${knownPath}${path.sep}`),
      );
      if (!covered) {
        add('review', absoluteMatch, '名称含 claude/anthropic，需人工判断');
      }
    }
  }

  return [...candidates.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
}

function describeCandidate(candidate) {
  let type = 'other';
  try {
    const stat = lstatSync(candidate.path);
    if (stat.isSymbolicLink()) type = 'link';
    else if (stat.isDirectory()) type = 'directory';
    else if (stat.isFile()) type = 'file';
  } catch {
    type = 'missing';
  }

  const sizeResult = spawnSync('/usr/bin/du', ['-sh', candidate.path], {
    encoding: 'utf8',
  });
  const size = sizeResult.status === 0
    ? sizeResult.stdout.trim().split(/\s+/u)[0]
    : '?';
  return { size, type };
}

function printCandidates(candidates) {
  console.log('Claude 应用残留扫描结果：');
  if (candidates.length === 0) {
    console.log('未发现已知 Claude 应用残留。');
    return;
  }
  for (const candidate of candidates) {
    const { size, type } = describeCandidate(candidate);
    console.log(
      `[${candidate.category}] ${type} ${size} ${candidate.path}\n` +
        `  原因：${candidate.reason}`,
    );
  }
}

function shortenHome(filePath) {
  if (filePath === HOME) return '~';
  if (filePath.startsWith(`${HOME}${path.sep}`)) {
    return `~${filePath.slice(HOME.length)}`;
  }
  return filePath;
}

function middleEllipsis(value, maximumLength) {
  if (maximumLength <= 0) return '';
  if (value.length <= maximumLength) return value;
  if (maximumLength <= 3) return '.'.repeat(maximumLength);
  const available = maximumLength - 1;
  const leftLength = Math.ceil(available / 2);
  const rightLength = Math.floor(available / 2);
  return `${value.slice(0, leftLength)}…${value.slice(-rightLength)}`;
}

function buildDeleteItems(candidates, credentialServices) {
  const nonOverlappingCandidates = candidates.filter(
    (candidate) =>
      !candidates.some(
        (possibleParent) =>
          possibleParent !== candidate &&
          candidate.path.startsWith(`${possibleParent.path}${path.sep}`),
      ),
  );
  const fileItems = nonOverlappingCandidates.map((candidate) => {
    const { size } = describeCandidate(candidate);
    return {
      candidate,
      category: candidate.category,
      kind: 'file',
      label: shortenHome(candidate.path),
      size,
    };
  });
  const credentialItems = credentialServices.map((service) => ({
    category: 'credential',
    kind: 'credential',
    label: service,
    service,
    size: 'key',
  }));
  return [...fileItems, ...credentialItems];
}

function createSelectionState() {
  return { cursor: 0, offset: 0, selected: new Set() };
}

function applySelectionKey(state, key, itemCount, viewportHeight) {
  let cursor = state.cursor;
  let offset = state.offset;
  const selected = new Set(state.selected);
  let action = null;

  if (key === 'up' || key === 'k') cursor = Math.max(0, cursor - 1);
  else if (key === 'down' || key === 'j') {
    cursor = Math.min(Math.max(0, itemCount - 1), cursor + 1);
  } else if (key === 'space' && itemCount > 0) {
    if (selected.has(cursor)) selected.delete(cursor);
    else selected.add(cursor);
  } else if (key === 'enter' && selected.size > 0) action = 'delete';
  else if (key === 'q' || key === 'escape') action = 'cancel';

  if (cursor < offset) offset = cursor;
  if (cursor >= offset + viewportHeight) offset = cursor - viewportHeight + 1;
  return { action, state: { cursor, offset, selected } };
}

function formatDeleteRow(item, index, state, columns) {
  const focused = index === state.cursor ? '>' : ' ';
  const checked = state.selected.has(index) ? 'x' : ' ';
  const tag = item.category === 'integration'
    ? ' [I]'
    : item.category === 'credential'
      ? ' [K]'
      : '';
  const prefix = `${focused} [${checked}] ${item.size.padStart(4)}${tag} `;
  return prefix + middleEllipsis(item.label, Math.max(0, columns - prefix.length));
}

function renderDeleteScreen(items, state, columns, rows) {
  const width = Math.max(30, columns);
  const viewportHeight = Math.max(1, rows - 7);
  const visibleItems = items.slice(state.offset, state.offset + viewportHeight);
  const lines = [
    `Claude 残留清理 · 已选 ${state.selected.size} 项`,
    '',
  ];
  for (let index = 0; index < viewportHeight; index += 1) {
    const item = visibleItems[index];
    lines.push(
      item
        ? formatDeleteRow(item, state.offset + index, state, width)
        : '',
    );
  }
  lines.push('', '↑↓/jk 移动 · 空格选择 · Enter 删除 · q 取消');
  lines.push(`[ 删除 ${state.selected.size} 项 ]`);
  return `\u001b[2J\u001b[H${lines.join('\n')}`;
}

function selectedIndexes(state) {
  return [...state.selected].sort((left, right) => left - right);
}

function runInjectedDeleteSelector(items) {
  let keys;
  try {
    keys = JSON.parse(process.env.CLAUDE_CLEANUP_TEST_KEYS || '[]');
  } catch {
    throw new Error('CLAUDE_CLEANUP_TEST_KEYS 必须是 JSON 数组');
  }
  if (!Array.isArray(keys)) {
    throw new Error('CLAUDE_CLEANUP_TEST_KEYS 必须是 JSON 数组');
  }

  const columns = Number(process.env.CLAUDE_CLEANUP_TEST_COLUMNS) || 80;
  const rows = Number(process.env.CLAUDE_CLEANUP_TEST_ROWS) || 24;
  const viewportHeight = Math.max(1, rows - 7);
  let state = createSelectionState();
  process.stdout.write('\u001b[?1049h\u001b[?25l');
  process.stdout.write(renderDeleteScreen(items, state, columns, rows));
  try {
    for (const key of keys) {
      const result = applySelectionKey(
        state,
        String(key),
        items.length,
        viewportHeight,
      );
      state = result.state;
      process.stdout.write(renderDeleteScreen(items, state, columns, rows));
      if (result.action) {
        return { action: result.action, selectedIndexes: selectedIndexes(state) };
      }
    }
    return { action: 'cancel', selectedIndexes: [] };
  } finally {
    process.stdout.write('\u001b[?25h\u001b[?1049l');
  }
}

function normalizeKey(character, key) {
  if (key?.name === 'up') return 'up';
  if (key?.name === 'down') return 'down';
  if (key?.name === 'return' || key?.name === 'enter') return 'enter';
  if (key?.name === 'escape') return 'escape';
  if (character === ' ') return 'space';
  if (character === 'j' || character === 'k' || character === 'q') {
    return character;
  }
  if (key?.ctrl && key?.name === 'c') return 'escape';
  return null;
}

function runTtyDeleteSelector(items) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const output = process.stdout;
    const columns = output.columns || 80;
    const rows = output.rows || 24;
    const viewportHeight = Math.max(1, rows - 7);
    const wasRaw = Boolean(input.isRaw);
    let state = createSelectionState();
    let finished = false;

    const render = () => output.write(renderDeleteScreen(items, state, columns, rows));
    const cleanup = () => {
      input.off('keypress', onKeypress);
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
      if (typeof input.setRawMode === 'function') input.setRawMode(wasRaw);
      input.pause();
      output.write('\u001b[?25h\u001b[?1049l');
    };
    const finish = (result) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(result);
    };
    const onKeypress = (character, key) => {
      try {
        const normalized = normalizeKey(character, key);
        if (!normalized) return;
        const result = applySelectionKey(
          state,
          normalized,
          items.length,
          viewportHeight,
        );
        state = result.state;
        render();
        if (result.action) {
          finish({
            action: result.action,
            selectedIndexes: selectedIndexes(state),
          });
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    const onSigint = () => finish({ action: 'cancel', selectedIndexes: [] });
    const onSigterm = () => finish({ action: 'cancel', selectedIndexes: [] });

    try {
      emitKeypressEvents(input);
      input.on('keypress', onKeypress);
      process.on('SIGINT', onSigint);
      process.on('SIGTERM', onSigterm);
      input.setRawMode(true);
      input.resume();
      output.write('\u001b[?1049h\u001b[?25l');
      render();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

async function runDeleteSelector(items) {
  if (TESTING && process.env.CLAUDE_CLEANUP_TEST_KEYS !== undefined) {
    return runInjectedDeleteSelector(items);
  }
  return runTtyDeleteSelector(items);
}

function printContentMatches(scanPath) {
  if (!pathExists(scanPath)) {
    throw new Error(`内容扫描路径不存在：${scanPath}`);
  }
  const result = spawnSync(
    'rg',
    [
      '-l',
      '-0',
      '-i',
      '--hidden',
      '--glob',
      '!.git/**',
      '--glob',
      '!node_modules/**',
      'claude|anthropic',
      scanPath,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );

  if (result.error?.code === 'ENOENT') {
    console.warn('警告：未找到 rg，已跳过内容扫描。');
    return;
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`rg 内容扫描失败，退出码：${result.status}`);
  }
  const output = result.stdout ? result.stdout.toString('utf8') : '';
  const matches = output.split('\0').filter(Boolean).sort();
  console.log(`\n内容匹配（仅报告）：${scanPath}`);
  if (matches.length === 0) {
    console.log('未发现内容匹配。');
    return;
  }
  for (const match of matches) console.log(`[content] ${match}`);
}

function collectCredentialServices() {
  const found = [];
  for (const service of CREDENTIAL_SERVICES) {
    const result = spawnSync(
      SECURITY_BIN,
      ['find-generic-password', '-s', service],
      { encoding: 'utf8' },
    );
    if (result.status === 0) found.push(service);
  }
  return found;
}

function printCredentialServices(services) {
  if (services.length === 0) {
    console.log('\n未发现精确匹配的 Claude 钥匙串项目。');
    return;
  }
  console.log('\nClaude 钥匙串项目：');
  for (const service of services) console.log(`[credential] ${service}`);
}

function deleteCredentialServices(services) {
  const failures = [];
  let deletedCount = 0;
  for (const service of services) {
    const result = spawnSync(
      SECURITY_BIN,
      ['delete-generic-password', '-s', service],
      { encoding: 'utf8' },
    );
    if (result.status === 0) deletedCount += 1;
    else failures.push(`钥匙串 ${service}：删除失败`);
  }
  return { deletedCount, failures };
}

function isDangerousDeletePath(filePath) {
  const absolutePath = path.resolve(filePath);
  const filesystemRoot = path.parse(absolutePath).root;
  return (
    absolutePath === filesystemRoot ||
    absolutePath === HOME ||
    absolutePath === APPLICATIONS_ROOT
  );
}

function deleteCandidates(candidates) {
  const approvedPaths = new Set(candidates.map((candidate) => candidate.path));
  const failures = [];
  let deletedCount = 0;

  for (const candidate of candidates) {
    if (!approvedPaths.has(candidate.path) || isDangerousDeletePath(candidate.path)) {
      failures.push(`${candidate.path}：安全检查拒绝删除`);
      continue;
    }
    try {
      rmSync(candidate.path, { force: true, recursive: true });
      if (pathExists(candidate.path)) {
        failures.push(`${candidate.path}：删除后路径仍然存在`);
      } else {
        deletedCount += 1;
      }
    } catch (error) {
      failures.push(`${candidate.path}：${error.message}`);
    }
  }

  return { deletedCount, failures };
}

async function main() {
  if (process.platform !== 'darwin' && !TESTING) {
    fail('本脚本仅支持 macOS');
    return;
  }
  if (!HOME || HOME === path.parse(HOME).root) {
    fail('HOME 无效');
    return;
  }

  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    fail(error.message);
    return;
  }

  if (options.help) {
    console.log(HELP);
    return;
  }

  const candidates = collectCandidates();
  if (options.contentScan) {
    try {
      printContentMatches(options.contentScan);
    } catch (error) {
      fail(error.message);
      return;
    }
  }
  const credentialServices = options.includeCredentials
    ? collectCredentialServices()
    : [];
  if (!options.delete) {
    printCandidates(candidates);
    if (options.includeCredentials) printCredentialServices(credentialServices);
    console.log('\nDry-run 完成：没有删除任何内容。');
    return;
  }

  const eligibleCandidates = candidates.filter(
    (candidate) =>
      candidate.category === 'core' ||
      (options.includeIntegrations && candidate.category === 'integration'),
  );
  if (eligibleCandidates.length === 0 && credentialServices.length === 0) {
    console.log('\n没有符合当前删除选项的文件残留。');
    return;
  }
  const hasInjectedKeys =
    TESTING && process.env.CLAUDE_CLEANUP_TEST_KEYS !== undefined;
  if (
    !hasInjectedKeys &&
    (!process.stdin.isTTY ||
      !process.stdout.isTTY ||
      typeof process.stdin.setRawMode !== 'function')
  ) {
    fail('删除模式需要交互式终端');
    return;
  }

  const items = buildDeleteItems(eligibleCandidates, credentialServices);
  let selection;
  try {
    selection = await runDeleteSelector(items);
  } catch (error) {
    fail(`交互界面失败：${error.message}`);
    return;
  }
  if (selection.action !== 'delete') {
    console.log('已取消，没有删除任何内容。');
    process.exitCode = 3;
    return;
  }

  const selectedItems = selection.selectedIndexes.map((index) => items[index]);
  const selectedCandidates = selectedItems
    .filter((item) => item.kind === 'file')
    .map((item) => item.candidate);
  const selectedCredentialServices = selectedItems
    .filter((item) => item.kind === 'credential')
    .map((item) => item.service);
  const fileDeletion = deleteCandidates(selectedCandidates);
  const credentialDeletion = deleteCredentialServices(
    selectedCredentialServices,
  );
  const failures = [
    ...fileDeletion.failures,
    ...credentialDeletion.failures,
  ];
  const deletedCount =
    fileDeletion.deletedCount + credentialDeletion.deletedCount;
  if (failures.length > 0) {
    console.error('\n以下项目删除失败：');
    for (const failure of failures) console.error(`  ${failure}`);
    process.exitCode = 1;
  }
  console.log(`\n已删除 ${deletedCount} 项。`);
}

await main();
