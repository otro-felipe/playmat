import { BookOpenText, Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n';
import { analysisEntryPath, analysisRoutes, useStaffViewer, type ExploreStart } from './analysisApi';

/** The Análisis link of a match, shown only when the match has at least one analysis. */
export function AnalysisLink({ matchId, analysisCount, featuredAnalysisId, className, compact = false }: {
  matchId?: string | null;
  analysisCount?: number | null;
  featuredAnalysisId?: string | null;
  className?: string;
  compact?: boolean;
}) {
  const t = useT();
  if (!matchId || !analysisCount || analysisCount <= 0) return null;
  return (
    <Link to={analysisEntryPath(matchId, analysisCount, featuredAnalysisId)} className={className}
      aria-label={t('analysis.entryLabel', { count: analysisCount })} title={t('analysis.entryLabel', { count: analysisCount })}>
      <BookOpenText size={compact ? 14 : 15} aria-hidden="true" />
      <span>{t('analysis.entry')}</span>
    </Link>
  );
}

/** Explorar from a replay's current position; staff only. */
export function ExploreLink({ start, className }: { start: ExploreStart | null; className?: string }) {
  const t = useT();
  const staff = useStaffViewer();
  if (!staff || !start) return null;
  return (
    <Link to={analysisRoutes.explore(start)} className={className} title={t('analysis.exploreHint')}>
      <Compass size={15} aria-hidden="true" />
      <span>{t('analysis.exploreHere')}</span>
    </Link>
  );
}
