import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import zhCN from './locales/zh-CN.json';

function leafEntries(value: unknown, prefix: string[] = []): Array<[string, string]> {
  if (typeof value === 'string') {
    return [[prefix.join('.'), value]];
  }
  if (typeof value !== 'object' || value === null) {
    throw new Error(`locale value at ${prefix.join('.')} is not a string or object`);
  }
  return Object.entries(value).flatMap(([key, child]) => leafEntries(child, [...prefix, key]));
}

function leafPaths(value: unknown, prefix: string[] = []): string[] {
  return leafEntries(value, prefix).map(([key]) => key);
}

function leafValues(value: unknown): string[] {
  return leafEntries(value).map(([, text]) => text);
}

function extractPlaceholders(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
    const name = match[1];
    if (name !== undefined) {
      names.add(name);
    }
  }
  return [...names].sort();
}

describe('locale key parity', () => {
  it('zh-CN and en have identical key sets', () => {
    expect(leafPaths(en).sort()).toEqual(leafPaths(zhCN).sort());
  });

  it('zh-CN and en have identical {{var}} interpolation placeholders for every key', () => {
    const enMap = new Map(leafEntries(en));
    const zhMap = new Map(leafEntries(zhCN));
    for (const [key, enText] of enMap) {
      const zhText = zhMap.get(key) ?? '';
      expect(extractPlaceholders(zhText), `placeholder mismatch at '${key}'`).toEqual(
        extractPlaceholders(enText),
      );
    }
  });

  it('no empty strings in zh-CN', () => {
    expect(leafValues(zhCN).every((v) => v.trim().length > 0)).toBe(true);
  });

  it('no empty strings in en', () => {
    expect(leafValues(en).every((v) => v.trim().length > 0)).toBe(true);
  });
});
