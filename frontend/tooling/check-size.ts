// Bundle-size guard for the static output (tooling/check-size.ts):
// - hard fail over 32 MiB total,
// - warning over 16 MiB.
//
// Why Not fail below 32 MiB or move into ratchet.ts:
// - FAIL_BYTES = 32 MiB mirrors the N.E.K.O Plugin Market archive hard limit
//   (ADR 0023); WARN_BYTES = 16 MiB accounts for the bundled self-contained
//   `sensei.vrm` (~8.08 MiB) plus WebGPU/TSL + GLB assets (~12.8 MiB total,
//   well below FAIL_BYTES = 32 MiB) while still warning early on unintended bloat.
// - ratchet.ts tracks discrete source anti-pattern counts ratcheting monotonically
//   down to 0; bundle byte size grows legitimately with features and locales.
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MIB = 1024 * 1024;
export const WARN_BYTES = 16 * MIB;
export const FAIL_BYTES = 32 * MIB;

function totalBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += totalBytes(full);
    } else if (entry.isFile()) {
      total += statSync(full).size;
    }
  }
  return total;
}

function format(bytes: number): string {
  return `${(bytes / MIB).toFixed(2)} MiB`;
}

export function main(staticDir: string): number {
  const total = totalBytes(staticDir);
  if (total > FAIL_BYTES) {
    console.error(`check-size: ${staticDir} is ${format(total)}; limit is ${format(FAIL_BYTES)}`);
    return 1;
  }
  if (total > WARN_BYTES) {
    console.warn(`check-size: ${staticDir} is ${format(total)}; warning at ${format(WARN_BYTES)}`);
    return 0;
  }
  console.log(`check-size: ${staticDir} is ${format(total)}`);
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = process.env['FTD_OUT_DIR']?.trim();
  process.exitCode = main(
    outDir ? resolve(outDir) : fileURLToPath(new URL('../../static', import.meta.url)),
  );
}
