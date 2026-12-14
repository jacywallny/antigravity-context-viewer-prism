'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const accounts = { classic: 'classic@example.test', unified: 'unified@example.test' };
const runtime = process.env.AG_PRISM_ARTIFACT_RUNTIME || __dirname;
const accessFor = slot => `fixture-${slot}-access`;
const keyFor = slot => slot === 'unified' ? 'antigravity-unified' : 'antigravity';

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-context-meter-test-prism-240-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function mockWindowsLocker(store, locker) {
  const read = () => JSON.parse(fs.readFileSync(locker, 'utf8'));
  store.readWindowsSystemCredential = (strict, name = keyFor('classic')) => {
    const raw = read()[name] || null;
    return strict || raw === null ? raw : JSON.parse(raw);
  };
  store.restoreWindowsSystemCredential = (raw, name) => {
    const snapshot = read();
    if (raw === null) delete snapshot[name];
    else snapshot[name] = raw;
    fs.writeFileSync(locker, JSON.stringify(snapshot));
    return true;
  };
  return store;
}

function buildManager(modulePath, root, getHostUserStatus) {
  const { createDefaultSystemCredentialStore, createAccountsManager } = require(modulePath);
  const homeDir = path.join(root, 'home');
  const appDataDir = path.join(root, 'roaming');
  const credentialStore = mockWindowsLocker(createDefaultSystemCredentialStore({
    homeDir, appDataDir, windowsCredentialSlots: true,
  }), path.join(root, 'locker.json'));
  return createAccountsManager({
    homeDir, appDataDir, stateDir: path.join(root, 'state'), credentialStore,
    windowsCredentialSlots: true, getHostUserStatus,
    fetch: async (url, opts) => {
      assert.match(url, /\/userinfo$/);
      const slot = Object.keys(accounts).find(candidate => `Bearer ${accessFor(candidate)}` === opts.headers.Authorization);
      assert.ok(slot, 'identity verification uses only fixture tokens');
      return new Response(JSON.stringify({ email: accounts[slot] }));
    },
  });
}

function readIsolatedHost(root) {
  const gemini = path.join(root, 'home', '.gemini');
  const profile = path.join(root, 'roaming', 'Antigravity');
  const unifiedFlag = fs.existsSync(path.join(gemini, 'antigravity-unified-session'));
  const slot = unifiedFlag ? 'unified' : 'classic';
  const otherSlot = unifiedFlag ? 'classic' : 'unified';
  const locker = JSON.parse(fs.readFileSync(path.join(root, 'locker.json'), 'utf8'));
  assert.equal(locker[keyFor(otherSlot)], undefined);
  assert.equal(locker[`${keyFor(otherSlot)}-isolated`], undefined);
  const fileFor = key => path.join(gemini, `jetski-standalone-oauth-token${key === 'unified' ? '-unified' : ''}`);
  assert.equal(fs.existsSync(fileFor(otherSlot)), false);
  const raw = locker[keyFor(slot)];
  assert.equal(fs.readFileSync(fileFor(slot), 'utf8'), raw);
  assert.ok(Buffer.byteLength(raw) <= 2560);
  const payload = JSON.parse(raw);
  assert.equal(payload.token.access_token, accessFor(slot));
  assert.equal(payload.id_token_email, accounts[slot]);
  assert.equal(payload.id_token, undefined, 'Windows short form excludes large ID tokens');
  assert.equal(payload.auth_method, slot === 'unified' ? 'fixture_auth' : 'consumer');
  if (slot === 'unified') {
    assert.equal(payload.unified, true);
    assert.match(payload.writer_id, /^[A-Za-z0-9_-]{43}$/);
  } else {
    assert.equal(payload.unified, undefined);
    assert.equal(payload.writer_id, undefined);
  }
  const storage = JSON.parse(fs.readFileSync(path.join(profile, 'app_storage.json'), 'utf8'));
  assert.equal(storage['agy.onboarding.lastLoginUsername'], payload.id_token_email);
  assert.equal(storage.unrelated, 'keep');
  return payload;
}

