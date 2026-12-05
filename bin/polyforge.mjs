#!/usr/bin/env node
import { main } from '../install/installer.mjs';
try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`PolyForge: ${error.message}`);
  process.exitCode = 1;
}
