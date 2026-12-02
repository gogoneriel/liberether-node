#!/usr/bin/env node
/**
 * One-shot machine measurement, used by the installer to show the operator
 * what this machine can run before the node starts. In local mode only:
 * the agent runs the same measurement by itself when no report exists.
 */

import { parseConfig } from './config.mjs';
import { enginesFromConfig, formatReport, measureMachine, readMachine, saveReport } from './machine.mjs';

const config = parseConfig();

if (config.aiMode !== 'local') {
  console.log('NODE_AI_MODE is not local: nothing to measure on this machine.');
  process.exit(0);
}
if (config.problems.length > 0) {
  console.error('[measure] invalid configuration:\n  - ' + config.problems.join('\n  - '));
  process.exit(1);
}

const machine = await readMachine();
console.log(
  `measuring this machine (${machine.cores} cores, ${machine.ramGB} GB RAM` +
    (machine.gpu ? `, GPU ${machine.gpu.name} ${machine.gpu.vramGB} GB` : ', CPU only') +
    ')...'
);
console.log('the first run also downloads the code model — this can take a while');

const report = await measureMachine({ machine, engines: enginesFromConfig(config) });
saveReport(report);
console.log('\n' + formatReport(report));
