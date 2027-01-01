import fs from 'node:fs';
import type { GitHubApi, GitHubCheckRun, GitHubRelease } from './github.js';
import { findReleaseAsset, type PlatformInfo, type ReleaseAsset } from './platform.js';

export type InstallMethodInput = 'auto' | 'release' | 'source';

export interface NightlyTagParts {
  year: number;
  month: number;
  day: number;
  serial: number;
}

export interface ResolvedLyrenSpec {
  version: string;
  commit: string;
  installMethod: 'release' | 'source';
  release?: GitHubRelease;
  asset?: { archive: ReleaseAsset; checksum?: ReleaseAsset };
}

export interface ResolveOptions {
  version: string;
  versionFile: string;
  requireChecks: string;
  installMethod: InstallMethodInput;
  platform: PlatformInfo;
  api: GitHubApi;
  log?: (message: string) => void;
}

const DEFAULT_REQUIRED_CHECKS = ['check', 'bootstrap', 'native'] as const;
const NIGHTLY_TAG_RE = /^nightly-(\d{4})-(\d{2})-(\d{2})\.(\d+)$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,64}$/;
const BODY_COMMIT_RE = /\bbuilt from ([0-9a-fA-F]{40,64})\b/i;

export function parseNightlyTag(tag: string): NightlyTagParts | undefined {
  const match = NIGHTLY_TAG_RE.exec(tag.trim());
  if (!match) {
    return undefined;
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    serial: Number(match[4]),
  };
}

export function compareNightlyTags(a: string, b: string): number {
  const pa = parseNightlyTag(a);
  const pb = parseNightlyTag(b);
  if (!pa && !pb) return a.localeCompare(b);
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.year !== pb.year) return pa.year - pb.year;
  if (pa.month !== pb.month) return pa.month - pb.month;
  if (pa.day !== pb.day) return pa.day - pb.day;
  return pa.serial - pb.serial;
}

export function parseVersionFileContent(content: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    return line;
  }
  throw new Error('Version file does not contain a Lyren version or commit SHA.');
}

export function resolveRequestedVersion(version: string, versionFile: string): string {
  const trimmedVersion = version.trim();
  const trimmedFile = versionFile.trim();
  if (trimmedVersion && trimmedFile) {
    throw new Error(
      "Inputs 'version' and 'version-file' cannot both be set at the same time.",
    );
  }
  if (trimmedFile) {
    if (!fs.existsSync(trimmedFile)) {
      throw new Error(`Version file not found: ${trimmedFile}`);
    }
    return parseVersionFileContent(fs.readFileSync(trimmedFile, 'utf8'));
  }
  return trimmedVersion || 'nightly';
}

export function parseRequireChecks(raw: string): readonly string[] | undefined {
  const value = raw.trim();
  if (!value || value.toLowerCase() === 'false') {
    return undefined;
  }
  if (value.toLowerCase() === 'true') {
    return DEFAULT_REQUIRED_CHECKS;
  }
  const names = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (names.length === 0) {
    return undefined;
  }
  return names;
}

export function checksAllPassed(
  checkRuns: readonly GitHubCheckRun[],
  requiredNames: readonly string[],
): boolean {
  for (const name of requiredNames) {
    const matching = checkRuns.filter(
      (run) => run.name === name && run.app?.slug === 'github-actions',
    );
    if (matching.length === 0) {
      return false;
    }
    if (matching.some((run) => run.conclusion !== 'success')) {
      return false;
    }
  }
  return true;
}

export function extractCommitFromReleaseBody(body: string | null | undefined): string | undefined {
  if (!body) {
    return undefined;
  }
  const match = BODY_COMMIT_RE.exec(body);
  return match ? match[1]!.toLowerCase() : undefined;
}

export function pickLatestNightlyRelease(
  releases: readonly GitHubRelease[],
): GitHubRelease | undefined {
  const nightlies = releases.filter(
    (release) => !release.draft && parseNightlyTag(release.tag_name) !== undefined,
  );
  if (nightlies.length === 0) {
    return undefined;
  }
  return nightlies.reduce((best, current) =>
    compareNightlyTags(current.tag_name, best.tag_name) > 0 ? current : best,
  );
}

async function resolveReleaseCommit(
  api: GitHubApi,
  release: GitHubRelease,
): Promise<string> {
  const fromRef = await api.getTagCommitSha(release.tag_name);
  if (fromRef) {
    return fromRef.toLowerCase();
  }
  const fromBody = extractCommitFromReleaseBody(release.body);
  if (fromBody) {
    return fromBody;
  }
  if (COMMIT_SHA_RE.test(release.target_commitish)) {
    return release.target_commitish.toLowerCase();
  }
  return '';
}

