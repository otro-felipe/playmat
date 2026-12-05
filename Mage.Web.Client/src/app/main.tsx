import { lazy, StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import * as Tooltip from '@radix-ui/react-tooltip';
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation, useNavigate } from 'react-router-dom';
import './styles/base.css';
import { installGlobalErrorHandlers, setReporter } from '../core/telemetry/reporter';
import { serverReporter } from '../core/telemetry/serverReporter';
import { api, rpc } from './connection';
import { AppShell } from './AppShell';
import { i18nReady } from './i18n';
import { queryClient } from './queries';
import { ImportRoute } from './decks/import/ImportRoute';
import { HomeScreen } from './screens/HomeScreen';
import { LoginScreen } from './screens/LoginScreen';
import { tournamentPlaySeat } from './tournaments/tournamentPlaySeat';
import { PRIVATE_PLAYTESTING } from './playtesting';
import { PrivateSession } from './PrivateSession';
import { PublicLanding } from './publicSite/PublicLanding';
import { RequestDialog } from './RequestDialog';
import { RouteError } from './screens/RouteError';
import { useEvents } from './stores/events';
import { useGames } from './stores/games';
import { usePlay } from './stores/play';
import { useSession } from './stores/session';
import './stores/lobby';
import './stores/settings';
import './stores/social';
import './stores/toasts';
import './career/progressionEvents';
import { NATIVE_APP } from './brand';
import { imageResolver } from '../core/images/useCardImage';

const TournamentPlayTab = lazy(() => import('./tournaments/TournamentPlayTab').then(m => ({default:m.TournamentPlayTab})));

/** Screens that need a signed-in player; also opens games when the server starts them. */
function SignedIn() {
  const phase = useSession((state) => state.phase);
  const username = useSession((state) => state.userName);
  const navigate = useNavigate();
  const latestGameId = useGames((state) => state.latestGameId);
  const location = useLocation();

  useEffect(() => {
    if (!latestGameId) return;
    usePlay.setState({ phase: 'idle', tableId: null });
    navigate(`/game/${latestGameId}`);
  }, [latestGameId, navigate]);

  // drafts, deck building and tournaments move the player along as the server advances them
  const redirect = useEvents((state) => state.redirect);
  useEffect(() => {
    if (!redirect) return;
    useEvents.getState().clearRedirect();
    navigate(redirect);
  }, [redirect, navigate]);

  // come back here after signing in
  if (phase !== 'signedIn') return PRIVATE_PLAYTESTING ? <PrivateSession anonymousHome={<PublicLanding />} /> : <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />;
  return (
    <>
      {PRIVATE_PLAYTESTING && tournamentPlaySeat() && <Suspense fallback={null}><TournamentPlayTab username={username} /></Suspense>}
      <Outlet />
      <RequestDialog />
    </>
  );
}

// deck sync loads with the first sign-in: servers with accounts keep each account's decks; and the look opponents see
useSession.subscribe((state) => {
  if (state.phase === 'signedIn') {
    void import('./stores/deckSync');
    void import('./support/lookSync');
  }
});

// uncaught errors and unhandled rejections are reported (to the console by default) and kept for debugging
installGlobalErrorHandlers();
// and sent to the game server too, while connected (the admin console lists them)
setReporter(serverReporter(
  (payload) => (rpc.getStatus() === 'open' ? api.clientReportError(payload) : Promise.resolve(false)),
  { path: () => window.location.pathname, userAgent: navigator.userAgent, appVersion: import.meta.env.VITE_APP_VERSION },
));

