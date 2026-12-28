#!/usr/bin/env node
import { machineArgs, runMachine } from './output/machine.js';

const args = process.argv.slice(2);
if (machineArgs(args)) await runMachine(args);
else await import('./program.js');
