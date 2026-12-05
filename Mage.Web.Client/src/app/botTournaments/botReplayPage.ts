import type { BotFrame, ReplayPage } from './botTournamentApi';
import { validateReplayPage } from './botReplayMetadata';

export function pageForFrame(pages: ReplayPage[], cursor: number) {
  return pages.find(({ artifact }) => artifact.firstCursor <= cursor && cursor < artifact.firstCursor + artifact.frameCount);
}

async function blockBytes(endpoint: string, length: number, signal: AbortSignal) {
  const response = await fetch(endpoint, { signal });
  if (!response.ok || !response.body) throw new Error(`Replay download failed (HTTP ${response.status}).`);
  const destination = new Uint8Array(length);
  const stream = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      if (offset + value.byteLength > length) throw new Error('Replay block exceeds its advertised size.');
      destination.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== length) throw new Error('Incomplete replay block.');
    return destination;
  } finally {
    await stream.cancel();
    stream.releaseLock();
  }
}

export async function decodeReplayPage(endpoint: string, page: ReplayPage, signal: AbortSignal): Promise<BotFrame[]> {
  const { artifact } = page;
  validateReplayPage(artifact);
  // Construct the same-origin route from the current game and the page number.
  const url = endpoint + '/pages/' + page.pageNumber + '?sha256=' + artifact.sha256;
  const bytes = await blockBytes(url, artifact.bytes, signal);
  signal.throwIfAborted();
  const worker = new Worker(new URL('./botReplay.worker.ts', import.meta.url), { type: 'module' });
  let abort: (() => void) | undefined;
  try {
    return await new Promise<BotFrame[]>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<{ events: BotFrame[] } | { error: string }>) => {
        if ('events' in data) resolve(data.events);
        else reject(new Error(data.error));
      };
      worker.onerror = () => reject(new Error('The replay decoder failed.'));
      worker.postMessage({ artifact, bytes }, [bytes.buffer]);
    });
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}
