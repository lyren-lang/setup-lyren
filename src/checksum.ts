import crypto from 'node:crypto';
import fs from 'node:fs';

export function parseSha256File(content: string, expectedFilename?: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    throw new Error('Checksum file is empty.');
  }

  for (const line of lines) {
    const match = /^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$/.exec(line);
    if (!match) {
      continue;
    }
    const digest = match[1]!.toLowerCase();
    const filename = match[2]?.trim();
    if (!expectedFilename || !filename) {
      return digest;
    }
    const normalized = filename.replace(/^\.\//, '');
    if (normalized === expectedFilename || normalized.endsWith(`/${expectedFilename}`)) {
      return digest;
    }
  }

  throw new Error(
    expectedFilename
      ? `No valid SHA-256 entry matching '${expectedFilename}' found in checksum file.`
      : 'No valid SHA-256 digest found in checksum file.',
  );
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function verifyFileSha256(
  filePath: string,
  checksumContent: string,
  expectedFilename?: string,
): Promise<string> {
  const expected = parseSha256File(checksumContent, expectedFilename);
  const actual = await computeFileSha256(filePath);
  if (actual !== expected) {
    throw new Error(
      `SHA-256 checksum mismatch for ${expectedFilename ?? filePath}: ` +
        `expected ${expected}, got ${actual}`,
    );
  }
  return actual;
}
