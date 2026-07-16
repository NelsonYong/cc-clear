# Claude Cleanup TUI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the verbose typed-confirmation delete flow with a dependency-free macOS terminal multi-select UI whose items start unchecked.

**Architecture:** Keep candidate discovery and deletion safety in `claude-cleanup.mjs`. Add pure selection-state and rendering helpers plus one TTY adapter; tests inject named key sequences only when `CLAUDE_CLEANUP_TESTING=1`, while production deletion requires a real TTY.

**Tech Stack:** Node.js 18+ ESM, built-in `readline`, ANSI terminal control sequences, Node built-in test runner.

## Global Constraints

- macOS only; no third-party packages.
- All items start unchecked.
- Space toggles, arrows or `j/k` move, Enter deletes selected items, `q` or Escape cancels.
- `review` candidates never enter the delete UI.
- `integration` and credential rows require their existing explicit flags.
- Non-TTY production deletion exits with code 2 and deletes nothing.
- Symlinks are unlinked without following their targets.
- Existing dry-run and content-scan behavior remains unchanged.

---

### Task 1: Lock the new delete contract with failing black-box tests

**Files:**
- Modify: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/work/claude-cleanup.test.mjs`
- Test: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/work/claude-cleanup.test.mjs`

**Interfaces:**
- Consumes: existing `runScript(args, fixture, input, extraEnvironment)` helper.
- Produces: `runTui(args, fixture, keys)` helper that sets `CLAUDE_CLEANUP_TEST_KEYS` to a JSON array of key names.

- [ ] **Step 1: Add failing tests for initial state, selection, cancellation, and non-TTY refusal**

~~~js
function runTui(args, fixture, keys) {
  return runScript(args, fixture, '', {
    CLAUDE_CLEANUP_TEST_KEYS: JSON.stringify(keys),
    CLAUDE_CLEANUP_TEST_COLUMNS: '80',
    CLAUDE_CLEANUP_TEST_ROWS: '12',
  });
}

test('delete UI starts unchecked and Enter with zero selections deletes nothing', () => {
  const fixture = createFixture();
  const result = runTui(['--delete'], fixture, ['enter', 'q']);
  assert.equal(result.status, 3);
  assert.match(result.stdout, /已选 0 项/);
  assert.equal(existsSync(fixture.corePath), true);
});

test('Space selects the focused item and Enter deletes only that item', () => {
  const fixture = createFixture();
  const result = runTui(['--delete'], fixture, ['space', 'enter']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(fixture.corePath), false);
  assert.equal(existsSync(fixture.integrationPath), true);
});

test('q and Escape cancel without deletion', () => {
  for (const key of ['q', 'escape']) {
    const fixture = createFixture();
    const result = runTui(['--delete'], fixture, ['space', key]);
    assert.equal(result.status, 3);
    assert.equal(existsSync(fixture.corePath), true);
  }
});

test('production delete refuses a non-TTY stdin', () => {
  const fixture = createFixture();
  const result = runScript(['--delete'], fixture, '');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /交互式终端/);
  assert.equal(existsSync(fixture.corePath), true);
});
~~~

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `node --test --test-name-pattern='delete UI|Space selects|q and Escape|non-TTY' work/claude-cleanup.test.mjs`

Expected: FAIL because `CLAUDE_CLEANUP_TEST_KEYS` is not consumed and the old flow still expects `DELETE CLAUDE`.

- [ ] **Step 3: Replace old fixed-confirmation assertions with injected-key assertions**

Update every existing `--delete` test to use named key sequences. A single-candidate fixture uses `['space', 'enter']`; integration deletion moves to the integration row before toggling; cancellation uses `['q']` or `['escape']`.

- [ ] **Step 4: Run the full test file and confirm failures are only TUI-contract failures**

Run: `node --test work/claude-cleanup.test.mjs`

Expected: FAIL with assertions showing the old verbose confirmation flow.

### Task 2: Add pure selector state, compact rendering, and TTY lifecycle

**Files:**
- Modify: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/outputs/claude-cleanup.mjs`
- Test: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/work/claude-cleanup.test.mjs`

**Interfaces:**
- Produces: `applySelectionKey(state, key, itemCount) -> { state, action }`.
- Produces: `renderDeleteScreen(items, state, columns, rows) -> string`.
- Produces: `runDeleteSelector(items) -> Promise<{ action: 'delete'|'cancel', selectedIndexes: number[] }>`.

- [ ] **Step 1: Add selection-state helpers**

State shape:

