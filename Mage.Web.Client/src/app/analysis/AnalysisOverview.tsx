import { ArrowLeft, Clapperboard, GitBranch, Star, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useT } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { LineExplanationMarkdown } from '../ui/LineExplanationMarkdown';
import { GameTabs, LoadState } from './AnalysisCommon';
import { cleanReplayPath, knownStatus, pilotLabel, useSeatLabel, useWhen } from './entryPresentation';
import {
  analysisRoutes, authorName, formatWhen, useAnalysis, useAnalysisStaffActions, useMatchAnalyses, useStaffViewer,
  type Analysis, type AnalysisCard, type AnalysisCoverage, type AnalysisFork, type ForkConclusions,
} from './analysisApi';
import styles from './Analysis.module.css';

const newestFirst = (a: AnalysisCard, b: AnalysisCard) =>
  Number(b.featured) - Number(a.featured) || (formatWhen(b.updatedAt)?.getTime() ?? 0) - (formatWhen(a.updatedAt)?.getTime() ?? 0);

function Coverage({ coverage }: { coverage: readonly AnalysisCoverage[] }) {
  const t = useT();
  if (!coverage.length) return null;
  return (
    <ul className={styles.coverage} aria-label={t('analysis.coverage')}>
      {[...coverage].sort((a, b) => a.gameNumber - b.gameNumber).map((game) => (
        <li key={game.gameId} data-complete={game.complete || undefined}>
          {t(game.complete ? 'analysis.coverageComplete' : 'analysis.coveragePartial', { number: game.gameNumber, count: game.entries })}
        </li>
      ))}
    </ul>
  );
}

function Byline({ author, model, updatedAt, revision }: Pick<AnalysisCard, 'author' | 'model' | 'updatedAt' | 'revision'>) {
  const t = useT();
  const when = useWhen();
  return (
    <p className={styles.byline}>
      {[t('analysis.by', { author: author.username }), model && t('analysis.model', { model }), when(updatedAt),
        t('analysis.revision', { revision })].filter(Boolean).join(' · ')}
    </p>
  );
}

/** /matches/:matchId/analyses: every analysis of a series, the featured one first. */
export function MatchAnalysesScreen() {
  const { matchId = '' } = useParams();
  const t = useT();
  const query = useMatchAnalyses(matchId);
  const analyses = [...query.data?.analyses ?? []].sort(newestFirst);
  if (analyses.length === 1) return <Navigate replace to={analysisRoutes.overview(analyses[0].id)} />;
  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <nav className={styles.nav} aria-label={t('analysis.navigation')}>
          <Link to="/history"><ArrowLeft size={17} aria-hidden="true" />{t('analysis.backHistory')}</Link>
        </nav>
        <header className={styles.hero}>
          <p className={styles.kicker}>{t('analysis.kicker')}</p>
          <h1>{t('analysis.listTitle')}</h1>
        </header>
        {query.data ? (
          analyses.length ? (
            <ul className={styles.cards}>
              {analyses.map((card) => (
                <li key={card.id} className={styles.card}>
                  <h2>
                    <Link to={analysisRoutes.overview(card.id)}>{card.title || t('analysis.untitled')}</Link>
                    {card.featured && <span className={styles.featured}><Star size={14} fill="currentColor" aria-hidden="true" />{t('analysis.featured')}</span>}
                  </h2>
                  <Byline {...card} />
                  <Coverage coverage={card.coverage} />
                </li>
              ))}
            </ul>
          ) : <p className={styles.muted}>{t('analysis.none')}</p>
        ) : <LoadState pending={query.isPending} error={query.error} />}
      </div>
    </main>
  );
}

function conclusionTexts(conclusions: ForkConclusions | undefined, forks: readonly AnalysisFork[]): { text: string; fork?: AnalysisFork }[] {
  if (!conclusions) return [];
  if (typeof conclusions === 'string') return conclusions.trim() ? [{ text: conclusions }] : [];
  return conclusions.flatMap((item) => {
    if (typeof item === 'string') return item.trim() ? [{ text: item }] : [];
    const text = item.text ?? item.conclusion ?? '';
    return text.trim() ? [{ text, fork: forks.find((fork) => fork.id === item.forkId) }] : [];
  });
}

/** /analyses/:analysisId: the series overview. */
export function AnalysisOverviewScreen() {
  const { analysisId = '' } = useParams();
  const query = useAnalysis(analysisId);
  const t = useT();
  if (!query.data) {
    return <main className={styles.page}><div className={styles.container}>
      <nav className={styles.nav} aria-label={t('analysis.navigation')}><Link to="/history"><ArrowLeft size={17} aria-hidden="true" />{t('analysis.backHistory')}</Link></nav>
      <LoadState pending={query.isPending} error={query.error} />
    </div></main>;
  }
  return <Overview analysis={query.data} />;
}

export function BackLink({ analysis }: { analysis: Analysis }) {
  const t = useT();
  const cup = analysis.match.tournament;
  return cup
    ? <Link to={`/tournaments/${encodeURIComponent(cup.id)}`}><ArrowLeft size={17} aria-hidden="true" />{t('analysis.backTournament', { name: cup.name })}</Link>
    : <Link to={analysisRoutes.list(analysis.matchId)}><ArrowLeft size={17} aria-hidden="true" />{t('analysis.backList')}</Link>;
}

