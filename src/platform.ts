export type TargetTriple = 'linux-x86_64' | 'linux-aarch64' | 'darwin-arm64';

export interface PlatformInfo {
  target: TargetTriple;
  assetCandidates: readonly string[];
  supportsSourceBoot: boolean;
}

export interface ReleaseAsset {
  id: number;
  name: string;
  browser_download_url: string;
  url: string;
  size: number;
}

export function detectPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): PlatformInfo {
  if (platform === 'linux' && arch === 'x64') {
    return {
      target: 'linux-x86_64',
      assetCandidates: ['lyren-linux-x86_64.tar.gz'],
      supportsSourceBoot: true,
    };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return {
      target: 'linux-aarch64',
      assetCandidates: ['lyren-linux-aarch64.tar.gz', 'lyren-linux-arm64.tar.gz'],
      supportsSourceBoot: false,
    };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return {
      target: 'darwin-arm64',
      assetCandidates: [
        'lyren-darwin-arm64.tar.gz',
        'lyren-darwin-aarch64.tar.gz',
        'lyren-macos-arm64.tar.gz',
      ],
      supportsSourceBoot: true,
    };
  }

  const hint =
    platform === 'win32'
      ? ' On Windows, run Lyren inside WSL 2 (Linux x86-64).'
      : '';
  throw new Error(
    `Unsupported runner platform: ${platform}/${arch}. ` +
      `Supported platforms are linux/x64, linux/arm64, and darwin/arm64.${hint}`,
  );
}

export function findReleaseAsset(
  assets: readonly ReleaseAsset[],
  platformInfo: PlatformInfo,
): { archive: ReleaseAsset; checksum?: ReleaseAsset } | undefined {
  for (const candidate of platformInfo.assetCandidates) {
    const archive = assets.find((asset) => asset.name === candidate);
    if (archive) {
      const checksum = assets.find((asset) => asset.name === `${candidate}.sha256`);
      return { archive, checksum };
    }
  }
  return undefined;
}
