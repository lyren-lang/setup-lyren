import * as core from '@actions/core';
import * as exec from '@actions/exec';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCacheKey,
  getInstallDir,
  isToolchainInstalled,
  restoreToolchainCache,
  saveToolchainCache,
} from './cache.js';
import { verifyFileSha256 } from './checksum.js';
import type { GitHubApi } from './github.js';
import type { PlatformInfo } from './platform.js';
import type { ResolvedLyrenSpec } from './resolve.js';

export interface InstallOptions {
  spec: ResolvedLyrenSpec;
  platform: PlatformInfo;
  api: GitHubApi;
  useCache: boolean;
  verifyChecksum: boolean;
}

export interface InstallResult {
  version: string;
  commit: string;
  installDir: string;
  lyrPath: string;
  installMethod: 'release' | 'source';
  cacheHit: boolean;
}

function createTempDir(prefix: string): string {
  const base = process.env.RUNNER_TEMP || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

async function copyTreePreservingAttributes(src: string, dest: string): Promise<void> {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await exec.exec('cp', ['-pPR', src, dest], { silent: true });
}

export function readCommitFromVersionFile(installDir: string): string | undefined {
  const versionFile = path.join(installDir, 'VERSION');
  if (!fs.existsSync(versionFile)) {
    return undefined;
  }
  const lines = fs
    .readFileSync(versionFile, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines.slice(1)) {
    if (/^[0-9a-fA-F]{40,64}$/.test(line)) {
      return line.toLowerCase();
    }
  }
  return undefined;
}

async function verifyLyrExecutable(installDir: string): Promise<void> {
  const lyrPath = path.join(installDir, 'lyr');
  const exitCode = await exec.exec(lyrPath, ['--help'], {
    silent: true,
    ignoreReturnCode: true,
  });
  if (exitCode !== 0) {
    throw new Error(
      `Installed Lyren driver at ${lyrPath} failed verification ('lyr --help' exited with ${exitCode}).`,
    );
  }
}

function findExtractedRoot(extractDir: string, markerFile: string): string {
  if (fs.existsSync(path.join(extractDir, markerFile))) {
    return extractDir;
  }
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const candidate = path.join(extractDir, entry.name);
      if (fs.existsSync(path.join(candidate, markerFile))) {
        return candidate;
      }
    }
  }
  throw new Error(
    `Extracted archive in ${extractDir} does not contain expected '${markerFile}'.`,
  );
}

async function probeBashMajorVersion(bashPath: string): Promise<number | undefined> {
  let stdout = '';
  try {
    const code = await exec.exec(bashPath, ['-c', 'printf "%s" "${BASH_VERSINFO[0]}"'], {
      silent: true,
      ignoreReturnCode: true,
      listeners: {
        stdout: (data) => {
          stdout += data.toString('utf8');
        },
      },
    });
    if (code !== 0) {
      return undefined;
    }
    const major = Number(stdout.trim());
    return Number.isFinite(major) ? major : undefined;
  } catch {
    return undefined;
  }
}

async function ensureModernBash(): Promise<string> {
  const candidates = [
    '/opt/homebrew/bin/bash',
    '/usr/local/bin/bash',
    '/run/current-system/sw/bin/bash',
    'bash',
  ];

  for (const candidate of candidates) {
    if (candidate.startsWith('/') && !fs.existsSync(candidate)) {
      continue;
    }
    const major = await probeBashMajorVersion(candidate);
    if (major !== undefined && major >= 4) {
      core.info(`Using Bash ${major} at ${candidate}`);
      return candidate;
    }
  }

  if (process.platform === 'darwin') {
    core.info('Bash 4+ is required for .x/boot.sh on macOS; installing via Homebrew...');
    await exec.exec('brew', ['install', 'bash']);

    let prefix = '';
    await exec.exec('brew', ['--prefix', 'bash'], {
      silent: true,
      listeners: {
        stdout: (data) => {
          prefix += data.toString('utf8');
        },
      },
    });
    const brewBash = path.join(prefix.trim(), 'bin', 'bash');
    const major = await probeBashMajorVersion(brewBash);
    if (major !== undefined && major >= 4) {
      core.info(`Installed Bash ${major} at ${brewBash}`);
      return brewBash;
    }
  }

  throw new Error(
    'Bash 4 or newer is required to bootstrap Lyren from source, but none was found.',
  );
}