async function startupWorker(modulePath, root, nonce, email) {
  let hostReported = false;
  const manager = buildManager(modulePath, root, async () => ({ email: hostReported ? readIsolatedHost(root).id_token_email : '' }));
  assert.equal(manager.commitStartupAccountSwitch(nonce), true);
  assert.equal(manager.commitStartupAccountSwitch(nonce), false, 'startup request is single-use');
  assert.equal(manager.getOverviewState().autoSwitchStatus.lastResult.verifiedEffective, undefined);
  hostReported = true;
  assert.equal((await manager.detectCurrentActiveAccount()).email, email);
  const result = manager.getOverviewState().autoSwitchStatus.lastResult;
  assert.equal(result.verifiedEffective, true);
  assert.equal(result.restartPending, false);
  assert.equal(result.ok, true);
}

async function requestWorker(modulePath, root, target) {
  const mgr = buildManager(modulePath, root, async () => ({ email: readIsolatedHost(root).id_token_email }));
  await mgr.detectCurrentActiveAccount();
  let startupNonce;
  const result = await mgr.switchActiveAccount(target, {
    skipTokenRefresh: true, deferCredentialWrite: true,
    restartClient: async request => { startupNonce = request.startupNonce; return { supported: true }; },
  });
  assert.equal(result.restartPending, true);
  assert.match(startupNonce, /^[a-f0-9]{32}$/);
  fs.writeFileSync(path.join(root, 'fixture-restart.json'), JSON.stringify({ startupNonce }));
}

