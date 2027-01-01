import * as cache from '@actions/cache';
import * as core from '@actions/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TargetTriple } from './platform.js';

const CACHE_SCHEMA_VERSION = 'v1';

export function sanitizeKeySegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_');
}

export function buildCacheKey(params: {
  repository: string;
  target: TargetTriple;
  installMethod: 'release' | 'source';
  identifier: string;
}): string {
  return [
    'setup-lyren',
    CACHE_SCHEMA_VERSION,
    sanitizeKeySegment(params.repository),
    params.target,
    params.installMethod,
    sanitizeKeySegment(params.identifier),
  ].join('-');
}

export function getInstallDir(params: {
  repository: string;
  target: TargetTriple;
  installMethod: 'release' | 'source';
  identifier: string;
  toolCacheRoot?: string;
}): string {
  const root =
    params.toolCacheRoot ??
    process.env.RUNNER_TOOL_CACHE ??
    path.join(os.homedir(), '.lyren-toolchain');
  return path.join(
    root,
    'lyren',
    sanitizeKeySegment(params.repository),
    params.target,
    `${params.installMethod}-${sanitizeKeySegment(params.identifier)}`,
  );
}

export function isToolchainInstalled(installDir: string): boolean {
  const lyrPath = path.join(installDir, 'lyr');
  const toolsDir = path.join(installDir, 'workspace-tools');
  try {
    fs.accessSync(lyrPath, fs.constants.X_OK);
    return fs.statSync(toolsDir).isDirectory();
  } catch {
    return false;
  }
}

export async function restoreToolchainCache(
  installDir: string,
  cacheKey: string,
): Promise<boolean> {
  if (!cache.isFeatureAvailable()) {
    core.info('GitHub Actions cache service is not available; skipping cache restore.');
    return false;
  }
  try {
    const matchedKey = await cache.restoreCache([installDir], cacheKey);
    if (!matchedKey) {
      return false;
    }
    if (isToolchainInstalled(installDir)) {
      core.info(`Restored Lyren toolchain from cache (${matchedKey}).`);
      return true;
    }
    core.warning(
      `Cache key '${matchedKey}' restored into ${installDir}, but 'lyr' was missing or not executable; reinstalling.`,
    );
    fs.rmSync(installDir, { recursive: true, force: true });
    return false;
  } catch (err) {
    core.warning(`Failed to restore Lyren cache (${cacheKey}): ${String(err)}`);
    return false;
  }
}

export async function saveToolchainCache(
  installDir: string,
  cacheKey: string,
): Promise<void> {
  if (!cache.isFeatureAvailable()) {
    return;
  }
  try {
    await cache.saveCache([installDir], cacheKey);
    core.info(`Saved Lyren toolchain to cache (${cacheKey}).`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('Cache already exists')) {
      core.info(`Cache entry already exists for ${cacheKey}.`);
      return;
    }
    core.warning(`Failed to save Lyren cache (${cacheKey}): ${message}`);
  }
}
