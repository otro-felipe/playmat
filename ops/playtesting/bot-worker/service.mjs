import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { collectReplay } from './replay.mjs'
import { basePolicy, engineResponses, runSeries } from './runner.mjs'

const leaseSeconds = 90
const heartbeatMs = 15_000
const pollMs = 2000

export async function playTournamentJob(job, { service, store, engineRevision, signal,
  engine = engineResponses, renewEveryMs = heartbeatMs }) {
  const { jobId, tournamentId, roundNumber, leaseToken, bots } = job
  const controller = new AbortController()
  const jobSignal = AbortSignal.any([signal, controller.signal])
  let heartbeat
  const timer = setInterval(() => {
    heartbeat ??= service.renewBotTournamentJob(jobId, leaseToken, leaseSeconds).then(ok => {
      if (!ok) controller.abort(new Error('Simulation lease lost'))
    }).catch(() => controller.abort(new Error('Simulation lease could not be verified')))
      .finally(() => { heartbeat = undefined })
  }, renewEveryMs)
  try {
    if (job.engineRevision !== engineRevision) {
      await service.failBotTournamentJob(jobId, leaseToken, 'engine_revision_mismatch')
      return
    }
    return await runSeries(job, {
      signal: jobSignal,
      adapter: async ({ gameNumber, request }) => {
        const gameId = `${jobId}-g${gameNumber}`
        const records = engine([{
          ...request, native_replay_stream: true, native_replay_live: true, trace: true, native_replay_id: gameId,
          native_replay_names: bots.map(bot => bot.name),
        }], { signal: jobSignal, timeout: 180_000 })
        const { result, summary } = await collectReplay(records, {
          bots,
          async savePage(pageNumber, metadata, bytes) {
            jobSignal.throwIfAborted()
            const key = `bot-tournaments/${tournamentId}/${roundNumber}/${jobId}/${gameNumber}/${pageNumber}-${metadata.sha256}.zst`
            await store.put(key, bytes, metadata.sha256, bytes.length, { contentType: 'application/zstd', contentEncoding: null })
            jobSignal.throwIfAborted()
            await service.publishBotTournamentPage(jobId, leaseToken, { gameNumber, pageNumber, artifact: { ...metadata, key } })
          },
        })
        return {
          result: {
            status: result.status, winner: result.winner, turns: result.turns, seen: result.seen,
            hands: result.hands, profiles: result.profiles, decisionCount: summary.decisionCount,
          },
          artifact: {
            version: 1, encoding: 'zstd', gameId, basePolicy, engineRevision,
            format: 'Pioneer', botIds: bots.map(bot => bot.id), versionIds: bots.map(bot => bot.versionId), ...summary,
          },
        }
      },
      checkpoint: async game => {
        jobSignal.throwIfAborted()
        await service.checkpointBotTournamentGame(jobId, leaseToken, game)
      },
    })
  } catch (error) {
    if (!signal.aborted && !controller.signal.aborted && error?.code !== 'BOT_SIM_LEASE_LOST') {
      const reason = ['game_limit', 'turn_limit', 'engine_error'].includes(error?.code) ? error.code : 'engine_or_artifact_failure'
      await service.failBotTournamentJob(jobId, leaseToken, reason)
    }
    throw error
  } finally {
    clearInterval(timer)
    await heartbeat
  }
}

export function startTournamentWorkers({ service, store, engineRevision, concurrency, signal, logger = console }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8 || !engineRevision || engineRevision === 'unknown')
    throw new Error('Invalid tournament worker count or engine revision')
  const slots = Array.from({ length: concurrency }, () => ({
    id: randomUUID(), state: 'starting', lastPoll: null,
  }))
  const running = slots.map(async slot => {
    while (!signal.aborted) {
      try {
        await service.tickBotTournaments()
        const job = await service.claimBotTournamentJob(slot.id, leaseSeconds)
        slot.lastPoll = Date.now()
        slot.state = job ? 'running' : 'idle'
        if (job) {
          try {
            await playTournamentJob(job, { service, store, engineRevision, signal })
          } catch {
            if (!signal.aborted) logger.warn('Solving MTG official job interrupted; see tournament status')
          }
          continue
        }
      } catch {
        slot.state = 'waiting'
        if (!signal.aborted) logger.warn('Solving MTG job queue temporarily unavailable')
      }
      await delay(pollMs, undefined, { signal }).catch(() => {})
    }
  })
  return {
    done: Promise.all(running),
    status() {
      const healthy = !signal.aborted && slots.every(slot => slot.state === 'running'
        || (slot.state === 'idle' && Date.now() - slot.lastPoll < 15_000))
      return {
        ok: healthy, engineRevision, workers: concurrency,
        activeJobs: slots.filter(slot => slot.state === 'running').length,
      }
    },
  }
}
