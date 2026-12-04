'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const { inspectHostRecoveryState, recoverHostInstallation } = require('./host-recovery');
const { safeWriteJsonSync } = require('./meter-storage');

const run = promisify(execFile);
const interval = 5000;
const retryAfter = 60000;
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function stamp(file) {
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('Expected a regular host file');
  return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function hostGeneration(config) {
  try {
    return [stamp(config.exe), stamp(config.asarPath)].join('/');
  } catch {
    return null;
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

function makeSupervisor(config, dependencies = {}) {
  const generation = dependencies.generation || (() => hostGeneration(config));
  const now = dependencies.now || Date.now;
  const inspect = dependencies.inspect || inspectHostRecoveryState;
  const recover = dependencies.recover || recoverHostInstallation;
  const hash = dependencies.hash || (() => sha256(config.asarPath));
  const hotLoad = dependencies.hotLoad || (() => loadCurrentWindow(config));
  const persist = dependencies.persist || (state => {
    const written = safeWriteJsonSync(config.statusPath, state);
    if (!written.ok) throw Object.assign(new Error(`Could not write recovery status: ${written.error || written.phase}`), { code: written.code });
  });
  const previous = dependencies.previous ?? readJson(config.statusPath);
  const options = { asarPath: config.asarPath, stateDir: config.stateDir };
  let state = previous;
  let candidate;
  let lastHotTry = -Infinity;

  function publish(phase, fields = {}) {
    const next = { phase, generation: candidate, ...fields };
    const { at: _at, ...old } = state || {};
    if (JSON.stringify(old) !== JSON.stringify(next)) {
      state = { ...next, at: new Date(now()).toISOString() };
      persist(state);
    }
    return state;
  }

  async function tick({ immediate = false, retry = false } = {}) {
    const observed = generation();
    const stable = candidate === observed;
    candidate = observed;
    if (!observed) return publish('waiting_for_host_files');
    if (!immediate && !stable) return state;
    if (!retry && state?.generation === observed) {
      if (['ready', 'incompatible', 'disabled', 'needs_review'].includes(state.phase)) return state;
      if (['recovered', 'needs_cold_start'].includes(state.phase)) {
        if (now() - lastHotTry < (state.phase === 'needs_cold_start' ? retryAfter : interval * 3)) return state;
        lastHotTry = now();
        const result = await hotLoad().catch(() => null);
        if (generation() !== observed) return publish('waiting_for_stable_host');
        if (!result) return state;
        return publish(result === 'native' ? 'ready' : 'needs_cold_start', { version: state.version, window: result });
      }
      if (['waiting_for_unlock', 'recovery_failed'].includes(state.phase)
        && now() - Date.parse(state.at) < retryAfter) return state;
    }

    let before;
    try {
      before = inspect(options);
      if (generation() !== observed) return publish('waiting_for_stable_host');
      const version = before.hostVersion;
      if (before.preflight?.blocked) return publish('incompatible', { version, reason: before.preflight.reason });
      if (before.savedModules?.meter === false) return publish('disabled', { version });
      if (before.state === 'healthy') return publish('ready', { version });
      // Unexplained partial patches are left for inspection instead of changing them in the background.
      if (!['overwritten_by_host_update', 'not_installed', 'stale_host_version'].includes(before.state)) {
        return publish('needs_review', { version, reason: before.reason });
      }

      const expectedSourceSha256 = hash();
      if (generation() !== observed) return publish('waiting_for_stable_host');
      publish('recovering', { version });
      const result = await recover({
        ...options,
        forceInstall: true,
        recoverEnhance: false,
        noHotInject: true,
        expectedSourceSha256,
        sourceStillCurrent: () => generation() === observed,
      });
      if (result.action === 'locked') return publish('waiting_for_unlock', { version, reason: result.reason });
      if (result.action === 'retry') return publish('waiting_for_stable_host', { version });
      if (result.action === 'blocked') return publish('incompatible', { version, reason: result.reason });
      if (!result.ok) return publish('recovery_failed', { version, reason: result.reason || result.action });
      candidate = generation();
      const after = inspect(options);
      if (after.state !== 'healthy' || after.hostVersion !== version || generation() !== candidate) {
        // Don't mark a different generation as handled if the official updater just replaced it.
        candidate = null;
        return publish('waiting_for_stable_host');
      }
      lastHotTry = -Infinity;
      return publish(result.changed ? 'recovered' : 'ready', { version });
    } catch (error) {
      if (generation() !== observed) {
        candidate = null;
        return publish('waiting_for_stable_host');
      }
      return publish('recovery_failed', { version: before?.hostVersion, reason: error.code || 'installer_failed' });
    }
  }

  return { tick };
}

async function runCli(args) {
  const { stdout } = await run(process.execPath, [path.join(__dirname, 'cli.js'), ...args], {
    cwd: __dirname, windowsHide: true, timeout: 40000, maxBuffer: 1024 * 1024
  });
  return stdout;
}

async function loadCurrentWindow(config) {
  const activePort = path.join(config.profile, 'DevToolsActivePort');
  const port = Number(fs.readFileSync(activePort, 'utf8').split(/\r?\n/, 1)[0]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const status = async () => JSON.parse(await runCli(['status', '--path', config.asarPath, '--port', String(port)]));
  let report = await status();
  if (report.liveWindow?.cdpPort !== port || !report.liveWindow?.pageFound) return null;
  if (report.liveWindow.hasAccountsIpcBridge) return 'native';
  if (!(report.liveWindow.active && report.liveSession?.pid)) {
    try { await runCli(['live', '--no-launch', '--path', config.asarPath, '--port', String(port)]); } catch {}
    report = await status();
  }
  return report.liveWindow?.cdpPort === port && report.liveWindow?.active && report.liveSession?.pid
    ? 'temporary' : null;
}

function readConfig(file) {
  const c = readJson(file);
  if (!c || !['exe', 'asarPath', 'stateDir', 'profile', 'statusPath'].every(k => typeof c[k] === 'string' && path.isAbsolute(c[k]))) {
    throw new Error('Invalid unified Prism configuration');
  }
  return c;
}

async function launch(config) {
  const asar = () => hostGeneration(config);
  // Give the background task time to prepare a newly replaced archive before a cold start.
  // If the task is stopped, an incompatible or unpatched host still opens normally.
  const end = Date.now() + 120000;
  const firstRun = Date.now() + 12000;
  while (Date.now() < end) {
    const status = readJson(config.statusPath);
    const current = asar();
    if ((!status && Date.now() > firstRun)
      || (status?.generation === current && !['recovering', 'waiting_for_stable_host'].includes(status.phase))) break;
    if (status && Date.now() - Date.parse(status.at) > 180000 && status.generation !== current) break;
    await sleep(1000);
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(config.exe, ['--remote-debugging-port=0'], {
    cwd: path.dirname(config.exe), env, detached: true, stdio: 'ignore',
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

async function main() {
  if (process.platform !== 'win32') throw new Error('The unified Prism launcher is for Windows');
  const [command, configFile] = process.argv.slice(2);
  const config = readConfig(configFile);
  if (command === 'launch') return launch(config);
  if (command === 'status') {
    console.log(JSON.stringify(readJson(config.statusPath), null, 2));
    return;
  }
  if (command === 'once') {
    console.log(JSON.stringify(await makeSupervisor(config).tick({ immediate: true, retry: true }), null, 2));
    return;
  }
  if (command !== 'watch') throw new Error('Expected watch, launch, status or once');
  const supervisor = makeSupervisor(config);
  const stopRequest = path.join(path.dirname(config.statusPath), 'stop-requested');
  while (!fs.existsSync(stopRequest)) {
    await supervisor.tick();
    await sleep(interval);
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { makeSupervisor, hostGeneration };
