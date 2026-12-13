// LookDev AOV debug mode & URL flag parser (?aov=<channel>&lookdev=1).
// Inert in normal gameplay ('beauty'); used by PostEffects, FtdStandardNodeMaterial,
// and LookDevCalibrationRig for isolated channel inspection and calibration shots.

export type AovMode =
  'beauty' | 'albedo' | 'normal' | 'roughness' | 'ao' | 'indirect' | 'direct' | 'shadow';

const AOV_MODES: readonly AovMode[] = [
  'beauty',
  'albedo',
  'normal',
  'roughness',
  'ao',
  'indirect',
  'direct',
  'shadow',
];

export function parseAovMode(search: string): AovMode {
  const raw = new URLSearchParams(search).get('aov');
  if (raw === null) {
    return 'beauty';
  }
  const normalized = raw.trim().toLowerCase() as AovMode;
  return AOV_MODES.includes(normalized) ? normalized : 'beauty';
}

export function parseLookDevFlag(search: string): boolean {
  const params = new URLSearchParams(search);
  const capture = params.get('capture');
  if (capture === 'lookdev' || capture === 'lookdev_close') {
    return true;
  }
  const flag = params.get('lookdev');
  return flag === '1' || flag === 'true';
}

// Also imported by the Node capture CLI, where there is no browser location.
const search = (globalThis as { location?: { search: string } }).location?.search ?? '';
const activeAov = parseAovMode(search);
const activeLookDev = parseLookDevFlag(search);

export function getAovMode(): AovMode {
  return activeAov;
}

export function isLookDevMode(): boolean {
  return activeLookDev;
}
