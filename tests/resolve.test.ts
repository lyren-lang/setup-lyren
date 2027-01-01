import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  GitHubApi,
  GitHubCheckRun,
  GitHubCommit,
  GitHubRelease,
  GitHubWorkflowRun,
} from '../src/github.js';
import { detectPlatform, type ReleaseAsset } from '../src/platform.js';
import {
  checksAllPassed,
  compareNightlyTags,
  extractCommitFromReleaseBody,
  parseNightlyTag,
  parseRequireChecks,
  parseVersionFileContent,
  pickLatestNightlyRelease,
  resolveLyrenSpec,
  resolveRequestedVersion,
} from '../src/resolve.js';

const COMMIT_A = 'a'.repeat(64);
const COMMIT_B = 'b'.repeat(64);
const COMMIT_C = 'c'.repeat(64);

function makeAsset(name: string): ReleaseAsset {
  return {
    id: 1,
    name,
    browser_download_url: `https://example.invalid/${name}`,
    url: `https://api.example.invalid/${name}`,
    size: 100,
  };
}

function makeRelease(
  tag: string,
  commit: string,
  options: { prerelease?: boolean; draft?: boolean; assets?: string[] } = {},
): GitHubRelease {
  const assetNames = options.assets ?? [
    'lyren-linux-x86_64.tar.gz',
    'lyren-linux-x86_64.tar.gz.sha256',
  ];
  return {
    id: 1,
    tag_name: tag,
    name: `Lyren ${tag}`,
    draft: options.draft ?? false,
    prerelease: options.prerelease ?? true,
    target_commitish: 'main',
    published_at: '2026-12-30T17:18:01Z',
    body: `Linux x86-64 toolchain built from ${commit}.`,
    assets: assetNames.map(makeAsset),
  };
}

class FakeGitHubApi implements GitHubApi {
  readonly repository = 'lyren-lang/lyren';
  releases: GitHubRelease[] = [];
  latestStable: GitHubRelease | undefined;
  commits = new Map<string, GitHubCommit>();
  branchCommits = new Map<string, GitHubCommit[]>();
  workflowRuns = new Map<string, GitHubWorkflowRun[]>();
  checkRuns = new Map<string, GitHubCheckRun[]>();
  tagCommits = new Map<string, string>();

  async listReleases(perPage = 100, page = 1): Promise<GitHubRelease[]> {
    const start = (page - 1) * perPage;
    return this.releases.slice(start, start + perPage);
  }

  async getLatestRelease(): Promise<GitHubRelease | undefined> {
    return this.latestStable;
  }

  async getReleaseByTag(tag: string): Promise<GitHubRelease | undefined> {
    return this.releases.find((r) => r.tag_name === tag);
  }

  async getCommit(ref: string): Promise<GitHubCommit | undefined> {
    return this.commits.get(ref);
  }

  async listCommits(branch: string): Promise<GitHubCommit[]> {
    return this.branchCommits.get(branch) ?? [];
  }

  async listSuccessfulWorkflowRuns(branch: string): Promise<GitHubWorkflowRun[]> {
    return this.workflowRuns.get(branch) ?? [];
  }

  async getCheckRuns(commitSha: string): Promise<GitHubCheckRun[]> {
    return this.checkRuns.get(commitSha) ?? [];
  }

  async getTagCommitSha(tag: string): Promise<string | undefined> {
    return this.tagCommits.get(tag);
  }

  async downloadReleaseAsset(): Promise<void> {}
  async fetchReleaseAssetText(): Promise<string> {
    return '';
  }
  async downloadSourceTarball(): Promise<void> {}
}

