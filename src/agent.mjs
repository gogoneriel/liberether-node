import { CLAIM_BUSY_WINDOW_MS, claimWaitSec, parseConfig } from './config.mjs';
import { createWalletApi } from './walletApi.mjs';
import { providerFor } from './providers.mjs';
import {
  enginesFromConfig,
  formatReport,
  loadReport,
  measureMachine,
  readMachine,
  saveReport,
} from './machine.mjs';


/**
 * LiberEther node agent (V1).
 *
 * Two loops:
 *  - heartbeat every HEARTBEAT_INTERVAL_SEC: machine metrics.
 *  - claim poll: every POLL_INTERVAL_SEC for 2 minutes after a job, otherwise
 *    every IDLE_POLL_INTERVAL_SEC (or the pollAfterSec the wallet sends).
 *    Runs the job and posts the result.
 *
 * The wallet grants task points when the result is accepted, so this process
 * never touches money.
 */

const startedAt = Date.now();

function log(...args) {
  console.log(`[libernode ${new Date().toISOString()}]`, ...args);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function processMetrics() {
  const mem = process.memoryUsage();
  return {
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    rssMB: Math.round(mem.rss / 1024 / 1024),
    node: process.version,
  };
}

async function main() {
  const config = parseConfig();
  if (config.problems.length > 0) {
    console.error(
      '[libernode] invalid configuration:\n  - ' + config.problems.join('\n  - ')
    );
    process.exit(1);
  }

  // Machine facts travel with every heartbeat; the wallet shows what this
  // node runs on the operator dashboard.
  let machine = loadReport()?.machine ?? null;
  let capabilities = config.capabilities;

  // Local mode: measure this machine once (the installer may already have),
  // then announce exactly what passed. Heartbeats start immediately either way.
  if (config.aiMode === 'local') {
    if (!machine) machine = await readMachine();
    void (async () => {
      try {
        const report = await measureMachine({ machine, engines: enginesFromConfig(config) });
        saveReport(report);
        log(`machine measured:\n${formatReport(report)}`);
        const fresh = parseConfig();
        capabilities = fresh.capabilities;
        log(`capabilities: [${capabilities.join(', ')}]`);
      } catch (error) {
        log(`machine measurement failed: ${error.message}`);
      }
    })();
  }

  const api = createWalletApi(config);
  let inFlight = 0;
  let paused = false;
  let pauseReason = null;

  function setPaused(reason) {
    const next = reason || null;
    if (next !== pauseReason) {
      pauseReason = next;
      if (next) log(`paused: ${next}`);
      else log('resumed');
    }
    paused = Boolean(next);
  }

  log(
    `starting: wallet=${config.walletApiUrl} mode=${config.aiMode} capabilities=[${config.capabilities.join(', ')}] ` +
      `concurrency=${config.maxConcurrentJobs}`
  );

  async function executeJob(job) {
    try {
      const provider = providerFor(job.kind);
      if (!provider) {
        throw new Error(`no_provider_${job.kind}`);
      }
      log(`job ${job.id} kind=${job.kind}: running`);
      const result = await provider(job, config);
      await api.submitResult(job.id, { success: true, result });
      log(`job ${job.id}: done`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`job ${job.id}: FAILED (${message})`);
      try {
        await api.submitResult(job.id, { success: false, error: message.slice(0, 500) });
      } catch (submitError) {
        log(`job ${job.id}: failed to submit result (${submitError.message})`);
      }
    } finally {
      inFlight -= 1;
    }
  }

  // Heartbeat loop.
  async function heartbeatLoop() {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        const res = await api.heartbeat({
          metrics: processMetrics(),
          capabilities,
          machine,
        });
        if (res.status !== 'active') {
          setPaused(`node_status_${res.status}`);
        } else {
          setPaused(res.pausedReason ?? null);
        }
      } catch (error) {
        log(`heartbeat failed: ${error.message}`);
      }
      await sleep(config.heartbeatIntervalSec * 1000);
    }
  }

  // Claim poll loop.
  let busyUntil = 0;
  async function claimLoop() {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      let waitSec = claimWaitSec({
        pollIntervalSec: config.pollIntervalSec,
        idlePollIntervalSec: config.idlePollIntervalSec,
        busyUntil,
        now: Date.now(),
      });
      if (!paused && inFlight < config.maxConcurrentJobs) {
        try {
          const { job, pausedReason, pollAfterSec } = await api.claimJob();
          if (job) {
            busyUntil = Date.now() + CLAIM_BUSY_WINDOW_MS;
            inFlight += 1;
            void executeJob(job);
            continue; // immediately try to fill remaining slots
          }
          if (pausedReason) setPaused(pausedReason);
          waitSec = claimWaitSec({
            pollIntervalSec: config.pollIntervalSec,
            idlePollIntervalSec: config.idlePollIntervalSec,
            busyUntil,
            now: Date.now(),
            pollAfterSec,
          });
        } catch (error) {
          if (error.status !== 401) {
            log(`claim failed: ${error.message}`);
          } else {
            log('claim unauthorized: check NODE_API_KEY');
          }
        }
      }
      await sleep(waitSec * 1000);
    }
  }

  await Promise.all([heartbeatLoop(), claimLoop()]);
}

main().catch((error) => {
  console.error('[libernode] fatal:', error);
  process.exit(1);
});
