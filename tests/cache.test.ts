import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCacheKey, getInstallDir, isToolchainInstalled } from '../src/cache.js';

describe('cache key and install directory layout', () => {
  it('builds distinct cache keys by repo, target, method, and id', () => {
    const k1 = buildCacheKey({
      repository: 'lyren-lang/lyren',
      target: 'linux-x86_64',
      installMethod: 'release',
      identifier: 'nightly-2026-12-31.99',
    });
    const k2 = buildCacheKey({
      repository: 'lyren-lang/lyren',
      target: 'darwin-arm64',
      installMethod: 'source',
      identifier: 'nightly-2026-12-31.99',
    });
    expect(k1).toBe(
      'setup-lyren-v1-lyren-lang_lyren-linux-x86_64-release-nightly-2026-12-31.99',
    );
    expect(k1).not.toBe(k2);
  });

  it('produces isolated install directories for side-by-side versions', () => {
    const d1 = getInstallDir({
      repository: 'lyren-lang/lyren',
      target: 'linux-x86_64',
      installMethod: 'release',
      identifier: 'a'.repeat(64),
      toolCacheRoot: '/tmp/tc',
    });
    const d2 = getInstallDir({
      repository: 'lyren-lang/lyren',
      target: 'linux-x86_64',
      installMethod: 'source',
      identifier: 'b'.repeat(64),
      toolCacheRoot: '/tmp/tc',
    });
    expect(d1).not.toBe(d2);
    expect(d1).toContain('/tmp/tc/lyren/lyren-lang_lyren/linux-x86_64/');
  });

  it('detects installed toolchain only when executable lyr and workspace-tools exist', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-lyren-inst-'));
    try {
      expect(isToolchainInstalled(tmpDir)).toBe(false);
      fs.mkdirSync(path.join(tmpDir, 'workspace-tools'));
      const lyrPath = path.join(tmpDir, 'lyr');
      fs.writeFileSync(lyrPath, '#!/bin/sh\n');
      fs.chmodSync(lyrPath, 0o644);
      expect(isToolchainInstalled(tmpDir)).toBe(false);
      fs.chmodSync(lyrPath, 0o755);
      expect(isToolchainInstalled(tmpDir)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