describe('nightly tag parsing and sorting', () => {
  it('parses valid nightly tags and rejects non-nightly tags', () => {
    expect(parseNightlyTag('nightly-2026-12-31.99')).toEqual({
      year: 2026,
      month: 12,
      day: 31,
      serial: 99,
    });
    expect(parseNightlyTag('v1.0.0')).toBeUndefined();
  });

  it('compares nightly tags numerically across date and serial boundaries', () => {
    expect(compareNightlyTags('nightly-2026-12-31.9', 'nightly-2026-12-31.99')).toBeLessThan(0);
    expect(compareNightlyTags('nightly-2026-12-31.1', 'nightly-2026-12-30.222')).toBeGreaterThan(0);
    expect(compareNightlyTags('nightly-2027-01-01.1', 'nightly-2026-12-31.999')).toBeGreaterThan(0);
  });

  it('picks newest non-draft nightly even if API order is out of date order', () => {
    const r1 = makeRelease('nightly-2026-12-30.222', COMMIT_A);
    const r2 = makeRelease('nightly-2026-12-31.9', COMMIT_B);
    const r3 = makeRelease('nightly-2026-12-31.99', COMMIT_C);
    const draft = makeRelease('nightly-2027-01-02.1', COMMIT_C, { draft: true });
    expect(pickLatestNightlyRelease([r1, r2, draft, r3])?.tag_name).toBe(
      'nightly-2026-12-31.99',
    );
  });
});

describe('version file & check run parsing', () => {
  it('ignores blank lines and comments in version files', () => {
    expect(parseVersionFileContent('\n# pinned lyren\n  nightly-2026-12-31.99  \n')).toBe(
      'nightly-2026-12-31.99',
    );
  });

  it('rejects setting both version and version-file', () => {
    expect(() => resolveRequestedVersion('main', '.lyren-version')).toThrow(
      /cannot both be set/,
    );
  });

  it('reads version from version-file on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-lyren-vf-'));
    try {
      const filePath = path.join(tmpDir, '.lyren-version');
      fs.writeFileSync(filePath, `# comment\n${COMMIT_A}\n`);
      expect(resolveRequestedVersion('', filePath)).toBe(COMMIT_A);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses require-checks input', () => {
    expect(parseRequireChecks('false')).toBeUndefined();
    expect(parseRequireChecks('')).toBeUndefined();
    expect(parseRequireChecks('true')).toEqual(['check', 'bootstrap', 'native']);
    expect(parseRequireChecks('check, native')).toEqual(['check', 'native']);
  });

  it('evaluates required GitHub Actions check runs strictly', () => {
    const passing: GitHubCheckRun[] = [
      { name: 'check', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'bootstrap', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'native', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
    ];
    expect(checksAllPassed(passing, ['check', 'bootstrap', 'native'])).toBe(true);

    const failing: GitHubCheckRun[] = [
      ...passing,
      { name: 'native', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } },
    ];
    expect(checksAllPassed(failing, ['check', 'bootstrap', 'native'])).toBe(false);
  });

  it('extracts commit SHA from release body', () => {
    expect(
      extractCommitFromReleaseBody(`Linux x86-64 toolchain built from ${COMMIT_A}.`),
    ).toBe(COMMIT_A);
  });
});

