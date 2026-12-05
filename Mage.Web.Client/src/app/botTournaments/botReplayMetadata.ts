import type { PageArtifact } from './botTournamentApi';

const MAX_RAW_BYTES = 32 * 1024 * 1024;
const HEX_SHA256 = /^[a-f0-9]{64}$/;

export function validateReplayPage(artifact: PageArtifact) {
  if ((artifact.encoding !== 'zstd' && artifact.encoding !== 'gzip') || !HEX_SHA256.test(artifact.sha256)
    || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || artifact.bytes > MAX_RAW_BYTES
    || !Number.isSafeInteger(artifact.rawBytes) || artifact.rawBytes < 1 || artifact.rawBytes > MAX_RAW_BYTES
    || !Number.isSafeInteger(artifact.firstCursor) || artifact.firstCursor < 0
    || !Number.isSafeInteger(artifact.frameCount) || artifact.frameCount < 1 || artifact.frameCount > 40) {
    throw new Error('Invalid replay block metadata.');
  }
}