async function installFromRelease(
  options: InstallOptions,
  installDir: string,
): Promise<void> {
  const { spec, api, verifyChecksum } = options;
  if (!spec.asset) {
    throw new Error(`Internal error: missing release asset for ${spec.version}.`);
  }

  const tempDir = createTempDir('setup-lyren-rel-');
  try {
    const archivePath = path.join(tempDir, spec.asset.archive.name);
    core.info(
      `Downloading ${spec.asset.archive.name} (${spec.version}) from ${api.repository}...`,
    );
    await api.downloadReleaseAsset(spec.asset.archive, archivePath);

    if (verifyChecksum) {
      if (!spec.asset.checksum) {
        throw new Error(
          `Release '${spec.version}' does not include a .sha256 checksum asset for ` +
            `${spec.asset.archive.name}. Set verify-checksum: false to bypass verification.`,
        );
      }
      core.info(`Verifying SHA-256 checksum against ${spec.asset.checksum.name}...`);
      const checksumText = await api.fetchReleaseAssetText(spec.asset.checksum);
      const digest = await verifyFileSha256(
        archivePath,
        checksumText,
        spec.asset.archive.name,
      );
      core.info(`Verified SHA-256: ${digest}`);
    }

    const extractDir = path.join(tempDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    await exec.exec('tar', ['-xzf', archivePath, '-C', extractDir], { silent: true });

    const extractedRoot = findExtractedRoot(extractDir, 'lyr');
    await copyTreePreservingAttributes(extractedRoot, installDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function installFromSource(
  options: InstallOptions,
  installDir: string,
): Promise<void> {
  const { spec, platform, api } = options;
  if (!platform.supportsSourceBoot) {
    throw new Error(
      `Bootstrapping Lyren from source (.x/boot.sh) is not supported on ${platform.target}. ` +
        `Use a release that publishes ${platform.assetCandidates[0]}.`,
    );
  }
  if (!spec.commit) {
    throw new Error(
      `Cannot build Lyren '${spec.version}' from source without a resolved commit SHA.`,
    );
  }

  const tempDir = createTempDir('setup-lyren-src-');
  try {
    const tarballPath = path.join(tempDir, 'source.tar.gz');
    core.info(`Downloading Lyren source archive at ${spec.commit} from ${api.repository}...`);
    await api.downloadSourceTarball(spec.commit, tarballPath);

    const extractDir = path.join(tempDir, 'src');
    fs.mkdirSync(extractDir, { recursive: true });
    await exec.exec('tar', ['-xzf', tarballPath, '-C', extractDir], { silent: true });

    const sourceRoot = findExtractedRoot(extractDir, '.x/boot.sh');
    const bashPath = await ensureModernBash();
    const jobs = Math.min(Math.max(os.cpus().length || 1, 1), 64);

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) {
        env[k] = v;
      }
    }
    env.CI = '1';
    env.LYREN_MOTION = 'reduced';
    if (bashPath.startsWith('/')) {
      const bashDir = path.dirname(bashPath);
      env.PATH = env.PATH ? `${bashDir}${path.delimiter}${env.PATH}` : bashDir;
    }

    core.info(`Bootstrapping Lyren from source with ${jobs} parallel job(s)...`);
    await exec.exec(bashPath, ['.x/boot.sh', '--jobs', String(jobs)], {
      cwd: sourceRoot,
      env,
    });

    const bootPathFile = path.join(sourceRoot, '.work', 'boot-path');
    if (!fs.existsSync(bootPathFile)) {
      throw new Error(`Bootstrap completed without creating ${bootPathFile}.`);
    }
    const bootDriverPath = fs.readFileSync(bootPathFile, 'utf8').trim();
    const bootDir = path.dirname(bootDriverPath);
    const toolsSrc = path.join(bootDir, 'workspace-tools');
    if (!fs.existsSync(toolsSrc)) {
      throw new Error(`Expected workspace-tools directory at ${toolsSrc}.`);
    }

    const stagedDir = path.join(tempDir, 'staged');
    fs.mkdirSync(stagedDir, { recursive: true });
    await copyTreePreservingAttributes(toolsSrc, path.join(stagedDir, 'workspace-tools'));
    fs.symlinkSync('workspace-tools/lyr', path.join(stagedDir, 'lyr'));
    fs.writeFileSync(
      path.join(stagedDir, 'VERSION'),
      `${spec.version}\n${spec.commit}\n`,
      'utf8',
    );
    const licenseSrc = path.join(sourceRoot, 'LICENSE');
    if (fs.existsSync(licenseSrc)) {
      fs.copyFileSync(licenseSrc, path.join(stagedDir, 'LICENSE'));
    }

    await copyTreePreservingAttributes(stagedDir, installDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export async function installLyren(options: InstallOptions): Promise<InstallResult> {
  const { spec, platform, api, useCache } = options;
  const identifier = spec.commit || spec.version;
  const installDir = getInstallDir({
    repository: api.repository,
    target: platform.target,
    installMethod: spec.installMethod,
    identifier,
  });
  const cacheKey = buildCacheKey({
    repository: api.repository,
    target: platform.target,
    installMethod: spec.installMethod,
    identifier,
  });

  let cacheHit = false;
  if (isToolchainInstalled(installDir)) {
    core.info(`Found existing Lyren installation at ${installDir}.`);
    cacheHit = true;
  } else if (useCache) {
    cacheHit = await restoreToolchainCache(installDir, cacheKey);
  }

  if (!cacheHit) {
    if (spec.installMethod === 'release') {
      await installFromRelease(options, installDir);
    } else {
      await installFromSource(options, installDir);
    }
    await verifyLyrExecutable(installDir);
    if (useCache) {
      await saveToolchainCache(installDir, cacheKey);
    }
  } else {
    await verifyLyrExecutable(installDir);
  }

  const commit = spec.commit || readCommitFromVersionFile(installDir) || '';
  return {
    version: spec.version,
    commit,
    installDir,
    lyrPath: path.join(installDir, 'lyr'),
    installMethod: spec.installMethod,
    cacheHit,
  };
}
