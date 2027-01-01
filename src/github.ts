import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReleaseAsset } from './platform.js';

export interface GitHubRelease {
  id: number;
  tag_name: string;
  name: string | null;
  draft: boolean;
  prerelease: boolean;
  target_commitish: string;
  published_at: string | null;
  body: string | null;
  assets: ReleaseAsset[];
}

export interface GitHubCommit {
  sha: string;
}

export interface GitHubCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  app?: {
    slug?: string | null;
  } | null;
}

export interface GitHubCheckRunsResponse {
  total_count: number;
  check_runs: GitHubCheckRun[];
}

export interface GitHubRefResponse {
  ref: string;
  object: {
    type: string;
    sha: string;
  };
}

export interface GitHubTagObjectResponse {
  object: {
    type: string;
    sha: string;
  };
}

export class GitHubHttpError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string, body: string) {
    super(`GitHub API request failed (${status}) for ${url}: ${body.slice(0, 300)}`);
    this.name = 'GitHubHttpError';
    this.status = status;
    this.url = url;
  }
}

export interface GitHubWorkflowRun {
  head_sha: string;
  path?: string;
  status: string | null;
  conclusion: string | null;
}

export interface GitHubWorkflowRunsResponse {
  workflow_runs: GitHubWorkflowRun[];
}

export interface GitHubApi {
  readonly repository: string;
  listReleases(perPage?: number, page?: number): Promise<GitHubRelease[]>;
  getLatestRelease(): Promise<GitHubRelease | undefined>;
  getReleaseByTag(tag: string): Promise<GitHubRelease | undefined>;
  getCommit(ref: string): Promise<GitHubCommit | undefined>;
  listCommits(branch: string, perPage?: number): Promise<GitHubCommit[]>;
  listSuccessfulWorkflowRuns(branch: string): Promise<GitHubWorkflowRun[]>;
  getCheckRuns(commitSha: string): Promise<GitHubCheckRun[]>;
  getTagCommitSha(tag: string): Promise<string | undefined>;
  downloadReleaseAsset(asset: ReleaseAsset, destPath: string): Promise<void>;
  fetchReleaseAssetText(asset: ReleaseAsset): Promise<string>;
  downloadSourceTarball(commitSha: string, destPath: string): Promise<void>;
}

