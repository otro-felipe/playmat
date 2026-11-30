import { NavLink } from 'react-router-dom';
import { registerMessages, useT } from '../i18n';
import messages from '../i18n/en/analysis';
import replayMessages from '../i18n/en/replay';
import { analysisRoutes, type Analysis } from './analysisApi';
import styles from './Analysis.module.css';

registerMessages(messages);
// seat names and ratings are printed with the replay review's words
registerMessages(replayMessages);

/** Tabs between the series overview and each game of the series. */
export function GameTabs({ analysis }: { analysis: Analysis }) {
  const t = useT();
  return (
    <nav className={styles.gameTabs} aria-label={t('analysis.games')}>
      <NavLink end to={analysisRoutes.overview(analysis.id)}>
        {t('analysis.overview')}
      </NavLink>
      {[...analysis.games].sort((a, b) => a.gameNumber - b.gameNumber).map((game) => (
        <NavLink key={game.gameId} to={analysisRoutes.game(analysis.id, game.gameId)}>
          {t('analysis.gameTab', { number: game.gameNumber })}
        </NavLink>
      ))}
    </nav>
  );
}

export function LoadState({ pending, error }: { pending: boolean; error: unknown }) {
  const t = useT();
  if (pending) return <p role="status" className={styles.muted}>{t('analysis.loading')}</p>;
  const status = (error as { status?: number } | null)?.status;
  return <p role="alert" className={styles.muted}>{t(status === 404 || status === 403 ? 'analysis.missing' : 'analysis.error')}</p>;
}
