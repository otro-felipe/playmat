import { Swords } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import { ArchetypeMark } from '../ui/Archetype';
import { botChallengeUrl, type Entry } from './botTournamentApi';
import { archetypeLabel, archetypeMarkName, archetypeTint } from './botStats';
import styles from './BotTournaments.module.css';

type Bot = Pick<Entry, 'name' | 'archetype'>;

/** A bot's emblem and name, with its archetype underneath when the name does not already say it. */
export function BotIdentity({ bot, size = 'sm' }: { bot: Bot; size?: 'sm' | 'md' | 'lg' }) {
  const archetype = archetypeLabel(bot.archetype);
  return <span className={styles.botIdentity} data-scale={size}>
    <ArchetypeMark name={archetypeMarkName(bot.archetype)} size={size} />
    <span><strong>{bot.name}</strong>{archetype !== bot.name && <small>{archetype}</small>}</span>
  </span>;
}

/** Plays the bot's frozen final version, drawn in its archetype's colors. */
export function ChallengeLink({ bot, versionId, size = 'md' }: { bot: Bot & { botId: string }; versionId: string; size?: 'md' | 'lg' }) {
  const t = useT();
  return <Link className={styles.challenge} data-size={size} style={archetypeTint(bot.archetype)} to={botChallengeUrl(bot.botId, versionId)}>
    <Swords aria-hidden="true" size={size === 'lg' ? 20 : 17} />
    <span>{t('botChallenge.title', { name: bot.name })}</span>
  </Link>;
}
