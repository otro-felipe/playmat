import { createHash } from 'node:crypto'
import { ProductError } from './decks.mjs'
import { clientKey, createConcurrencyLimit } from './limits.mjs'
import { invalid, notFound, object, requirePilotActor, unavailable } from './bot-tournaments-model.mjs'
import { requireLocalUploader } from './bot-tournaments-local.mjs'
import { importBytes, replayBatchEntries, replayBatchSize, replayUploadBytes } from './bot-tournaments-local-model.mjs'

const path = '/api/playtesting/'
const bytesForVersion = 220 * 1024

export function createBotTournamentRoutes({service,local,resolveActor,body,send,readPage,signPage,validateWork}) {
  const signedManifestSlots = createConcurrencyLimit(6,2)
  const localUploadSlots = createConcurrencyLimit(3,1)

  async function httpsDownload(key) {
    try {
      const target = new URL(await signPage(key))
      return target.protocol==='https:' ? target.href : null
    } catch {
      return null
    }
  }
  async function input(req,limit=4096) {
    const value = await body(req,'optional-json',limit)
    if (!object(value)) throw invalid('Provide a JSON object')
    return value
  }

  async function botRoute(req,res,actor,segments) {
    const {method}=req
    const [id,op]=segments
    requirePilotActor(actor,'library')
    if (!id && method==='GET') return send(res,200,await service.listBots(actor))
    if (!id && method==='POST') return send(res,201,await service.createBot(actor,await input(req)))
    if (id && !op && method==='GET') return send(res,200,await service.getBot(actor,id))
    if (id && op==='versions' && segments.length===2 && method==='POST') {
      const version = await input(req,bytesForVersion)
      const release = validateWork?.(actor.accountId)
      if (validateWork && !release) {
        res.setHeader('Retry-After','2')
        throw new ProductError(429,'Too many bot validations. Try again shortly.')
      }
      try { return send(res,201,await service.publishVersion(actor,id,version)) } finally { release?.() }
    }
    throw notFound('Bot operation')
  }

  async function replayPage(res,tournamentId,gameId,actor,number,query,download=false,localTournament=false) {
    const sha = query.get('sha256')
    const page = localTournament
      ? await local.getGamePage(tournamentId,gameId,Number(number),sha)
      : await service.getGamePage(tournamentId,gameId,actor,Number(number),sha)
    if (download && signPage && !page.range) {
      const target=await httpsDownload(page.objectKey)
      if (!target) throw unavailable()
      return res.writeHead(302,{Location:target,'Referrer-Policy':'no-referrer'}).end()
    }
    if (!readPage) throw unavailable()
    let bytes
    try { bytes=await readPage(page.objectKey,page.range) } catch { throw unavailable() }
    const {sha256}=page.artifact
    if (!Buffer.isBuffer(bytes) || bytes.length!==page.artifact.bytes || createHash('sha256').update(bytes).digest('hex')!==sha256) throw unavailable()
    res.writeHead(200,{
      'Content-Type':page.artifact.encoding==='gzip'?'application/gzip':'application/zstd',
      'Content-Length':bytes.length,
      ...(query.get('sha256')===sha256 && {'Cache-Control':'public, max-age=31536000, immutable'}),
      ETag:`"${sha256}"`,
    })
    res.end(bytes)
  }

  async function gameManifest(req,res,id,gameId,actor,query) {
    const signing = query.get('includeDownloadUrls')==='1' && signPage
    const release = signing ? signedManifestSlots(clientKey(req)) : undefined
    if (signing) res.setHeader('Cache-Control','no-store')
    try {
      const game = await service.getGame(id,gameId,actor,{signDownload:release ? httpsDownload : undefined})
      return send(res,200,game)
    } finally {
      release?.()
    }
  }

  async function localUpload(res,actor,action) {
    requireLocalUploader(actor)
    const release = localUploadSlots(actor.accountId)
    if (!release) {
      res.setHeader('Retry-After','2')
      throw new ProductError(429,'Too many local tournament uploads. Try again shortly.')
    }
    try { return await action() } finally { release() }
  }

  async function uploadReplayBatch(req,res,actor,tournamentId) {
    const entries = replayBatchEntries(await input(req,replayUploadBytes))
    const replays = []
    // Each game commits independently. A lost response or a later failure can be retried by digest.
    for (const [index,{gameId,replay}] of entries.entries()) {
      try {
        replays.push(await local.attachReplay(actor,tournamentId,gameId,replay))
      } catch (error) {
        if (!(error instanceof ProductError) || error.status===500) throw error
        return send(res,error.status,{error:error.message,failedIndex:index})
      }
    }
    return send(res,200,{replays})
  }

  async function list(actor) {
    const result = await service.listTournaments(actor)
    if (!local) return result
    const imported = await local.listTournaments()
    return {...result,tournaments:[...result.tournaments,...imported]
      .sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,100)}
  }

  async function tournamentRoute(req,res,actor,segments,query) {
    const {method}=req
    const [id,op,target,kind,number,mode]=segments
    if (!id && method==='GET') return send(res,200,await list(actor))
    if (local && id==='import' && segments.length===1 && method==='POST') return localUpload(res,actor,async()=>{
      const imported = await local.importTournament(actor,await input(req,importBytes))
      return send(res,imported.reused?200:201,{...imported,replayBatchSize})
    })
    if (local && op==='replays' && segments.length===2 && method==='POST')
      return localUpload(res,actor,()=>uploadReplayBatch(req,res,actor,id))
    if (local && op==='games' && kind==='replay' && segments.length===4 && method==='POST') return localUpload(res,actor,async()=>{
      return send(res,200,await local.attachReplay(actor,id,target,await input(req,replayUploadBytes)))
    })
    if (!id && method==='POST') {
      requirePilotActor(actor,'tournaments:manage')
      return send(res,201,await service.createTournament(actor,await input(req)))
    }
    const localTournament = id && method==='GET' && local && await local.findTournament(id)
    if (id && !op && method==='GET') return send(res,200,localTournament
      ? await local.getTournament(localTournament,actor) : await service.getTournament(id,actor))
    if (segments.length===2 && method==='POST') {
      if (op==='open') return send(res,200,await service.openTournament(actor,id))
      if (op==='entries') {
        requirePilotActor(actor,'library')
        return send(res,201,await service.enterTournament(actor,id,await input(req)))
      }
    }
    if (op==='rounds' && /^\d+$/.test(target) && method==='GET') {
      if (segments.length===3) {
        const view=query.get('view') ?? undefined
        const botId=query.get('botId') ?? undefined
        const round = localTournament
          ? await local.getRound(localTournament,Number(target),{view,botId})
          : await service.getRound(id,Number(target),actor,{view,botId})
        return send(res,200,round)
      }
      if (segments.length===4 && kind==='games') {
        const after=query.get('after')
        const limit=query.has('limit')?Number(query.get('limit')):undefined
        const botId=query.get('botId') ?? undefined
        const opponentBotId=query.get('opponentBotId') ?? undefined
        const games = localTournament
          ? await local.getRoundGames(localTournament,Number(target),{after,limit,botId,opponentBotId})
          : await service.getRoundGames(id,Number(target),actor,{after,limit,botId,opponentBotId})
        return send(res,200,games)
      }
      if (localTournament && segments.length===4 && kind==='card-winrates') {
        return send(res,200,await local.getCardWinrates(localTournament,Number(target),{
          botId:query.get('botId')??undefined,opponentBotId:query.get('opponentBotId')??undefined,
          after:query.get('after'),limit:query.has('limit')?Number(query.get('limit')):undefined,
          exposure:query.get('exposure')??undefined,
        }))
      }
    }
    if (op==='games' && method==='GET') {
      if (segments.length===3) return localTournament
        ? send(res,200,await local.getGame(localTournament,target))
        : gameManifest(req,res,id,target,actor,query)
      if (kind==='reproduction' && segments.length===4) return send(res,200,await service.getGameReproduction(id,target,actor))
      if (kind==='pages' && /^\d+$/.test(number)) {
        if (segments.length===5) return replayPage(res,id,target,actor,number,query,false,localTournament)
        if (segments.length===6 && mode==='download') return replayPage(res,id,target,actor,number,query,true,localTournament)
      }
    }
    throw notFound('Tournament operation')
  }

  async function route(req,res,url) {
    if (!url.pathname.startsWith(path)) return false
    const [family,...segments]=url.pathname.slice(path.length).split('/')
    if (!['bot-tournaments','ruleset-bots'].includes(family)) return false
    if (!['GET','POST'].includes(req.method)) throw new ProductError(405,'Use GET or POST')
    if (segments.some(segment=>!segment)) throw notFound('Operation')
    const actor=await resolveActor(req)
    if (family==='ruleset-bots') await botRoute(req,res,actor,segments)
    else await tournamentRoute(req,res,actor,segments,url.searchParams)
    return true
  }
  return {route}
}
