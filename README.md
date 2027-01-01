# setup-lyren

GitHub Action to install the [Lyren](https://github.com/lyren-lang/lyren) toolchain (`lyr`) in CI workflows.

- Installs prebuilt release archives with automatic SHA-256 verification when available for the runner platform.
- Automatically falls back to bootstrapping from source (`.x/boot.sh`) with GitHub Actions caching on platforms or revisions without a prebuilt archive (such as macOS Apple silicon or an untagged `main` commit).
- Supports pinned release tags, exact 64-character SHA-256 commit hashes, latest `nightly`, latest `main` (optionally gated on passing CI checks), and side-by-side multi-version installs for benchmarks.

## Quick start

### Latest nightly (default)

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: lyren-lang/setup-lyren@v1
  - run: lyr check
```

### Track the latest `main` branch automatically

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: lyren-lang/setup-lyren@v1
    with:
      version: main
```

To follow only the newest `main` commit whose upstream GitHub Actions checks (`check`, `bootstrap`, `native`) all passed:

```yaml
  - uses: lyren-lang/setup-lyren@v1
    with:
      version: main
      require-checks: true
```

### Pin an exact release tag or commit SHA

```yaml
  # Pinned nightly or release tag
  - uses: lyren-lang/setup-lyren@v1
    with:
      version: nightly-2026-12-31.99
```

```yaml
  # Pinned 64-char SHA-256 commit (e.g. for reproducible benchmarks)
  - uses: lyren-lang/setup-lyren@v1
    with:
      version: b9e4db814cd3dd826eddd6d2fec33a0957dfd1ad6610ea9ee4318d1030066443
```

Or read the version/commit from a file such as `.lyren-version`:

```yaml
  - uses: lyren-lang/setup-lyren@v1
    with:
      version-file: .lyren-version
```

### Side-by-side baseline vs candidate (benchmarks)

Set `add-to-path: false` on a second step to keep both toolchains isolated and pass `outputs.lyr-path` to your benchmark harness:

```yaml
steps:
  - uses: actions/checkout@v4

  - id: baseline
    uses: lyren-lang/setup-lyren@v1
    with:
      version: nightly-2026-12-31.99

  - id: candidate
    if: inputs.candidate != ''
    uses: lyren-lang/setup-lyren@v1
    with:
      version: ${{ inputs.candidate }}
      add-to-path: false

  - run: |
      echo "Baseline:  ${{ steps.baseline.outputs.lyr-path }} (${{ steps.baseline.outputs.commit }})"
      echo "Candidate: ${{ steps.candidate.outputs.lyr-path }} (${{ steps.candidate.outputs.commit }})"
```

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `version` | `'nightly'` (when `version-file` is unset) | Version to install: `'nightly'`, `'main'`, `'latest'`, a release tag (`nightly-2026-12-31.99`, `v0.1.0`), a commit SHA (40/64 hex chars or unambiguous prefix), or a branch/ref name. |
| `version-file` | `''` | Path to a file containing the version, tag, or commit SHA (blank lines and `#` comments are ignored). Cannot be combined with `version`. |
| `require-checks` | `'false'` | When `version` resolves a branch (such as `main`), pick the newest commit whose GitHub Actions check runs all succeeded. Use `'true'` for `check,bootstrap,native` or a comma-separated list of check names. |
| `install-method` | `'auto'` | `'auto'` (prefer prebuilt release archive, otherwise build from source), `'release'` (require prebuilt archive), or `'source'` (always bootstrap via `.x/boot.sh`). |
| `cache` | `'true'` | Cache the installed toolchain in GitHub Actions cache across runs. |
| `add-to-path` | `'true'` | Add the directory containing `lyr` to `PATH`. |
| `verify-checksum` | `'true'` | Verify downloaded release archives against their `.sha256` sidecar asset. |
| `repository` | `'lyren-lang/lyren'` | GitHub repository (`owner/repo`) hosting Lyren releases and source archives. |
| `token` | `${{ github.token }}` | GitHub token used for API requests. |

## Outputs

| Output | Description |
| --- | --- |
| `version` | Resolved version label (release tag or commit SHA). |
| `commit` | Resolved full Git commit SHA (64-char SHA-256 on `lyren-lang/lyren`). |
| `lyr-path` | Absolute path to the installed `lyr` executable. |
| `bin-dir` | Absolute path to the directory containing `lyr`. |
| `install-method` | Actual method used (`release` or `source`). |
| `cache-hit` | Whether the toolchain was restored from cache (`true` or `false`). |

## Supported platforms

| Runner platform | Target | Prebuilt release | Source bootstrap fallback |
| --- | --- | --- | --- |
| Linux x86-64 (`ubuntu-24.04`) | `linux-x86_64` | Yes (`lyren-linux-x86_64.tar.gz`) | Yes (`.x/boot.sh`) |
| macOS Apple silicon (`macos-15`, `macos-26`) | `darwin-arm64` | When published (`lyren-darwin-arm64.tar.gz`) | Yes (`.x/boot.sh`, auto-installs Bash 5 via Homebrew if needed) |
| Linux AArch64 (`ubuntu-24.04-arm`) | `linux-aarch64` | When published (`lyren-linux-aarch64.tar.gz`) | No (`.x/boot.sh` does not yet run on Linux AArch64) |

## Development

```sh
npm ci
npm run check   # typecheck + unit tests + bundle dist/index.js
```

## License

MIT — see [LICENSE](LICENSE).
