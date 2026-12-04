'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { builtinAsar } = require('./asar-engine');
const { makeSupervisor } = require('./windows-unified');

const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-context-meter-test-unified-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = {
    exe: path.join(dir, 'Antigravity.exe'), asarPath: path.join(dir, 'app.asar'),
    stateDir: path.join(dir, 'data'), profile: path.join(dir, 'profile'), statusPath: path.join(dir, 'status.json')
  };
  fs.writeFileSync(config.exe, 'fixture only');
  return { dir, config };
}

async function stock(root, archive, version, compatible = true) {
  const dir = fs.mkdtempSync(path.join(root, 'stock-'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'antigravity', version }));
  fs.writeFileSync(path.join(dir, 'dist', 'preload.js'), '"use strict";\nconst electron_1 = require("electron");\n');
  fs.writeFileSync(path.join(dir, 'dist', 'utils.js'), compatible ? `"use strict";
exports.loadHubWindowUrl = loadHubWindowUrl;
async function loadHubWindowUrl(win, targetUrl, options) { await win.loadURL(targetUrl); }
function setupNodeWrapper(env) { return env; }
function createWindow(url, storageManager, options) {
  const windowOptions = { titleBarStyle: 'hidden' };
  const skipBootstrapMint = Boolean(options?.partition || options?.navigationPolicy);
  void loadHubWindowUrl(win, url, { skipBootstrapMint });
  return win;
}\n` : 'function differentNewHost() {}');
  await builtinAsar.createPackage(dir, archive);
}

test('unified recovery restores a newer archive once; preserves accounts and skips incompatible updates', async t => {
  const { dir, config } = await fixture(t);
  fs.mkdirSync(config.stateDir);
  const accountFile = path.join(config.stateDir, 'accounts_v1.json');
  fs.writeFileSync(accountFile, '{ "accounts": { "test": {} }, "autoSwitch": { "enabled": false } }');
  const accountHash = hash(accountFile);
  let clock = 100000;
  let hotLoads = 0;
  const manager = makeSupervisor(config, {
    now: () => clock,
    hotLoad: async () => { hotLoads++; return 'temporary'; },
  });

  await stock(dir, config.asarPath, '2.37.0');
  assert.equal((await manager.tick({ immediate: true })).phase, 'recovered');
  assert.equal((await manager.tick()).phase, 'needs_cold_start');

  await stock(dir, config.asarPath, '2.38.0');
  const newStockHash = hash(config.asarPath);
  assert.equal((await manager.tick()).version, '2.37.0', 'do not patch on first observation of replaced files');
  const recovered = await manager.tick();
  assert.equal(recovered.phase, 'recovered');
  assert.equal(recovered.version, '2.38.0');
  const patchedHash = hash(config.asarPath);
  assert.notEqual(patchedHash, newStockHash);
  const backups = path.join(config.stateDir, 'backups');
  const backup = fs.readdirSync(backups).find(file => /^app-2\.38\.0-.*-base\.asar$/.test(file));
  assert.equal(hash(path.join(backups, backup)), newStockHash);
  assert.equal((await manager.tick()).window, 'temporary');
  clock += 15000;
  await manager.tick();
  assert.equal(hash(config.asarPath), patchedHash);
  assert.equal(hotLoads, 2, 'do not inject into an unchanged generation again');

  await stock(dir, config.asarPath, '2.39.0', false);
  const unsupportedHash = hash(config.asarPath);
  await manager.tick();
  const unsupported = await manager.tick();
  assert.equal(unsupported.phase, 'incompatible');
  assert.equal(hash(config.asarPath), unsupportedHash);
  assert.equal(hash(accountFile), accountHash);
});

test('installer leaves an update that arrives during packing untouched', async t => {
  const { dir, config } = await fixture(t);
  await stock(dir, config.asarPath, '2.38.0');
  const incoming = path.join(dir, 'incoming.asar');
  await stock(dir, incoming, '2.39.0');
  const incomingHash = hash(incoming);
  const { recoverHostInstallation } = require('./host-recovery');
  const result = await recoverHostInstallation({
    ...config,
    forceInstall: true, noHotInject: true, recoverEnhance: false,
    expectedSourceSha256: hash(config.asarPath),
    sourceStillCurrent: () => {
      fs.renameSync(incoming, config.asarPath);
      return false;
    },
  });
  assert.equal(result.action, 'retry');
  assert.equal(hash(config.asarPath), incomingHash);
  assert.equal(fs.readdirSync(dir).some(file => file.includes('.tmp_')), false);
});