if (process.argv[2] === '--request' || process.argv[2] === '--startup') {
  const run = process.argv[2] === '--request' ? requestWorker : startupWorker;
  run(...process.argv.slice(3)).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  test('recovered Windows runtime completes isolated Classic → Unified → Classic round trip across process restarts', async t => {
    const root = sandbox(t);
    const { builtinAsar, isHostVersionAtLeast } = require(path.join(runtime, 'asar-engine.js'));
    const { recoverHostInstallation } = require(path.join(runtime, 'host-recovery.js'));
    const archive = path.join(root, 'app.asar');
    const stock = path.join(root, 'stock');
    fs.mkdirSync(path.join(stock, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(stock, 'package.json'), JSON.stringify({ name: 'antigravity', version: '2.40.0' }));
    fs.writeFileSync(path.join(stock, 'dist', 'preload.js'), '"use strict";\nconst electron_1 = require("electron");\n');
    fs.writeFileSync(path.join(stock, 'dist', 'utils.js'), `"use strict";
exports.loadHubWindowUrl = loadHubWindowUrl;
async function loadHubWindowUrl(win, targetUrl, options) { await win.loadURL(targetUrl); }
function setupNodeWrapper(env) { return env; }
function createWindow(url, storageManager, options) {
  const windowOptions = { titleBarStyle: 'hidden' };
  const skipBootstrapMint = Boolean(options?.partition || options?.navigationPolicy);
  void loadHubWindowUrl(win, url, { skipBootstrapMint });
  return win;
}
`);
    fs.writeFileSync(path.join(stock, 'dist', 'main.js'), `const electron_1 = require('electron');
const gotTheLock = electron_1.app.requestSingleInstanceLock();
if (!gotTheLock) {
  electron_1.app.quit();
  process.exit(0);
}
`);
    await builtinAsar.createPackage(stock, archive);
    const result = await recoverHostInstallation({ asarPath: archive, stateDir: path.join(root, 'recovery'),
      forceInstall: true, noHotInject: true, recoverEnhance: false });
    assert.equal(result.ok, true, result.error || result.reason);
    assert.equal(result.hostVersion, '2.40.0');
    assert.equal(isHostVersionAtLeast('2.39.0', '2.40.0'), false);
    assert.equal(isHostVersionAtLeast('2.40.0', '2.40.0'), true);
    assert.equal(isHostVersionAtLeast('unknown', '2.40.0'), false);
    if (process.platform === 'win32') {
      assert.match(builtinAsar.extractFile(archive, 'dist/main.js').toString(), /commitAccountSwitchAtStartup\(\)/);
    }
    assert.deepEqual(builtinAsar.extractFile(archive, 'dist/attachment_scan.py'), fs.readFileSync(path.join(runtime, 'attachment_scan.py')));
    const unpacked = path.join(root, 'patched');
    builtinAsar.extractAll(archive, unpacked);
    const modulePath = path.join(unpacked, 'dist', 'meter-accounts.js');
    const gemini = path.join(root, 'home', '.gemini');
    const prof = path.join(root, 'roaming', 'Antigravity');
    fs.mkdirSync(gemini, { recursive: true });
    fs.mkdirSync(prof, { recursive: true });
    fs.writeFileSync(path.join(prof, 'credential-user-scope'), 'isolated');
    fs.writeFileSync(path.join(prof, 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': accounts.classic, unrelated: 'keep' }));
    fs.writeFileSync(path.join(root, 'locker.json'), '{}');
    const nowExpiry = new Date(Date.now() + 3_600_000).toISOString();
    const { createDefaultSystemCredentialStore } = require(modulePath);
    const locker = path.join(root, 'locker.json');
    const windows = mockWindowsLocker(createDefaultSystemCredentialStore({
      homeDir: path.join(root, 'home'), appDataDir: path.join(root, 'roaming'), windowsCredentialSlots: true,
    }), locker);
    assert.equal(windows.applyWindowsDesktopCredential({ email: accounts.classic, oauthSlot: 'classic',
      accessToken: accessFor('classic'), refreshToken: 'fixture-classic-refresh', expiresAt: nowExpiry }).ok, true);
    const manager = buildManager(modulePath, root, async () => ({ email: readIsolatedHost(root).id_token_email }));
    await manager.detectCurrentActiveAccount();
    const store = manager.loadStore();
    for (const slot of Object.keys(accounts)) {
      store.accounts[accounts[slot]] = { email: accounts[slot], oauthSlot: slot, credential: {
        accessToken: accessFor(slot), refreshToken: `fixture-${slot}-refresh`, expiresAt: nowExpiry,
        idToken: 'j'.repeat(2800), ...(slot === 'unified' ? { writerId: 'A'.repeat(43), authMethod: 'fixture_auth' } : {}),
      } };
    }
    manager.saveStore(store);
    for (const [previous, next] of [['classic', 'unified'], ['unified', 'classic']]) {
      // An earlier host login can leave a scoped credential for the old slot.
      const slots = JSON.parse(fs.readFileSync(locker, 'utf8'));
      slots[`${keyFor(previous)}-isolated`] = slots[keyFor(previous)];
      fs.writeFileSync(locker, JSON.stringify(slots));
      execFileSync(process.execPath, [__filename, '--request', modulePath, root, accounts[next]], { timeout: 10000 });
      const { startupNonce } = JSON.parse(fs.readFileSync(path.join(root, 'fixture-restart.json')));
      assert.equal(JSON.parse(fs.readFileSync(locker, 'utf8'))[keyFor(next)], undefined, 'no write before old process exits');
      execFileSync(process.execPath, [__filename, '--startup', modulePath, root, startupNonce, accounts[next]], { timeout: 10000 });
      const data = readIsolatedHost(root);
      assert.equal(data.id_token_email, accounts[next]);
      if (next === 'unified') assert.equal(data.writer_id, 'A'.repeat(43));
    }
    const old = fs.readFileSync(locker, 'utf8');
    const restore = windows.restoreWindowsSystemCredential;
    windows.restoreWindowsSystemCredential = (raw, name) => {
      if (name === 'antigravity' && raw === null) return false;
      return restore(raw, name);
    };
    const failed = windows.applyWindowsDesktopCredential({ email: accounts.unified, oauthSlot: 'unified',
      accessToken: accessFor('unified'), refreshToken: 'fixture-unified-refresh', expiresAt: nowExpiry });
    assert.equal(failed.ok, false);
    assert.equal(failed.rolledBack, true);
    assert.equal(readIsolatedHost(root).id_token_email, accounts.classic);
    assert.deepEqual(JSON.parse(fs.readFileSync(locker)), JSON.parse(old));
  });
}
