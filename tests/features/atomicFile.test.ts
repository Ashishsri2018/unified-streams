import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileAtomicSync } from '../../src/core/atomicFile.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-file-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('writeFileAtomicSync', () => {
  it('creates parent directories and writes the requested content', () => {
    const dir = tempDir();
    const file = path.join(dir, 'nested', 'config.json');

    writeFileAtomicSync(file, '{"ok":true}');

    expect(fs.readFileSync(file, 'utf8')).toBe('{"ok":true}');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['config.json']);
  });

  it('uses 0600 by default and replaces existing content', () => {
    const dir = tempDir();
    const file = path.join(dir, 'secret.json');

    writeFileAtomicSync(file, 'first');
    writeFileAtomicSync(file, 'second');

    expect(fs.readFileSync(file, 'utf8')).toBe('second');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('honours an explicit mode', () => {
    const dir = tempDir();
    const file = path.join(dir, 'public.json');

    writeFileAtomicSync(file, 'public', { mode: 0o644 });

    expect(fs.statSync(file).mode & 0o777).toBe(0o644);
  });
});
