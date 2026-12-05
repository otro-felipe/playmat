import { createHash } from 'node:crypto'
import { ProductError } from './decks.mjs'
import { clientKey, createConcurrencyLimit } from './limits.mjs'
import { invalid, notFound, object, requirePilotActor, unavailable } from './bot-tournaments-model.mjs'

const path = '/api/playtesting/'
const bytesForVersion = 220 * 1024

export function createBotTournamentRoutes({service,resolveActor,body,send,readPage,signPage,validateWork}) {
  const signedManifestSlots = createConcurrencyLimit(6,2)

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

  async function replayPage(res,tournamentId,gameId,actor,number,query,download=false) {
    const page=await service.getGamePage(tournamentId,gameId,actor,Number(number),query.get('sha256'))
    if (download && signPage) {
      const target=await httpsDownload(page.objectKey)
      if (!target) throw unavailable()
      return res.writeHead(302,{Location:target,'Referrer-Policy':'no-referrer'}).end()
    }
    if (!readPage) throw unavailable()
    let bytes
    try { bytes=await readPage(page.objectKey) } catch { throw unavailable() }
    const {sha256}=page.artifact
    if (!Buffer.isBuffer(bytes) || bytes.length!==page.artifact.bytes || createHash('sha256').update(bytes).digest('hex')!==sha256) throw unavailable()
    res.writeHead(200,{
      'Content-Type':'application/zstd',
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

  async function tournamentRoute(req,res,actor,segments,query) {
    const {method}=req
    const [id,op,target,kind,number,mode]=segments
    if (!id && method==='GET') return send(res,200,await service.listTournaments(actor))
    if (!id && method==='POST') {
      requirePilotActor(actor,'tournaments:manage')
      return send(res,201,await service.createTournament(actor,await input(req)))
    }
    if (id && !op && method==='GET') return send(res,200,await service.getTournament(id,actor))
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
        return send(res,200,await service.getRound(id,Number(target),actor,{view,botId}))
      }
      if (segments.length===4 && kind==='games') {
        const after=query.get('after')
        const limit=query.has('limit')?Number(query.get('limit')):undefined
        return send(res,200,await service.getRoundGames(id,Number(target),actor,{after,limit}))
      }
    }
    if (op==='games' && method==='GET') {
      if (segments.length===3) return gameManifest(req,res,id,target,actor,query)
      if (kind==='reproduction' && segments.length===4) return send(res,200,await service.getGameReproduction(id,target,actor))
      if (kind==='pages' && /^\d+$/.test(number)) {
        if (segments.length===5) return replayPage(res,id,target,actor,number,query)
        if (segments.length===6 && mode==='download') return replayPage(res,id,target,actor,number,query,true)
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