describe('resolveLyrenSpec', () => {
  it('resolves default nightly release on linux-x64 as prebuilt release', async () => {
    const api = new FakeGitHubApi();
    api.releases = [
      makeRelease('nightly-2026-12-30.222', COMMIT_A),
      makeRelease('nightly-2026-12-31.99', COMMIT_B),
    ];
    api.tagCommits.set('nightly-2026-12-31.99', COMMIT_B);

    const spec = await resolveLyrenSpec({
      version: '',
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.version).toBe('nightly-2026-12-31.99');
    expect(spec.commit).toBe(COMMIT_B);
    expect(spec.installMethod).toBe('release');
    expect(spec.asset?.archive.name).toBe('lyren-linux-x86_64.tar.gz');
  });

  it('falls back to source build on darwin-arm64 when release has only linux assets', async () => {
    const api = new FakeGitHubApi();
    api.releases = [makeRelease('nightly-2026-12-31.99', COMMIT_B)];
    api.tagCommits.set('nightly-2026-12-31.99', COMMIT_B);

    const spec = await resolveLyrenSpec({
      version: 'nightly',
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('darwin', 'arm64'),
      api,
    });

    expect(spec.version).toBe('nightly-2026-12-31.99');
    expect(spec.commit).toBe(COMMIT_B);
    expect(spec.installMethod).toBe('source');
  });

  it('fails when install-method=release has no matching platform archive', async () => {
    const api = new FakeGitHubApi();
    api.releases = [makeRelease('nightly-2026-12-31.99', COMMIT_B)];
    api.tagCommits.set('nightly-2026-12-31.99', COMMIT_B);

    await expect(
      resolveLyrenSpec({
        version: 'nightly',
        versionFile: '',
        requireChecks: 'false',
        installMethod: 'release',
        platform: detectPlatform('darwin', 'arm64'),
        api,
      }),
    ).rejects.toThrow(/does not include a prebuilt archive/);
  });

  it('resolves version=main to newest commit and reuses matching nightly archive if present', async () => {
    const api = new FakeGitHubApi();
    api.commits.set('main', { sha: COMMIT_B });
    api.releases = [makeRelease('nightly-2026-12-31.99', COMMIT_B)];

    const spec = await resolveLyrenSpec({
      version: 'main',
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.commit).toBe(COMMIT_B);
    expect(spec.version).toBe('nightly-2026-12-31.99');
    expect(spec.installMethod).toBe('release');
  });

  it('resolves version=main to source build when main is ahead of latest nightly', async () => {
    const api = new FakeGitHubApi();
    api.commits.set('main', { sha: COMMIT_C });
    api.releases = [makeRelease('nightly-2026-12-31.99', COMMIT_B)];

    const spec = await resolveLyrenSpec({
      version: 'main',
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.commit).toBe(COMMIT_C);
    expect(spec.version).toBe(COMMIT_C);
    expect(spec.installMethod).toBe('source');
  });

  it('resolves version=main with require-checks=true to newest green commit', async () => {
    const api = new FakeGitHubApi();
    api.branchCommits.set('main', [{ sha: COMMIT_C }, { sha: COMMIT_B }]);
    api.checkRuns.set(COMMIT_C, [
      { name: 'check', status: 'in_progress', conclusion: null, app: { slug: 'github-actions' } },
    ]);
    api.checkRuns.set(COMMIT_B, [
      { name: 'check', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'bootstrap', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'native', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
    ]);

    const spec = await resolveLyrenSpec({
      version: 'main',
      versionFile: '',
      requireChecks: 'true',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.commit).toBe(COMMIT_B);
    expect(spec.installMethod).toBe('source');
  });

  it('finds passing commit via successful workflow runs when recent commits are failing', async () => {
    const api = new FakeGitHubApi();
    api.branchCommits.set('main', [{ sha: COMMIT_C }]);
    api.checkRuns.set(COMMIT_C, [
      { name: 'check', status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } },
    ]);
    api.workflowRuns.set('main', [
      { head_sha: COMMIT_A, status: 'completed', conclusion: 'success' },
    ]);
    api.checkRuns.set(COMMIT_A, [
      { name: 'check', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'bootstrap', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
      { name: 'native', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } },
    ]);
    api.releases = [makeRelease('nightly-2026-12-31.244', COMMIT_A)];

    const spec = await resolveLyrenSpec({
      version: 'main',
      versionFile: '',
      requireChecks: 'true',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.commit).toBe(COMMIT_A);
    expect(spec.version).toBe('nightly-2026-12-31.244');
    expect(spec.installMethod).toBe('release');
  });

  it('resolves exact 64-char SHA-256 commit SHA', async () => {
    const api = new FakeGitHubApi();
    api.commits.set(COMMIT_A, { sha: COMMIT_A });

    const spec = await resolveLyrenSpec({
      version: COMMIT_A,
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.commit).toBe(COMMIT_A);
    expect(spec.version).toBe(COMMIT_A);
    expect(spec.installMethod).toBe('source');
  });

  it('falls back from latest to nightly when no stable release exists', async () => {
    const api = new FakeGitHubApi();
    api.latestStable = undefined;
    api.releases = [makeRelease('nightly-2026-12-31.99', COMMIT_B)];
    api.tagCommits.set('nightly-2026-12-31.99', COMMIT_B);

    const spec = await resolveLyrenSpec({
      version: 'latest',
      versionFile: '',
      requireChecks: 'false',
      installMethod: 'auto',
      platform: detectPlatform('linux', 'x64'),
      api,
    });

    expect(spec.version).toBe('nightly-2026-12-31.99');
    expect(spec.installMethod).toBe('release');
  });
});
