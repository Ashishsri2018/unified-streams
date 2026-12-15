#!/usr/bin/env node
// Platform capability probe: what does the host/container actually allow?
// Standalone (Node built-ins only, no addon imports). Measures CPU quota and
// effective cores, thread/process spawn, event-loop lag under load, memory
// limits, disk and network basics. Deliberately gentle for prod hosts:
// short CPU spins, no allocate-until-OOM (soft alloc is opt-in).
//
// Run locally:          node scripts/platform-probe.mjs
// Run on Railway:       railway ssh --service unified-streams --environment production \
//                         "echo <base64> | base64 -d > /tmp/platform-probe.mjs && node /tmp/platform-probe.mjs"
// Run on Beamup Dokku:  ssh dokku@<host> "run <app> bash -c \
//                         'echo <base64> | base64 -d > /tmp/platform-probe.mjs && node /tmp/platform-probe.mjs'"
// Options: --seconds <n> spin duration per phase (default 3)
//          --threads <n> worker count for scaling test (default min(8, cpus))
//          --alloc-mb <n> retain this much ArrayBuffer memory (default 0 = off)
//          --skip-net     skip DNS/HTTPS checks
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

function spin(ms) {
  const buf = Buffer.alloc(64 * 1024, 1);
  const deadline = Date.now() + ms;
  let ops = 0;
  for (;;) {
    crypto.createHash('sha256').update(buf).digest();
    ops += 1;
    if ((ops & 0x3ff) === 0 && Date.now() >= deadline) break;
  }
  return ops;
}