export function Overview({ analysis }: { analysis: Analysis }) {
  const t = useT();
  const seat = useSeatLabel(analysis);
  const staff = useStaffViewer();
  const games = [...analysis.games].sort((a, b) => a.gameNumber - b.gameNumber);
  const coverage = analysis.coverage ?? games.map((game) => ({
    gameId: game.gameId, gameNumber: game.gameNumber, entries: game.entries.length, complete: game.entries.length > 0,
  }));
  const gameNumber = (gameId: string) => games.find((game) => game.gameId === gameId)?.gameNumber;
  const conclusions = conclusionTexts(analysis.overview?.forkConclusions, analysis.forks);
  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <nav className={styles.nav} aria-label={t('analysis.navigation')}><BackLink analysis={analysis} /></nav>
        <header className={styles.hero}>
          <p className={styles.kicker}>
            {[t('analysis.kicker'), analysis.match.format, analysis.match.bestOf ? t('analysis.bestOf', { count: analysis.match.bestOf }) : '']
              .filter(Boolean).join(' · ')}
          </p>
          <h1>
            {analysis.title || t('analysis.untitled')}
            {analysis.featured && <span className={styles.featured}><Star size={14} fill="currentColor" aria-hidden="true" />{t('analysis.featured')}</span>}
          </h1>
          <Byline {...analysis} />
          {staff && <StaffControls analysis={analysis} />}
        </header>
        <GameTabs analysis={analysis} />

        <section className={styles.section} aria-labelledby="analysis-players">
          <h2 id="analysis-players">{t('analysis.players')}</h2>
          <div className={styles.players}>
            {analysis.match.players.map((player) => {
              const overview = analysis.overview?.players?.find((item) => item.seatKey === player.seatKey);
              const moments = overview?.keyMoments ?? [];
              return (
                <article key={player.seatKey} className={styles.player}>
                  <header>
                    <h3>{seat(player.seatKey)}</h3>
                    <strong className={styles.wins} aria-label={t('analysis.winsLabel', { count: player.wins })}>{player.wins}</strong>
                  </header>
                  {(player.deckName || player.archetype) && <p className={styles.muted}>{[player.archetype, player.deckName].filter(Boolean).join(' · ')}</p>}
                  {overview?.grade && <p className={styles.grade}><span>{t('analysis.grade')}</span><strong>{overview.grade}</strong></p>}
                  {overview?.summary && <LineExplanationMarkdown text={overview.summary} />}
                  {(['mistake', 'success'] as const).map((kind) => {
                    const items = moments.filter((moment) => moment.kind === kind);
                    return items.length > 0 && (
                      <section key={kind} className={styles.moments}>
                        <h4>{t(kind === 'mistake' ? 'analysis.mistakes' : 'analysis.successes')}</h4>
                        <ul>
                          {items.map((moment) => (
                            <li key={`${moment.gameId}:${moment.cursor}`} data-kind={kind}>
                              <Link to={analysisRoutes.game(analysis.id, moment.gameId, { cursor: moment.cursor })}>
                                {t('analysis.gameTab', { number: gameNumber(moment.gameId) ?? '?' })}
                              </Link>
                              <LineExplanationMarkdown text={moment.text} />
                            </li>
                          ))}
                        </ul>
                      </section>
                    );
                  })}
                </article>
              );
            })}
          </div>
        </section>

        {analysis.overview?.summary && (
          <section className={styles.section} aria-labelledby="analysis-summary">
            <h2 id="analysis-summary">{t('analysis.summary')}</h2>
            <LineExplanationMarkdown text={analysis.overview.summary} />
          </section>
        )}

        <section className={styles.section} aria-labelledby="analysis-games">
          <h2 id="analysis-games">{t('analysis.games')}</h2>
          <Coverage coverage={coverage} />
          <ol className={styles.gameList}>
            {games.map((game) => (
              <li key={game.gameId} className={styles.gameCard}>
                <header>
                  <h3><Link to={analysisRoutes.game(analysis.id, game.gameId)}>{t('analysis.gameTab', { number: game.gameNumber })}</Link></h3>
                  <span className={styles.muted}>
                    {[game.winnerSeatKey ? t('analysis.gameWon', { name: seat(game.winnerSeatKey) }) : game.result ?? t('analysis.noResult'),
                      game.turns ? t('analysis.turns', { count: game.turns }) : ''].filter(Boolean).join(' · ')}
                  </span>
                  <Link className={styles.quietLink} to={cleanReplayPath(analysis, game)}>
                    <Clapperboard size={15} aria-hidden="true" />{t('analysis.cleanReplay')}
                  </Link>
                </header>
                {game.turningPoint && (
                  <p className={styles.turningPoint}>
                    <Link to={analysisRoutes.game(analysis.id, game.gameId, { cursor: game.turningPoint.cursor })}>{t('analysis.turningPoint')}</Link>
                    {' '}{game.turningPoint.text}
                  </p>
                )}
                {game.summary && <LineExplanationMarkdown text={game.summary} />}
              </li>
            ))}
          </ol>
        </section>

        {(analysis.forks.length > 0 || conclusions.length > 0) && (
          <section className={styles.section} aria-labelledby="analysis-forks">
            <h2 id="analysis-forks">{t('analysis.forks')}</h2>
            {conclusions.map(({ text, fork }, index) => (
              <div key={index} className={styles.conclusion}>
                {fork && <h3>{fork.title}</h3>}
                <LineExplanationMarkdown text={text} />
              </div>
            ))}
            <ul className={styles.forkList}>
              {analysis.forks.map((fork) => <ForkCard key={fork.id} analysis={analysis} fork={fork} gameNumber={gameNumber(fork.sourceGameId)} />)}
            </ul>
          </section>
        )}

        {!!analysis.history?.length && (
          <section className={styles.section} aria-labelledby="analysis-history">
            <h2 id="analysis-history">{t('analysis.history')}</h2>
            <History analysis={analysis} />
          </section>
        )}
      </div>
    </main>
  );
}

