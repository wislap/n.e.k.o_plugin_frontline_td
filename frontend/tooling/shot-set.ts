import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export interface RendererProvenance {
  readonly webgpu: string;
  readonly webgl2: string;
}

export function digest(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function listShots(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.png'))
    .sort();
}

// Older labels have no hashes. Decode those PNGs before trusting equality.
export function readShotSet(dir: string) {
  const files = listShots(dir);
  if (!files.length) throw new Error(`No PNGs in ${dir}`);
  const metaPath = path.join(dir, 'meta.json');
  type ShotMetadata = {
    incomplete?: boolean;
    renderer?: RendererProvenance;
    hashes?: Record<string, string>;
  };
  const meta = existsSync(metaPath)
    ? (JSON.parse(readFileSync(metaPath, 'utf8')) as ShotMetadata)
    : {};
  if (meta.incomplete) throw new Error(`Incomplete capture in ${dir}`);
  const hashes = meta.hashes;
  if (
    hashes &&
    (Object.keys(hashes).length !== files.length ||
      files.some((file) => hashes[file] !== digest(path.join(dir, file))))
  ) {
    throw new Error(`Capture files do not match meta.json in ${dir}`);
  }
  return { files, hashes, renderer: meta.renderer ?? null };
}