if (!isMainThread) {
  const ops = spin(workerData.ms);
  parentPort.postMessage(ops);
} else {
  main().catch((error) => {
    console.error(`probe failed: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const startedAt = Date.now();
  const summary = {};

  section('identity');
  const cpus = os.cpus();
  print(`platform=${process.platform} arch=${process.arch} node=${process.version}`);
  print(`hostname=${os.hostname()} uptimeSec=${Math.floor(os.uptime())}`);
  print(`logicalCpus=${cpus.length} model=${cpus[0]?.model?.trim() ?? '?'}`);
  print(`loadavg=${os.loadavg().map((v) => v.toFixed(2)).join(',')}`);
  summary.identity = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    logicalCpus: cpus.length,
    loadavg: os.loadavg(),
  };

  section('cgroup');
  const cgroup = readCgroupLimits();
  for (const [key, value] of Object.entries(cgroup)) print(`${key}=${value ?? '?'}`);
  summary.cgroup = cgroup;

  section('limits');
  const limits = readProcLimits();
  for (const [key, value] of Object.entries(limits)) print(`${key}=${value}`);
  print(`UV_THREADPOOL_SIZE=${process.env.UV_THREADPOOL_SIZE ?? '(default 4)'}`);
  print(`NODE_OPTIONS=${process.env.NODE_OPTIONS ?? '(unset)'}`);
  summary.limits = { ...limits, uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE ?? null };

  section(`cpu spin (${args.seconds}s)`);
  const singleOps = spin(args.seconds * 1000);
  print(`singleThreadOps=${singleOps}`);
  const threads = Math.max(1, Math.min(args.threads, Math.max(1, cpus.length)));
  const throttledBefore = cgroup.cpuThrottledMicroseconds ?? null;
  const lag = measureEventLoopLagWhileRunning(workersSpin(threads, args.seconds * 1000));
  const multiOps = await lag.ops;
  const throttledAfter = readCgroupLimits().cpuThrottledMicroseconds ?? null;
  const effectiveCores = singleOps > 0 ? multiOps / singleOps : null;
  print(`multiThreadOps=${multiOps} threads=${threads}`);
  print(`effectiveCores=${effectiveCores === null ? '?' : effectiveCores.toFixed(2)}`);
  print(`eventLoopMaxLagMs=${lag.maxLagMs}`);
  if (throttledBefore !== null && throttledAfter !== null) {
    print(`cpuThrottledSecondsDelta=${((throttledAfter - throttledBefore) / 1e6).toFixed(3)}`);
  }
  summary.cpu = {
    seconds: args.seconds,
    singleThreadOps: singleOps,
    threads,
    multiThreadOps: multiOps,
    effectiveCores: effectiveCores === null ? null : Number(effectiveCores.toFixed(2)),
    eventLoopMaxLagMs: lag.maxLagMs,
  };

  section('spawn');
  const spawnStart = Date.now();
  try {
    const out = execFileSync(process.execPath, ['-e', 'console.log(1+1)'], { timeout: 10000 })
      .toString()
      .trim();
    print(`childProcess=${out} in ${Date.now() - spawnStart}ms`);
    summary.spawn = { childProcessMs: Date.now() - spawnStart };
  } catch (error) {
    print(`childProcess=failed (${error.message})`);
    summary.spawn = { childProcessMs: null };
  }

  section('memory');
  const mem = process.memoryUsage();
  const heapLimit = Number(process.config?.variables?.v8_hardcoded_max_old_space_size ?? 0) || null;
  let heapLimitV8 = null;
  try {
    const v8 = await import('node:v8');
    heapLimitV8 = v8.getHeapStatistics().heap_size_limit;
  } catch {
    heapLimitV8 = null;
  }
  print(`rssBytes=${mem.rss} heapUsedBytes=${mem.heapUsed} externalBytes=${mem.external}`);
  print(`heapSizeLimitBytes=${heapLimitV8 ?? heapLimit ?? '?'}`);
  print(`totalMemBytes=${os.totalmem()} freeMemBytes=${os.freemem()}`);
  summary.memory = {
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapSizeLimitBytes: heapLimitV8 ?? heapLimit,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
  };
  if (args.allocMb > 0) {
    const retained = [];
    const chunk = 16 * 1024 * 1024;
    let allocated = 0;
    try {
      while (allocated < args.allocMb * 1024 * 1024) {
        const block = new Uint8Array(chunk);
        block.fill(1);
        retained.push(block);
        allocated += chunk;
      }
      print(`softAllocMb=${args.allocMb} ok rssBytes=${process.memoryUsage().rss}`);
      summary.memory.softAllocMb = args.allocMb;
    } catch (error) {
      print(`softAllocMb=${args.allocMb} failed at ${Math.floor(allocated / 1024 / 1024)}MB (${error.message})`);
      summary.memory.softAllocMb = null;
    } finally {
      retained.length = 0;
    }
  }

  section('disk');
  summary.disk = {};
  for (const dir of ['/', os.tmpdir(), '/data', process.cwd()]) {
    try {
      const stat = fs.statfsSync(dir);
      const block = Number(stat.bsize);
      const info = {
        totalBytes: Number(stat.blocks) * block,
        freeBytes: Number(stat.bavail) * block,
      };
      print(`${dir}: total=${info.totalBytes} free=${info.freeBytes}`);
      summary.disk[dir] = info;
    } catch {
      print(`${dir}: unavailable`);
    }
  }
  summary.disk.writeTest = await diskWriteTest(os.tmpdir());

  if (!args.skipNet) {
    section('network');
    summary.network = {};
    for (const host of ['github.com', 'codeberg.org']) {
      summary.network[host] = await probeHttps(host);
      const r = summary.network[host];
      print(`${host}: dnsMs=${r.dnsMs} tlsMs=${r.tlsMs} status=${r.status ?? r.error}`);
    }
  }

  print(`elapsedMs=${Date.now() - startedAt}`);
  section('summary (json)');
  console.log(JSON.stringify(summary, null, 2));
}

function parseArgs(argv) {
  const args = { seconds: 3, threads: Math.min(8, Math.max(1, os.cpus().length)), allocMb: 0, skipNet: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--seconds') args.seconds = positiveInt(argv[++i], args.seconds);
    else if (arg === '--threads') args.threads = positiveInt(argv[++i], args.threads);
    else if (arg === '--alloc-mb') args.allocMb = positiveInt(argv[++i], args.allocMb);
    else if (arg === '--skip-net') args.skipNet = true;
    else if (arg === '-h' || arg === '--help') {
      console.log('usage: platform-probe.mjs [--seconds n] [--threads n] [--alloc-mb n] [--skip-net]');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function section(name) {
  console.log(`\n== ${name} ==`);
}

function print(line) {
  console.log(line);
}

function parseCgroupMounts() {
  const mounts = { v2: null, cpu: null, memory: null };
  const text = readText('/proc/self/mountinfo');
  if (!text) return mounts;
  for (const line of text.split('\n')) {
    const separator = line.indexOf(' - ');
    if (separator === -1) continue;
    const left = line.slice(0, separator).split(/\s+/);
    const right = line.slice(separator + 3).split(/\s+/);
    if (left.length < 5 || right.length < 3) continue;
    const mount = { mountPoint: left[4], mountRoot: left[3] };
    const fstype = right[0];
    if (fstype === 'cgroup2') {
      mounts.v2 ??= mount;
      continue;
    }
    if (fstype !== 'cgroup') continue;
    const controllers = `${right[1]},${right[2]}`.split(',').map((token) => token.trim());
    if (controllers.includes('cpu') || controllers.includes('cpuacct')) mounts.cpu ??= mount;
    if (controllers.includes('memory')) mounts.memory ??= mount;
  }
  return mounts;
}

function readCgroupControllers() {
  const result = { v2: null, cpu: null, memory: null };
  const raw = readText('/proc/self/cgroup');
  if (!raw) return result;
  for (const line of raw.split('\n')) {
    const first = line.indexOf(':');
    const second = first === -1 ? -1 : line.indexOf(':', first + 1);
    if (first === -1 || second === -1) continue;
    const id = line.slice(0, first);
    const controllers = line.slice(first + 1, second).split(',').filter(Boolean);
    const cgroupPath = line.slice(second + 1) || '/';
    if (id === '0' && controllers.length === 0) {
      result.v2 ??= cgroupPath;
      continue;
    }
    if (controllers.includes('cpu') || controllers.includes('cpuacct')) result.cpu ??= cgroupPath;
    if (controllers.includes('memory')) result.memory ??= cgroupPath;
  }
  return result;
}

function resolveCgroupBase(mount, cgroupPath, fallbackMount) {
  if (cgroupPath === null) return null;
  const mountPoint = mount?.mountPoint || fallbackMount;
  const mountRoot = (mount?.mountRoot || '/').replace(/\/+$/, '');
  let relative = cgroupPath;
  if (
    mountRoot &&
    mountRoot !== '/' &&
    (relative === mountRoot || relative.startsWith(`${mountRoot}/`))
  ) {
    relative = relative.slice(mountRoot.length) || '/';
  }
  return path.join(mountPoint, relative);
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

function readFirstIn(dirs, name) {
  for (const dir of dirs) {
    if (!dir) continue;
    const text = readText(path.join(dir, name));
    if (text !== null) return text;
  }
  return null;
}

function readPairIn(dirs, firstName, secondName) {
  for (const dir of dirs) {
    if (!dir) continue;
    const first = readText(path.join(dir, firstName));
    const second = readText(path.join(dir, secondName));
    if (first !== null && second !== null) return { first, second };
  }
  return null;
}

function readCgroupLimits() {
  const mounts = parseCgroupMounts();
  const controllers = readCgroupControllers();
  const v2Base = resolveCgroupBase(mounts.v2, controllers.v2, '/sys/fs/cgroup');
  const cpuBase = resolveCgroupBase(mounts.cpu, controllers.cpu, '/sys/fs/cgroup/cpu');
  const memoryBase = resolveCgroupBase(mounts.memory, controllers.memory, '/sys/fs/cgroup/memory');
  const v2Dirs = [v2Base, '/sys/fs/cgroup'];
  const cpuDirs = [cpuBase, '/sys/fs/cgroup/cpu', '/sys/fs/cgroup/cpu,cpuacct'];
  const memoryDirs = [memoryBase, '/sys/fs/cgroup/memory'];
  const out = { base: v2Base ?? cpuBase ?? '/sys/fs/cgroup' };

  const cpuMax = readFirstIn(v2Dirs, 'cpu.max');
  if (cpuMax) {
    const [quotaRaw, periodRaw] = cpuMax.split(/\s+/);
    const period = Number(periodRaw) || 100000;
    out.cpuQuotaPeriod = cpuMax;
    out.cpuEffectiveCpus = quotaRaw === 'max' ? null : Number(quotaRaw) / period;
  } else {
    const cpuV1 = readPairIn(cpuDirs, 'cpu.cfs_quota_us', 'cpu.cfs_period_us');
    if (cpuV1) {
      out.cpuQuotaPeriod = `${cpuV1.first} ${cpuV1.second}`;
      const quota = Number(cpuV1.first);
      const period = Number(cpuV1.second);
      out.cpuEffectiveCpus = quota > 0 && period > 0 ? quota / period : null;
    }
  }

  const memMax = readFirstIn(v2Dirs, 'memory.max');
  if (memMax !== null) {
    out.memoryMaxBytes = memMax === 'max' ? null : Number(memMax);
  } else {
    const v1 = readFirstIn(memoryDirs, 'memory.limit_in_bytes');
    const value = v1 ? Number(v1) : NaN;
    out.memoryMaxBytes = Number.isFinite(value) && value < 2 ** 62 ? value : null;
  }
  const memCurrent =
    readFirstIn(v2Dirs, 'memory.current') ?? readFirstIn(memoryDirs, 'memory.usage_in_bytes');
  out.memoryCurrentBytes = memCurrent ? Number(memCurrent) : null;

  const statText = readFirstIn([...v2Dirs, ...cpuDirs], 'cpu.stat');
  out.cpuThrottledMicroseconds = null;
  if (statText) {
    const usec = statText.match(/^throttled_usec\s+(\d+)$/m);
    const nsec = statText.match(/^throttled_time\s+(\d+)$/m);
    if (usec) out.cpuThrottledMicroseconds = Number(usec[1]);
    else if (nsec) out.cpuThrottledMicroseconds = Math.round(Number(nsec[1]) / 1000);
  }
  return out;
}

function readProcLimits() {
  const out = {};
  const text = readText('/proc/self/limits');
  if (!text) return out;
  for (const line of text.split('\n')) {
    if (line.startsWith('Max open files')) out.maxOpenFiles = line.split(/\s+/)[3] ?? null;
    if (line.startsWith('Max processes')) out.maxProcesses = line.split(/\s+/)[3] ?? null;
    if (line.startsWith('Max pending')) out.maxPendingSignals = line.split(/\s+/)[3] ?? null;
  }
  return out;
}

function workersSpin(count, ms) {
  return Promise.all(
    Array.from({ length: count }, () =>
      new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { ms } });
        worker.once('message', (ops) => {
          worker.terminate().catch(() => undefined);
          resolve(ops);
        });
        worker.once('error', reject);
      }),
    ),
  ).then((all) => all.reduce((sum, n) => sum + n, 0));
}

function measureEventLoopLagWhileRunning(opsPromise) {
  const tickMs = 10;
  let maxLag = 0;
  let expected = Date.now() + tickMs;
  const timer = setInterval(() => {
    const now = Date.now();
    const lag = now - expected;
    if (lag > maxLag) maxLag = lag;
    expected = now + tickMs;
  }, tickMs);
  timer.unref?.();
  return {
    ops: opsPromise.finally(() => clearInterval(timer)),
    get maxLagMs() {
      return maxLag;
    },
  };
}

async function diskWriteTest(dir) {
  const file = path.join(dir, `.platform-probe-${process.pid}.bin`);
  const size = 4 * 1024 * 1024;
  const started = Date.now();
  let handle;
  try {
    handle = await fs.promises.open(file, 'w');
    await handle.writeFile(Buffer.alloc(size, 7));
    await handle.sync();
    const writeMs = Date.now() - started;
    const readStart = Date.now();
    const data = await fs.promises.readFile(file);
    const readMs = Date.now() - readStart;
    const result = { bytes: data.length, writeMs, readMs };
    print(`writeTest(${dir}): ${size} bytes write+fsync=${writeMs}ms read=${readMs}ms`);
    return result;
  } catch (error) {
    print(`writeTest(${dir}): failed (${error.message})`);
    return null;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.unlink(file).catch(() => undefined);
  }
}

function probeHttps(host) {
  return new Promise((resolve) => {
    const started = Date.now();
    let dnsMs = null;
    let tlsMs = null;
    const done = (result) => {
      if (dnsMs === null) dnsMs = Date.now() - started;
      resolve({ dnsMs, tlsMs: tlsMs ?? dnsMs, ...result });
    };
    const req = https.get(
      { host, port: 443, path: '/', timeout: 5000, headers: { 'user-agent': 'platform-probe' } },
      (res) => {
        res.resume();
        res.on('end', () => done({ status: res.statusCode }));
        res.on('error', () => done({ status: res.statusCode }));
      },
    );
    req.once('socket', (socket) => {
      const t0 = Date.now();
      socket.once('lookup', () => {
        dnsMs = Date.now() - t0;
      });
      socket.once('secureConnect', () => {
        tlsMs = Date.now() - started;
      });
    });
    req.once('timeout', () => {
      req.destroy();
      done({ error: 'timeout' });
    });
    req.once('error', (error) => done({ error: error.code ?? error.message }));
  });
}
