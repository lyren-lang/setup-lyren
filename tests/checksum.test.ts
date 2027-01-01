import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeFileSha256, parseSha256File, verifyFileSha256 } from '../src/checksum.js';

describe('parseSha256File', () => {
  const sampleDigest =
    'd8515025c15087f69395073fb834585dc8b22be7359805407deedadc256eafa8';

  it('parses standard sha256sum output', () => {
    const content = `${sampleDigest}  lyren-linux-x86_64.tar.gz\n`;
    expect(parseSha256File(content, 'lyren-linux-x86_64.tar.gz')).toBe(sampleDigest);
  });

  it('supports binary asterisk prefix and uppercase digests', () => {
    const content = `${sampleDigest.toUpperCase()} *./lyren-linux-x86_64.tar.gz\n`;
    expect(parseSha256File(content, 'lyren-linux-x86_64.tar.gz')).toBe(sampleDigest);
  });

  it('supports bare hash without filename', () => {
    expect(parseSha256File(`${sampleDigest}\n`, 'lyren-linux-x86_64.tar.gz')).toBe(
      sampleDigest,
    );
  });

  it('throws when expected filename does not match', () => {
    const content = `${sampleDigest}  other.tar.gz\n`;
    expect(() => parseSha256File(content, 'lyren-linux-x86_64.tar.gz')).toThrow(
      /No valid SHA-256 entry matching/,
    );
  });
});

describe('verifyFileSha256', () => {
  it('computes and validates real file digests', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-lyren-sha-'));
    try {
      const filePath = path.join(tmpDir, 'lyren-linux-x86_64.tar.gz');
      fs.writeFileSync(filePath, 'hello lyren\n');
      const digest = await computeFileSha256(filePath);
      expect(digest).toHaveLength(64);

      const verified = await verifyFileSha256(
        filePath,
        `${digest}  lyren-linux-x86_64.tar.gz\n`,
        'lyren-linux-x86_64.tar.gz',
      );
      expect(verified).toBe(digest);

      await expect(
        verifyFileSha256(
          filePath,
          `${'0'.repeat(64)}  lyren-linux-x86_64.tar.gz\n`,
          'lyren-linux-x86_64.tar.gz',
        ),
      ).rejects.toThrow(/SHA-256 checksum mismatch/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