const API_BASE = 'https://api.github.com';
const WEB_BASE = 'https://github.com';
const USER_AGENT = 'lyren-lang/setup-lyren';
const MAX_RETRIES = 3;

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export class GitHubClient implements GitHubApi {
  readonly repository: string;
  private readonly token: string;

  constructor(repository: string, token: string) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
      throw new Error(
        `Invalid repository '${repository}'. Expected 'owner/repo' format.`,
      );
    }
    this.repository = repository;
    this.token = token.trim();
  }

  private apiHeaders(accept = 'application/vnd.github+json'): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await fetch(url, init);
        if (isTransientStatus(response.status) && attempt < MAX_RETRIES) {
          await sleep(attempt * 1000);
          continue;
        }
        return response;
      } catch (err) {
        lastError = err;
        if (attempt < MAX_RETRIES) {
          await sleep(attempt * 1000);
          continue;
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async requestJson<T>(
    apiPath: string,
    allow404 = false,
  ): Promise<T | undefined> {
    const url = `${API_BASE}${apiPath}`;
    const response = await this.fetchWithRetry(url, {
      headers: this.apiHeaders(),
    });
    if (allow404 && response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new GitHubHttpError(response.status, url, body);
    }
    return (await response.json()) as T;
  }

  async listReleases(perPage = 100, page = 1): Promise<GitHubRelease[]> {
    const releases = await this.requestJson<GitHubRelease[]>(
      `/repos/${this.repository}/releases?per_page=${perPage}&page=${page}`,
    );
    return releases ?? [];
  }

  async getLatestRelease(): Promise<GitHubRelease | undefined> {
    return this.requestJson<GitHubRelease>(
      `/repos/${this.repository}/releases/latest`,
      true,
    );
  }

  async getReleaseByTag(tag: string): Promise<GitHubRelease | undefined> {
    return this.requestJson<GitHubRelease>(
      `/repos/${this.repository}/releases/tags/${encodeURIComponent(tag)}`,
      true,
    );
  }

  async getCommit(ref: string): Promise<GitHubCommit | undefined> {
    return this.requestJson<GitHubCommit>(
      `/repos/${this.repository}/commits/${encodeURIComponent(ref)}`,
      true,
    );
  }

  async listCommits(branch: string, perPage = 100): Promise<GitHubCommit[]> {
    const commits = await this.requestJson<GitHubCommit[]>(
      `/repos/${this.repository}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`,
    );
    return commits ?? [];
  }

  async listSuccessfulWorkflowRuns(branch: string): Promise<GitHubWorkflowRun[]> {
    const runs: GitHubWorkflowRun[] = [];
    const seen = new Set<string>();

    const checkYml = await this.requestJson<GitHubWorkflowRunsResponse>(
      `/repos/${this.repository}/actions/workflows/check.yml/runs?branch=${encodeURIComponent(branch)}&status=success&per_page=20`,
      true,
    );
    for (const run of checkYml?.workflow_runs ?? []) {
      const sha = run.head_sha.toLowerCase();
      if (!seen.has(sha)) {
        seen.add(sha);
        runs.push(run);
      }
    }

    const general = await this.requestJson<GitHubWorkflowRunsResponse>(
      `/repos/${this.repository}/actions/runs?branch=${encodeURIComponent(branch)}&status=success&per_page=30`,
      true,
    );
    for (const run of general?.workflow_runs ?? []) {
      const sha = run.head_sha.toLowerCase();
      if (!seen.has(sha)) {
        seen.add(sha);
        runs.push(run);
      }
    }

    return runs;
  }

  async getCheckRuns(commitSha: string): Promise<GitHubCheckRun[]> {
    const res = await this.requestJson<GitHubCheckRunsResponse>(
      `/repos/${this.repository}/commits/${encodeURIComponent(commitSha)}/check-runs?per_page=100`,
    );
    return res?.check_runs ?? [];
  }

  async getTagCommitSha(tag: string): Promise<string | undefined> {
    const ref = await this.requestJson<GitHubRefResponse>(
      `/repos/${this.repository}/git/ref/tags/${encodeURIComponent(tag)}`,
      true,
    );
    if (!ref) {
      return undefined;
    }
    if (ref.object.type === 'commit') {
      return ref.object.sha;
    }
    if (ref.object.type === 'tag') {
      const tagObj = await this.requestJson<GitHubTagObjectResponse>(
        `/repos/${this.repository}/git/tags/${encodeURIComponent(ref.object.sha)}`,
        true,
      );
      if (tagObj?.object.type === 'commit') {
        return tagObj.object.sha;
      }
    }
    return undefined;
  }

  private async streamToFile(response: Response, destPath: string): Promise<void> {
    if (!response.body) {
      throw new Error(`Empty response body from ${response.url}`);
    }
    const nodeStream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    await pipeline(nodeStream, fs.createWriteStream(destPath));
  }

  async downloadReleaseAsset(asset: ReleaseAsset, destPath: string): Promise<void> {
    // Public releases serve directly from browser_download_url without auth headers.
    const publicRes = await this.fetchWithRetry(asset.browser_download_url, {
      headers: { 'User-Agent': USER_AGENT },
    });
    if (publicRes.ok) {
      await this.streamToFile(publicRes, destPath);
      return;
    }

    // Fallback to authenticated GitHub API asset endpoint for private repositories.
    if (this.token && asset.url) {
      const apiRes = await this.fetchWithRetry(asset.url, {
        headers: this.apiHeaders('application/octet-stream'),
      });
      if (apiRes.ok) {
        await this.streamToFile(apiRes, destPath);
        return;
      }
      const body = await apiRes.text().catch(() => '');
      throw new GitHubHttpError(apiRes.status, asset.url, body);
    }

    const body = await publicRes.text().catch(() => '');
    throw new GitHubHttpError(publicRes.status, asset.browser_download_url, body);
  }

  async fetchReleaseAssetText(asset: ReleaseAsset): Promise<string> {
    const publicRes = await this.fetchWithRetry(asset.browser_download_url, {
      headers: { 'User-Agent': USER_AGENT },
    });
    if (publicRes.ok) {
      return publicRes.text();
    }
    if (this.token && asset.url) {
      const apiRes = await this.fetchWithRetry(asset.url, {
        headers: this.apiHeaders('application/octet-stream'),
      });
      if (apiRes.ok) {
        return apiRes.text();
      }
      const body = await apiRes.text().catch(() => '');
      throw new GitHubHttpError(apiRes.status, asset.url, body);
    }
    const body = await publicRes.text().catch(() => '');
    throw new GitHubHttpError(publicRes.status, asset.browser_download_url, body);
  }

  async downloadSourceTarball(commitSha: string, destPath: string): Promise<void> {
    const archiveUrl = `${WEB_BASE}/${this.repository}/archive/${encodeURIComponent(commitSha)}.tar.gz`;
    const publicRes = await this.fetchWithRetry(archiveUrl, {
      headers: { 'User-Agent': USER_AGENT },
    });
    if (publicRes.ok) {
      await this.streamToFile(publicRes, destPath);
      return;
    }

    if (this.token) {
      const apiUrl = `${API_BASE}/repos/${this.repository}/tarball/${encodeURIComponent(commitSha)}`;
      const apiRes = await this.fetchWithRetry(apiUrl, {
        headers: this.apiHeaders(),
      });
      if (apiRes.ok) {
        await this.streamToFile(apiRes, destPath);
        return;
      }
      const body = await apiRes.text().catch(() => '');
      throw new GitHubHttpError(apiRes.status, apiUrl, body);
    }

    const body = await publicRes.text().catch(() => '');
    throw new GitHubHttpError(publicRes.status, archiveUrl, body);
  }
}