async function fetchLatestNightlyRelease(api: GitHubApi): Promise<GitHubRelease> {
  const page1 = await api.listReleases(100, 1);
  let best = pickLatestNightlyRelease(page1);
  if (page1.length === 100) {
    const page2 = await api.listReleases(100, 2);
    const best2 = pickLatestNightlyRelease(page2);
    if (best2 && (!best || compareNightlyTags(best2.tag_name, best.tag_name) > 0)) {
      best = best2;
    }
  }
  if (!best) {
    throw new Error(`No nightly releases found in ${api.repository}.`);
  }
  return best;
}

async function findReleaseForCommit(
  api: GitHubApi,
  commitSha: string,
  platform: PlatformInfo,
): Promise<{ release: GitHubRelease; asset: { archive: ReleaseAsset; checksum?: ReleaseAsset } } | undefined> {
  const normalized = commitSha.toLowerCase();
  for (let page = 1; page <= 2; page++) {
    const releases = await api.listReleases(100, page);
    for (const release of releases) {
      if (release.draft) {
        continue;
      }
      const bodyCommit = extractCommitFromReleaseBody(release.body);
      const targetCommit = release.target_commitish.toLowerCase();
      if (bodyCommit !== normalized && targetCommit !== normalized) {
        continue;
      }
      const asset = findReleaseAsset(release.assets, platform);
      if (asset) {
        return { release, asset };
      }
    }
    if (releases.length < 100) {
      break;
    }
  }
  return undefined;
}

function finalizeFromRelease(
  release: GitHubRelease,
  commit: string,
  installMethod: InstallMethodInput,
  platform: PlatformInfo,
  log: (msg: string) => void,
): ResolvedLyrenSpec {
  const matchedAsset = findReleaseAsset(release.assets, platform);

  if (installMethod === 'source') {
    if (!commit) {
      throw new Error(
        `Cannot build release '${release.tag_name}' from source because its commit SHA could not be resolved.`,
      );
    }
    return {
      version: release.tag_name,
      commit,
      installMethod: 'source',
      release,
    };
  }

  if (matchedAsset) {
    return {
      version: release.tag_name,
      commit,
      installMethod: 'release',
      release,
      asset: matchedAsset,
    };
  }

  if (installMethod === 'release') {
    throw new Error(
      `Release '${release.tag_name}' does not include a prebuilt archive for ${platform.target} ` +
        `(expected one of: ${platform.assetCandidates.join(', ')}).`,
    );
  }

  if (!commit) {
    throw new Error(
      `Release '${release.tag_name}' has no prebuilt archive for ${platform.target}, ` +
        `and its commit SHA could not be determined for a source build fallback.`,
    );
  }

  log(
    `Release '${release.tag_name}' has no prebuilt archive for ${platform.target}; ` +
      `falling back to source build at commit ${commit}.`,
  );
  return {
    version: release.tag_name,
    commit,
    installMethod: 'source',
    release,
  };
}

async function resolveBranchCommit(
  api: GitHubApi,
  branch: string,
  requiredChecks: readonly string[] | undefined,
  log: (msg: string) => void,
): Promise<string> {
  if (!requiredChecks) {
    const commit = await api.getCommit(branch);
    if (!commit) {
      throw new Error(`Could not resolve ref '${branch}' in ${api.repository}.`);
    }
    return commit.sha.toLowerCase();
  }

  log(
    `Searching '${branch}' in ${api.repository} for the newest commit passing checks: ${requiredChecks.join(', ')}`,
  );
  const checked = new Set<string>();
  const tryCommit = async (sha: string): Promise<string | undefined> => {
    const normalized = sha.toLowerCase();
    if (checked.has(normalized)) {
      return undefined;
    }
    checked.add(normalized);
    const runs = await api.getCheckRuns(normalized);
    if (checksAllPassed(runs, requiredChecks)) {
      log(`Selected passing commit ${normalized} on '${branch}'.`);
      return normalized;
    }
    return undefined;
  };

  // First check the newest commits on the branch (fast when recent CI is green).
  const commits = await api.listCommits(branch, 100);
  const recentLimit = Math.min(commits.length, 15);
  for (let i = 0; i < recentLimit; i++) {
    const hit = await tryCommit(commits[i]!.sha);
    if (hit) {
      return hit;
    }
  }

  // Next consult successful GitHub Actions workflow runs on this branch, which
  // quickly finds the latest passing commit even when >100 newer commits exist.
  const workflowRuns = await api.listSuccessfulWorkflowRuns(branch);
  for (const run of workflowRuns) {
    const hit = await tryCommit(run.head_sha);
    if (hit) {
      return hit;
    }
  }

  // Finally scan remaining commits from the initial 100-commit window.
  for (let i = recentLimit; i < commits.length; i++) {
    const hit = await tryCommit(commits[i]!.sha);
    if (hit) {
      return hit;
    }
  }

  throw new Error(
    `No commit on '${branch}' passed all required checks (${requiredChecks.join(', ')}) ` +
      `within the latest ${commits.length} commits and ${workflowRuns.length} successful workflow runs.`,
  );
}

