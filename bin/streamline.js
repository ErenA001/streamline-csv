#!/usr/bin/env node
import { main } from '../src/cli.js';

// First Ctrl+C: abort the pipeline cleanly (streams are destroyed, files closed).
// `once` restores the default behaviour, so a second Ctrl+C kills the process immediately.
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

process.exitCode = await main(process.argv.slice(2), { signal: controller.signal });