~~~js
{
  cursor: 0,
  offset: 0,
  selected: new Set(),
}
~~~

`applySelectionKey` clamps movement, toggles only on `space`, returns `delete` only when Enter is pressed with at least one selected row, and returns `cancel` on `q` or Escape.

- [ ] **Step 2: Add compact row and screen rendering**

Rows use `> [ ] SIZE PATH`, replace the HOME prefix with `~`, middle-truncate paths to the terminal width, and keep five fixed lines for title, help, blank spacing, and `[ 删除 N 项 ]`. The viewport height is `Math.max(1, rows - 7)` and the cursor remains inside `offset..offset+viewportHeight-1`.

- [ ] **Step 3: Add production TTY and test-key adapters**

Production uses `readline.emitKeypressEvents(process.stdin)`, `process.stdin.setRawMode(true)`, alternate-screen entry `\u001b[?1049h`, hidden cursor `\u001b[?25l`, and matching cleanup sequences. Test mode parses `CLAUDE_CLEANUP_TEST_KEYS` only when `CLAUDE_CLEANUP_TESTING=1` and feeds the same pure reducer.

- [ ] **Step 4: Guarantee cleanup on every exit path**

Wrap the selector in `try/finally`; remove keypress and signal listeners, disable raw mode, show the cursor, and leave the alternate screen. `SIGINT` and `SIGTERM` resolve as cancellation after cleanup.

- [ ] **Step 5: Route `--delete` directly into the selector**

Do not call `printCandidates` before the selector. Build rows from core candidates, optional integrations, and optional credentials. If production stdin/stdout is not a TTY, call `fail('删除模式需要交互式终端')` and return without deletion.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run: `node --test --test-name-pattern='delete UI|Space selects|q and Escape|non-TTY' work/claude-cleanup.test.mjs`

Expected: PASS.

### Task 3: Preserve per-row deletion boundaries and concise completion output

**Files:**
- Modify: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/outputs/claude-cleanup.mjs`
- Modify: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/work/claude-cleanup.test.mjs`

**Interfaces:**
- `deleteCandidates(candidates) -> { deletedCount: number, failures: string[] }`.
- `deleteCredentialServices(services) -> { deletedCount: number, failures: string[] }`.

- [ ] **Step 1: Add a failing nested-candidate test**

Create an NVM `@anthropic-ai` scope containing only `claude-code`, assert the UI contains one parent row rather than overlapping parent and child rows, select it, and verify deletion removes only that displayed boundary.

- [ ] **Step 2: Eliminate overlapping explicit candidates at collection time**

When a readable NVM `@anthropic-ai` scope is empty or contains only `claude-code`, add the scope as core and do not separately add its `claude-code` child. When other packages exist, keep the scope and other packages, and add only the exact child as core.

- [ ] **Step 3: Make deletion output concise**

Stop printing one success line per path and stop printing the full post-delete scan. Count successful file and credential deletions, print `已删除 N 项。`, print failures individually, and verify each selected path is absent after deletion.

- [ ] **Step 4: Run the full suite**

Run: `node --test work/claude-cleanup.test.mjs`

Expected: all tests PASS.

### Task 4: Final verification

**Files:**
- Verify: `/Users/yangjie.ugreen/Documents/Codex/2026-07-16/ban/outputs/claude-cleanup.mjs`
- Verify: `/Users/yangjie.ugreen/.local/bin/cclear`

- [ ] **Step 1: Check syntax**

Run: `node --check outputs/claude-cleanup.mjs`

Expected: exit 0 with no output.

- [ ] **Step 2: Run all tests**

Run: `node --test work/claude-cleanup.test.mjs`

Expected: zero failures.

- [ ] **Step 3: Verify the existing symlink and help command**

Run: `readlink ~/.local/bin/cclear` and `cclear --help`.

Expected: the link targets the delivered script and help exits 0.

- [ ] **Step 4: Run real HOME dry-run only**

Run: `cclear`

Expected: exit 0, candidates reported, and `Dry-run 完成：没有删除任何内容。` printed.

- [ ] **Step 5: Exercise the real TUI without deletion**

Run `cclear --delete` in a PTY, verify all boxes start unchecked, move and toggle an item, then press `q` and confirm the candidate still exists.

Expected: exit 3, terminal state restored, no deletion.

## Execution Notes

The workspace is not a Git repository, so commit steps are intentionally omitted. The current collaboration rules also prohibit unrequested subagent dispatch, so this plan is executed inline with `superpowers:executing-plans`.