async function finalizeFromCommit(
  commitSha: string,
  versionLabel: string | undefined,
  installMethod: InstallMethodInput,
  platform: PlatformInfo,
  api: GitHubApi,
  log: (msg: string) => void,
): Promise<ResolvedLyrenSpec> {
  if (installMethod !== 'source') {
    const matched = await findReleaseForCommit(api, commitSha, platform);
    if (matched) {
      log(
        `Found matching release '${matched.release.tag_name}' for commit ${commitSha}; using prebuilt archive.`,
      );
      return {
        version: matched.release.tag_name,
        commit: commitSha,
        installMethod: 'release',
        release: matched.release,
        asset: matched.asset,
      };
    }
    if (installMethod === 'release') {
      throw new Error(
        `No prebuilt release archive for ${platform.target} matches commit ${commitSha}. ` +
          `Use install-method: 'auto' or 'source' to build this commit from source.`,
      );
    }
  }

  return {
    version: versionLabel ?? commitSha,
    commit: commitSha,
    installMethod: 'source',
  };
}

export async function resolveLyrenSpec(
  options: ResolveOptions,
): Promise<ResolvedLyrenSpec> {
  const log = options.log ?? (() => {});
  const requested = resolveRequestedVersion(options.version, options.versionFile);
  const requiredChecks = parseRequireChecks(options.requireChecks);

  if (requested === 'nightly') {
    const release = await fetchLatestNightlyRelease(options.api);
    const commit = await resolveReleaseCommit(options.api, release);
    return finalizeFromRelease(
      release,
      commit,
      options.installMethod,
      options.platform,
      log,
    );
  }

  if (requested === 'latest') {
    const stable = await options.api.getLatestRelease();
    if (stable && !stable.draft) {
      const commit = await resolveReleaseCommit(options.api, stable);
      return finalizeFromRelease(
        stable,
        commit,
        options.installMethod,
        options.platform,
        log,
      );
    }
    log(
      `No stable release found in ${options.api.repository}; falling back to latest nightly release.`,
    );
    const nightly = await fetchLatestNightlyRelease(options.api);
    const commit = await resolveReleaseCommit(options.api, nightly);
    return finalizeFromRelease(
      nightly,
      commit,
      options.installMethod,
      options.platform,
      log,
    );
  }

  if (requested === 'main' || requested.startsWith('refs/heads/')) {
    const branch = requested.replace(/^refs\/heads\//, '');
    const commitSha = await resolveBranchCommit(
      options.api,
      branch,
      requiredChecks,
      log,
    );
    return finalizeFromCommit(
      commitSha,
      undefined,
      options.installMethod,
      options.platform,
      options.api,
      log,
    );
  }

  if (COMMIT_SHA_RE.test(requested)) {
    const commit = await options.api.getCommit(requested.toLowerCase());
    if (!commit) {
      throw new Error(
        `Commit '${requested}' was not found in ${options.api.repository}.`,
      );
    }
    return finalizeFromCommit(
      commit.sha.toLowerCase(),
      undefined,
      options.installMethod,
      options.platform,
      options.api,
      log,
    );
  }

  // Try exact release tag (and v-prefixed tag for semver like "0.1.0").
  const exactRelease = await options.api.getReleaseByTag(requested);
  if (exactRelease && !exactRelease.draft) {
    const commit = await resolveReleaseCommit(options.api, exactRelease);
    return finalizeFromRelease(
      exactRelease,
      commit,
      options.installMethod,
      options.platform,
      log,
    );
  }
  if (/^\d+\.\d+\.\d+/.test(requested)) {
    const vRelease = await options.api.getReleaseByTag(`v${requested}`);
    if (vRelease && !vRelease.draft) {
      const commit = await resolveReleaseCommit(options.api, vRelease);
      return finalizeFromRelease(
        vRelease,
        commit,
        options.installMethod,
        options.platform,
        log,
      );
    }
  }

  // Fall back to resolving as an arbitrary branch or git ref.
  const commitSha = await resolveBranchCommit(
    options.api,
    requested,
    requiredChecks,
    log,
  );
  return finalizeFromCommit(
    commitSha,
    undefined,
    options.installMethod,
    options.platform,
    options.api,
    log,
  );
}