// installable app with an offline shell; the dev server has no service worker, and the Android app ships its shell
if (import.meta.env.PROD && !NATIVE_APP && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void import('./pwa').then((m) => m.registerServiceWorker()));
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginScreen /> },
  ...(PRIVATE_PLAYTESTING ? [
    // These cookie-authenticated views never claim an engine seat or redirect the organizer's tab into a game.
    { path: '/statistics', lazy: () => import('./statistics/PublicStatistics').then(m => ({ Component: m.PublicStatistics })) },
    { path: '/staff', lazy: () => import('./staff/PlatformAdmin').then(m => ({ Component: m.PlatformAdmin })) },
    { path: '/tournaments/:id/statistics', lazy: () => import('./statistics/PublicStatistics').then(m => ({ Component: m.PublicStatistics })) },
    { path: '/tournaments', lazy: () => import('./tournaments/TournamentScreen').then(m => ({ Component: m.TournamentsScreen })) },
    { path: '/tournaments/bots', lazy: () => import('./botTournaments/BotTournaments').then(m => ({ Component: m.BotTournamentsScreen })) },
    { path: '/tournaments/bots/play/:botId', lazy: () => import('./botTournaments/BotChallenge').then(m => ({ Component: m.BotChallengeScreen })) },
    { path: '/tournaments/bots/:id', lazy: () => import('./botTournaments/BotTournaments').then(m => ({ Component: m.BotTournamentScreen })) },
    { path: '/tournaments/bots/:id/replay/:gameId', lazy: () => import('./botTournaments/BotTournamentReplay').then(m => ({ Component: m.BotTournamentReplayScreen })) },
    { path: '/tournaments/owners/:alias', lazy: () => import('./tournaments/TournamentScreen').then(m => ({ Component: m.TournamentOwnerScreen })) },
    { path: '/tournaments/:id', lazy: () => import('./tournaments/TournamentScreen').then(m => ({ Component: m.TournamentScreen })) },
    { path: '/tournaments/:id/play', lazy: () => import('./tournaments/TournamentPlayTab').then(m => ({Component:m.TournamentSeatLauncher})) },
    { path: '/tournaments/:id/admin', lazy: () => import('./tournaments/TournamentScreen').then(m => ({ Component: () => <m.TournamentScreen admin /> })) },
    { path: '/tournaments/:id/pairings/:pairingId/watch', lazy: () => import('./tournaments/TournamentBroadcast').then(m => ({ Component: m.TournamentWatch })) },
    { path: '/tournaments/:id/pairings/:pairingId/replay', lazy: () => import('./tournaments/TournamentBroadcast').then(m => ({ Component: m.TournamentReplay })) },
    { path: '/join/mcp/:tableId', lazy: () => import('./screens/ExternalMcpInviteScreen').then((m) => ({ Component: m.ExternalMcpInviteScreen })) },
    { path: '/watch/:token', lazy: () => import('./spectator/SpectatorScreen').then((m) => ({ Component: m.SpectatorScreen })) },
    // staff analyses (Análisis) are public wherever the match's replay is; Explorar is staff only
    { path: '/matches/:matchId/analyses', lazy: () => import('./analysis/AnalysisOverview').then((m) => ({ Component: m.MatchAnalysesScreen })) },
    { path: '/analyses/:analysisId', lazy: () => import('./analysis/AnalysisOverview').then((m) => ({ Component: m.AnalysisOverviewScreen })) },
    { path: '/analyses/:analysisId/games/:gameId', lazy: () => import('./analysis/AnalysisGameScreen').then((m) => ({ Component: m.AnalysisGameScreen })) },
    { path: '/explore', lazy: () => import('./analysis/ExploreScreen').then((m) => ({ Component: m.ExploreScreen })) },
    { path: '/register', lazy: () => import('./publicSite/SignupScreen').then((m) => ({ Component: m.SignupScreen })) },
    { path: '/register/complete', lazy: () => import('./publicSite/SignupScreen').then((m) => ({ Component: m.SignupCompletionScreen })) },
  ] : []),
  // an invite link to a contributors-only server: registration with the invite filled in
  { path: '/join', element: <LoginScreen /> },
  // back from Sign in with GitHub
  { path: '/auth/github', element: <LoginScreen /> },
  // back from Sign in with the identity provider (OpenID Connect)
  { path: '/auth/oidc', element: <LoginScreen /> },
  // credits and legal notices, readable before signing in
  { path: '/about', lazy: () => import('./screens/AboutScreen').then((m) => ({ Component: m.AboutScreen })) },
  { path: '/privacy', lazy: () => import('./screens/LegalScreen').then((m) => ({ Component: m.PrivacyScreen })) },
  { path: '/terms', lazy: () => import('./screens/LegalScreen').then((m) => ({ Component: m.TermsScreen })) },
  // the month's server costs and supporting them, readable before signing in
  { path: '/support', lazy: () => import('./support/SupportScreen').then((m) => ({ Component: m.SupportScreen })) },
  { path: '/admin', lazy: () => import('./admin/AdminScreen').then((m) => ({ Component: m.AdminScreen })) },
  // dev builds only: every signature effect on a mock table (#226)
  ...(import.meta.env.DEV ? [{ path: '/dev/vfx', lazy: () => import('./dev/VfxGallery').then((m) => ({ Component: m.VfxGallery })) }] : []),
  {
    element: <SignedIn />,
    errorElement: <RouteError />,
    children: [
      // the heavier screens load when first opened
      { path: '/game/:gameId', lazy: () => import('./screens/GameScreen').then((m) => ({ Component: m.GameScreen })) },
      { path: '/draft/:draftId', lazy: () => import('./events/DraftScreen').then((m) => ({ Component: m.DraftScreen })) },
      { path: '/build/:tableId', lazy: () => import('./events/BuildScreen').then((m) => ({ Component: m.BuildScreen })) },
      { path: '/review/:gameId', lazy: () => import('./review/ReviewScreen').then((m) => ({ Component: m.ReviewScreen })) },
      { path: '/replay/:gameId', lazy: () => import('./replay/ReplayScreen').then((m) => ({ Component: m.ReplayScreen })) },
      {
        element: <AppShell />,
        errorElement: <RouteError />,
        children: [
          { path: '/', element: <HomeScreen /> },
          { path: '/decks', lazy: () => import('./screens/DecksScreen').then((m) => ({ Component: m.DecksScreen })) },
          { path: '/import', element: <ImportRoute /> },
          { path: '/decks/:deckId', lazy: () => import('./decks/DeckBuilderScreen').then((m) => ({ Component: m.DeckBuilderScreen })) },
          { path: '/events', lazy: () => import('./screens/EventsScreen').then((m) => ({ Component: m.EventsScreen })) },
          { path: '/event/:tournamentId', lazy: () => import('./events/EventScreen').then((m) => ({ Component: m.EventScreen })) },
          { path: '/tables', lazy: () => import('./screens/TablesScreen').then((m) => ({ Component: m.TablesScreen })) },
          // an invite link; signing in first comes back here
          { path: '/join/:tableId', lazy: () => import('./screens/JoinScreen').then((m) => ({ Component: m.JoinScreen })) },
          { path: '/recover', lazy: () => import('./screens/RecoveryScreen').then((m) => ({ Component: m.RecoveryScreen })) },
          { path: '/recover/:matchId', lazy: () => import('./screens/RecoveryScreen').then((m) => ({ Component: m.RecoveryScreen })) },
          // Career: opt-in single player with its own collection, offered by servers with accounts
          // Career: opt-in single player with its own collection, offered by servers with accounts. Its screens share one
          // full-bleed shell (the scene, the HUD, menu navigation, the music), so the app's own header steps aside
          {
            path: '/career',
            lazy: () => import('./career/CareerShell').then((m) => ({ Component: m.CareerShell })),
            children: [
              { index: true, lazy: () => import('./career/CareerScreen').then((m) => ({ Component: m.CareerScreen })) },
              { path: 'opponents', lazy: () => import('./career/CareerOpponentsScreen').then((m) => ({ Component: m.CareerOpponentsScreen })) },
              { path: 'deck', lazy: () => import('./career/CareerDeckScreen').then((m) => ({ Component: m.CareerDeckScreen })) },
              { path: 'collection', lazy: () => import('./career/CareerCollectionScreen').then((m) => ({ Component: m.CareerCollectionScreen })) },
              { path: 'shop', lazy: () => import('./career/CareerShopScreen').then((m) => ({ Component: m.CareerShopScreen })) },
              { path: 'capsules', lazy: () => import('./career/capsules/CapsuleShopScreen').then((m) => ({ Component: m.CapsuleShopScreen })) },
              { path: 'capsules/:machine', lazy: () => import('./career/capsules/CapsuleShopScreen').then((m) => ({ Component: m.CapsuleShopScreen })) },
              { path: 'progress', lazy: () => import('./career/CareerProgressScreen').then((m) => ({ Component: m.CareerProgressScreen })) },
              { path: 'rewards', lazy: () => import('./career/CareerResultsScreen').then((m) => ({ Component: m.CareerRewardsScreen })) },
              // Career modes (M9): campaign, puzzles, gauntlet, sealed and draft, the weekly challenge; each screen lazy on its own
              // the format schools (M11): the academy's hall, and each school's campaign
              { path: 'academy', lazy: () => import('./career/CareerAcademyScreen').then((m) => ({ Component: m.CareerAcademyScreen })) },
              { path: 'academy/:school', lazy: () => import('./career/CareerAcademyScreen').then((m) => ({ Component: m.CareerAcademyScreen })) },
              { path: ':mode', lazy: () => import('./career/CareerModesRoute').then((m) => ({ Component: m.CareerModesRoute })) },
            ],
          },
          { path: '/train', lazy: () => import('./train/TrainScreen').then((m) => ({ Component: m.TrainScreen })) },
          { path: '/train/:tool', lazy: () => import('./train/TrainScreen').then((m) => ({ Component: m.TrainScreen })) },
          { path: '/history', lazy: () => import('./history/HistoryScreen').then((m) => ({ Component: m.HistoryScreen })) },
          ...(PRIVATE_PLAYTESTING ? [{ path: '/history/analysis', lazy: () => import('./history/DeckAnalysisScreen').then((m) => ({ Component: m.DeckAnalysisScreen })) }] : []),
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);

/** How long the first paint waits for the stored picture links; past it, cards learn their pictures as they arrive. */
const PICTURE_LINKS_WAIT_MS = 400;
const pictureLinks = Promise.race([imageResolver().ready, new Promise<void>((resolve) => setTimeout(resolve, PICTURE_LINKS_WAIT_MS))]);

// a Spanish (or other non-English) player's catalog loads first, so the first paint is already in their language; and
// the picture links stored on this device, so a card already seen shows its picture on the first frame, not a blank
void Promise.all([i18nReady, pictureLinks, PRIVATE_PLAYTESTING ? import('./stores/deckSync') : Promise.resolve()]).then(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={300}>
        <RouterProvider router={router} />
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
));
