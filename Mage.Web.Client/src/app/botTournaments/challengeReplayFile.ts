import type { GameView } from '../../protocol/generated/views';
import type { BotDecision } from './botTournamentApi';

/** A moment between the visitor's prompts, from the visitor's seat: the board after a change, or a bot decision. */
export type ChallengeStep = { view: GameView; decision?: BotDecision };
/** A moment of the local replay: a step, or the visitor's own answer on the board it was asked on. */
export type ChallengeFrame = ChallengeStep & { human?: { kind: string; choice: string } };
export type ChallengeResult = { status: 'complete' | 'incomplete' | 'ended'; winner: number | null; turns?: number };
export type ChallengeBot = { botId: string; name: string; archetype: string; versionId: string };

/** The replay as a file: every frame with the bot's full decision records, for analysis outside the site. */
export function downloadReplay(bot: ChallengeBot | undefined, result: ChallengeResult, frames: ChallengeFrame[]) {
  const file = { format: 'playmat-bot-challenge-replay', version: 1, exportedAt: new Date().toISOString(),
    bot, result, frames };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `challenge-${(bot?.name ?? 'bot').replace(/[^\w-]+/g, '-').toLowerCase()}-${file.exportedAt.slice(0, 19).replace(/:/g, '')}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
