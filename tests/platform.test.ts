import { describe, expect, it } from 'vitest';
import { detectPlatform, findReleaseAsset, type ReleaseAsset } from '../src/platform.js';

function makeAsset(name: string): ReleaseAsset {
  return {
    id: 1,
    name,
    browser_download_url: `https://example.invalid/${name}`,
    url: `https://api.example.invalid/assets/${name}`,
    size: 1024,
  };
}

describe('detectPlatform', () => {
  it('detects linux x64', () => {
    const info = detectPlatform('linux', 'x64');
    expect(info.target).toBe('linux-x86_64');
    expect(info.supportsSourceBoot).toBe(true);
    expect(info.assetCandidates).toContain('lyren-linux-x86_64.tar.gz');
  });

  it('detects linux arm64 without source boot support', () => {
    const info = detectPlatform('linux', 'arm64');
    expect(info.target).toBe('linux-aarch64');
    expect(info.supportsSourceBoot).toBe(false);
    expect(info.assetCandidates).toContain('lyren-linux-aarch64.tar.gz');
  });

  it('detects darwin arm64 with source boot support', () => {
    const info = detectPlatform('darwin', 'arm64');
    expect(info.target).toBe('darwin-arm64');
    expect(info.supportsSourceBoot).toBe(true);
    expect(info.assetCandidates).toContain('lyren-darwin-arm64.tar.gz');
  });

  it('rejects unsupported platforms with helpful hint for Windows', () => {
    expect(() => detectPlatform('win32', 'x64')).toThrow(/WSL 2/);
    expect(() => detectPlatform('darwin', 'x64')).toThrow(/Unsupported runner platform/);
  });
});

describe('findReleaseAsset', () => {
  it('matches archive and its .sha256 sidecar', () => {
    const info = detectPlatform('linux', 'x64');
    const assets = [
      makeAsset('lyren-linux-x86_64.tar.gz'),
      makeAsset('lyren-linux-x86_64.tar.gz.sha256'),
    ];
    const matched = findReleaseAsset(assets, info);
    expect(matched?.archive.name).toBe('lyren-linux-x86_64.tar.gz');
    expect(matched?.checksum?.name).toBe('lyren-linux-x86_64.tar.gz.sha256');
  });

  it('returns undefined when no matching asset exists', () => {
    const info = detectPlatform('darwin', 'arm64');
    const assets = [makeAsset('lyren-linux-x86_64.tar.gz')];
    expect(findReleaseAsset(assets, info)).toBeUndefined();
  });
});
