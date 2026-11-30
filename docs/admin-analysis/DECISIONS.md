# Admin analyses, agent forks and Explorar: product decisions

Decided by Felipe on 2026-11-29. These decisions are binding for the implementation; the technical design lives in
`SPEC.md` next to this file.

## Who and what
- **Admin = staff** (the `/staff` role). Only staff agents create analyses and forks, through internal MCP tools.
  There is no human publishing flow: agents do everything through MCP. No external agents.
- **Visibility**: any match whose replay is public has publicly visible admin analyses (and their forks).
  Analyses are created any time, but for a tournament in progress they become visible only once the tournament ends.
- The existing player-private analysis stays as it is, in parallel. The new feature is called **Análisis**.
- A match (series) can have **any number of analyses**. Each shows author (staff account) and agent model, keeps
  versions (edits create a new version, the history is kept), and one analysis per match can be **featured**.
- Analyses and forks are kept **forever**; only staff can delete them.

## Content of an analysis
- One analysis per **series**; it may be partial (cover some games), but the goal is the whole series.
- Per game: evaluation of **every** decision using the existing assessment taxonomy
  (exceptional, optimal, sound, acceptable, small_loss, decisive_loss, equivalent, insufficient, trivial), the
  available options and the categorised choice. Trivial decisions are collapsed in the UI; the agent may mark
  trivials in bulk. Mulligans and sideboarding between games are evaluated as decisions too.
- Grading uses what the decision-maker knew at the time; the replay may show more (see "Revealed information").
- **Series overview**: result per game, the turning point of each game, 3–5 key mistakes/successes per player, a
  grade per player, and the conclusions drawn from forks.

## Agent forks (stored, part of an analysis)
- Forks live **subordinate to an analysis**; a fork never has its own analysis. Only series are analysed.
- A fork may start at **any** decision point of a game in the series.
- RNG: the fork **inherits the exact engine state, including the RNG state** (option (a): pure counterfactual).
  No reshuffle option.
- Who plays each side is chosen by the creator; default agent vs agent. A human can be invited to sit in a fork
  (practice-like). Pilots get only their own seat's information, in fresh sessions that have not seen the original
  game.
- A fork runs **until its creator stops it**. Forks of forks are allowed (a tree), with no fixed depth.
- Forks **never** count toward statistics, rankings, history, career or deck performance.
- No limit on number of forks (staff only).
- On deploy, live forks are **checkpointed (paused) and resumed** afterwards; the deploy does not wait for them.

## Replay modes
- Two replay modes: the current **clean replay**, and the **analysis replay** with notes and forks.
- Forks are shown inside the same replay as a **lichess-style move tree**: branch markers on the timeline, and the
  evaluation icon/colour of each move inside the same tree.
- The "reveal hands" toggle means: show every piece of information **any** player knows (hands, revealed or
  looked-at top cards, etc.), as a spectator with the union of both players' knowledge.

## Explorar (staff-only local tool)
- A separate view, named **Explorar**, available on any public replay, **staff only**.
- From any point, the staff user sees everything both players see and plays **both seats**; only legal engine
  actions, whole lines allowed, **no state editing**.
- It runs as an **ephemeral server sandbox**: nothing is stored, it is discarded on close, it never counts toward
  anything, and it is simply discarded on deploy. It may share components with the analysis view but is its own
  view.

## Delivery
- Desktop only; no mobile visual testing required.
- Build everything in one pass, orchestrated with subagents; deploy the verified `main` to production.
