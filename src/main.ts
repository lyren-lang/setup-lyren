import * as core from '@actions/core';
import { GitHubClient } from './github.js';
import { installLyren } from './install.js';
import { detectPlatform } from './platform.js';
import { type InstallMethodInput, resolveLyrenSpec } from './resolve.js';

function parseInstallMethod(raw: string): InstallMethodInput {
  const value = (raw.trim() || 'auto').toLowerCase();
  if (value === 'auto' || value === 'release' || value === 'source') {
    return value;
  }
  throw new Error(
    `Invalid install-method '${raw}'. Expected 'auto', 'release', or 'source'.`,
  );
}

export async function run(): Promise<void> {
  const version = core.getInput('version');
  const versionFile = core.getInput('version-file');
  const requireChecks = core.getInput('require-checks');
  const installMethod = parseInstallMethod(core.getInput('install-method'));
  const useCache = core.getBooleanInput('cache');
  const addToPath = core.getBooleanInput('add-to-path');
  const verifyChecksum = core.getBooleanInput('verify-checksum');
  const repository = core.getInput('repository') || 'lyren-lang/lyren';
  const token = core.getInput('token');

  const platform = detectPlatform();
  const api = new GitHubClient(repository, token);

  core.info(`Target platform: ${platform.target}`);
  const spec = await resolveLyrenSpec({
    version,
    versionFile,
    requireChecks,
    installMethod,
    platform,
    api,
    log: (msg) => core.info(msg),
  });

  core.info(
    `Resolved Lyren: version=${spec.version}, commit=${spec.commit || '(from archive)'}, method=${spec.installMethod}`,
  );

  const result = await installLyren({
    spec,
    platform,
    api,
    useCache,
    verifyChecksum,
  });

  if (addToPath) {
    core.addPath(result.installDir);
    core.info(`Added ${result.installDir} to PATH.`);
  }

  core.setOutput('version', result.version);
  core.setOutput('commit', result.commit);
  core.setOutput('lyr-path', result.lyrPath);
  core.setOutput('bin-dir', result.installDir);
  core.setOutput('install-method', result.installMethod);
  core.setOutput('cache-hit', String(result.cacheHit));

  core.info(
    `Lyren ready at ${result.lyrPath} (version=${result.version}, commit=${result.commit}, method=${result.installMethod}, cache-hit=${result.cacheHit}).`,
  );
}