function ForkCard({ analysis, fork, gameNumber }: { analysis: Analysis; fork: AnalysisFork; gameNumber?: number }) {
  const t = useT();
  const seat = useSeatLabel(analysis);
  const parent = fork.sourceForkId ? analysis.forks.find((item) => item.id === fork.sourceForkId) : undefined;
  return (
    <li className={styles.forkCard}>
      <h3>
        <GitBranch size={16} aria-hidden="true" />
        <Link to={analysisRoutes.game(analysis.id, fork.sourceGameId, { fork: fork.id })}>{fork.title || t('analysis.untitledFork')}</Link>
        <span className={styles.status}>{t(`analysis.forkStatus.${knownStatus(fork.status)}`)}</span>
      </h3>
      <p className={styles.muted}>
        {parent ? t('analysis.forkOfFork', { title: parent.title, cursor: fork.sourceCursor })
          : t('analysis.forkFrom', { number: gameNumber ?? '?', cursor: fork.sourceCursor })}
        {' · '}{fork.seats.map((item) => `${seat(item.seatKey) || item.name}: ${pilotLabel(t, item.pilot)}`).join(' · ')}
      </p>
      {fork.hypothesis && <div><h4>{t('analysis.hypothesis')}</h4><LineExplanationMarkdown text={fork.hypothesis} /></div>}
      {fork.result && <p>{fork.result.winnerSeatKey ? t('analysis.gameWon', { name: seat(fork.result.winnerSeatKey) }) : null}{fork.result.summary ? ` ${fork.result.summary}` : ''}</p>}
      {fork.conclusion && <div><h4>{t('analysis.conclusion')}</h4><LineExplanationMarkdown text={fork.conclusion} /></div>}
    </li>
  );
}

function History({ analysis }: { analysis: Analysis }) {
  const t = useT();
  const when = useWhen();
  const history = [...analysis.history ?? []].sort((a, b) => b.revision - a.revision);
  return (
    <ol className={styles.history}>
      {history.map((item) => (
        <li key={item.revision}>
          <strong>{t('analysis.revision', { revision: item.revision })}</strong>
          <span className={styles.muted}>{[when(item.at), authorName(item.author), item.model, item.tool].filter(Boolean).join(' · ')}</span>
          {item.summary && <span>{item.summary}</span>}
        </li>
      ))}
    </ol>
  );
}

function StaffControls({ analysis }: { analysis: Analysis }) {
  const t = useT();
  const navigate = useNavigate();
  const { featured, remove } = useAnalysisStaffActions(analysis.id, analysis.matchId);
  const [confirming, setConfirming] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const failed = featured.isError || remove.isError;
  return (
    <div className={styles.staff} role="group" aria-label={t('analysis.staff')} aria-describedby={failed ? errorId : undefined}>
      <Button size="sm" icon={<Star size={15} />} aria-pressed={analysis.featured} busy={featured.isPending}
        onClick={() => featured.mutate(!analysis.featured)}>
        {t(analysis.featured ? 'analysis.unfeature' : 'analysis.feature')}
      </Button>
      <Button ref={opener} size="sm" variant="danger" icon={<Trash2 size={15} />} onClick={() => setConfirming(true)}>{t('analysis.delete')}</Button>
      {failed && <p id={errorId} role="alert" className={styles.error}>{t('analysis.staffError')}</p>}
      <Dialog open={confirming} onOpenChange={setConfirming} returnFocusRef={opener} title={t('analysis.deleteTitle')}
        footer={<>
          <Button variant="quiet" onClick={() => setConfirming(false)}>{t('analysis.cancel')}</Button>
          <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate(undefined, {
            onSuccess: () => { setConfirming(false); navigate(analysisRoutes.list(analysis.matchId), { replace: true }); },
          })}>{t('analysis.deleteConfirm')}</Button>
        </>}>
        <p>{t('analysis.deleteBody', { title: analysis.title })}</p>
      </Dialog>
    </div>
  );
}
