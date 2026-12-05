import { Decompress } from 'fzstd';
import type { BotFrame, PageArtifact } from './botTournamentApi';
import { validateReplayPage } from './botReplayMetadata';

async function inflate(bytes: Uint8Array<ArrayBuffer>, length: number, encoding: PageArtifact['encoding']) {
  const raw = new Uint8Array(length);
  let offset = 0;
  function append(chunk: Uint8Array) {
    if (offset + chunk.byteLength > length) throw new Error('Replay output exceeds its advertised size.');
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (encoding === 'zstd') {
    new Decompress(append).push(bytes, true);
  } else {
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) { controller.enqueue(bytes); controller.close(); },
    });
    const reader = source.pipeThrough(new DecompressionStream('gzip')).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        append(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  if (offset !== length) throw new Error('Incomplete decompressed replay page.');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as { events?: unknown };
}

function isFrame(value: unknown, cursor: number): value is BotFrame {
  if (!value || typeof value !== 'object') return false;
  const { view, t, cursor: position } = value as Partial<BotFrame>;
  return position === cursor && Number.isFinite(t) && !!view?.watchedHands && !!view.players
    && view.players.length === 2 && view.players.every((player) => player.playerId && Object.hasOwn(view.watchedHands, player.playerId));
}

self.onmessage = async ({ data }: MessageEvent<{ artifact: PageArtifact; bytes: Uint8Array<ArrayBuffer> }>) => {
  try {
    const { artifact, bytes } = data;
    validateReplayPage(artifact);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== artifact.sha256) throw new Error('Replay block checksum does not match.');
    const { events } = await inflate(bytes, artifact.rawBytes, artifact.encoding);
    if (!Array.isArray(events) || events.length !== artifact.frameCount
      || !events.every((frame, index) => isFrame(frame, artifact.firstCursor + index))) {
      throw new Error('Replay frame sequence is invalid.');
    }
    self.postMessage({ events });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
