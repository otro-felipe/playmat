import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { isUuid } from './decks.mjs'
import { integer, invalid, object, pilotFormat, textValue } from './bot-tournaments-model.mjs'

export const importBytes = 8 * 1024 * 1024
export const replayUploadBytes = 16 * 1024 * 1024
const maxRawPage = 48 * 1024 * 1024
const maxRawGame = 512 * 1024 * 1024
const maxFrames = 20_000
const maxPages = 1000
const maxGames = 12
const sha256Pattern = /^[a-f0-9]{64}$/
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/
const inflate = promisify(gunzip)

export const replayDigest = value => createHash('sha256').update(value).digest('hex')

function fields(value, keys) {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key=>Object.hasOwn(value,key))
}

function gameResults(games, winner) {
  if (!Array.isArray(games) || !integer(games.length,2,maxGames) || ![0,1].includes(winner)) throw invalid('Invalid local BO3 result')
  const wins = [0,0]
  const rows = games.map((game,index)=>{
    if (!fields(game,['winner','turns','startSeat'])) throw invalid('Invalid local game or BO3 sequence')
    const {winner:seat,turns,startSeat} = game
    if (![null,0,1].includes(seat)
      || !integer(turns,0,10000) || ![0,1].includes(startSeat) || wins.some(value=>value>=2))
      throw invalid('Invalid local game or BO3 sequence')
    if (index) {
      const previous = games[index-1]
      const expected = previous.winner === null ? previous.startSeat : 1-previous.winner
      if (startSeat !== expected) throw invalid('Invalid starting seat in local BO3')
    }
    if (seat !== null) wins[seat]++
    return {winner:seat,turns,startSeat}
  })
  if (wins[winner] !== 2) throw invalid('Invalid local BO3 winner')
  return rows
}

export function normalizeLocalTournament(value) {
  if (!fields(value,['version','localId','name','format','bestOf','matchesPerPair','engineRevision','bots','rounds'])
    || value.version!==1 || !isUuid(value.localId) || value.format!==pilotFormat || value.bestOf!==3
    || !integer(value.matchesPerPair,1,100) || !Array.isArray(value.bots) || !integer(value.bots.length,2,8)
    || !Array.isArray(value.rounds) || value.rounds.length!==3) throw invalid('Provide a completed local Pioneer BO3 tournament')
  const {matchesPerPair} = value
  const ids = new Set()
  const names = new Set()
  const bots = value.bots.map(bot=>{
    if (!fields(bot,['id','name','archetype'])) throw invalid('Provide local bot identity without deck or ruleset')
    const id = textValue(bot.id,'local bot ID')
    const name = textValue(bot.name,'bot name')
    const archetype = textValue(bot.archetype,'archetype')
    if (ids.has(id) || names.has(name.toLowerCase())) throw invalid('Duplicate local bot')
    ids.add(id)
    names.add(name.toLowerCase())
    return {id,name,archetype}
  })
  const matchIds = new Set()
  const rounds = value.rounds.map((round,index)=>{
    if (!fields(round,['number','matches']) || round.number!==index+1 || !Array.isArray(round.matches)
      || round.matches.length!==bots.length*(bots.length-1)*matchesPerPair/2) throw invalid('Local round is incomplete')
    const pairCounts = new Map()
    const matches = round.matches.map(match=>{
      if (!fields(match,['id','a','b','winner','games']) || !isUuid(match.id)
        || !ids.has(match.a) || !ids.has(match.b) || match.a===match.b) throw invalid('Invalid local match')
      const id = match.id.toLowerCase()
      if (matchIds.has(id)) throw invalid('Duplicate local match')
      matchIds.add(id)
      const key = JSON.stringify([match.a,match.b].sort())
      const count = (pairCounts.get(key) ?? 0)+1
      if (count>matchesPerPair) throw invalid('Local round has too many matches for a pairing')
      pairCounts.set(key,count)
      return {id,a:match.a,b:match.b,winner:match.winner,matchNumber:count,games:gameResults(match.games,match.winner)}
    })
    return {number:round.number,matches}
  })
  return {localId:value.localId.toLowerCase(),name:textValue(value.name,'tournament name'),
    matchesPerPair,engineRevision:textValue(value.engineRevision,'engine revision',120),bots,rounds}
}

function replayFrames(raw, frameCount, context) {
  let frames
  try { frames = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)).events }
  catch { throw invalid('Invalid replay frames') }
  if (!Array.isArray(frames) || frames.length!==frameCount) throw invalid('Incomplete replay page')
  for (const event of frames) {
    const final = context.total-1
    const kind = context.cursor===0 ? 'opening' : context.cursor===final ? 'final' : null
    if (!object(event) || event.cursor!==context.cursor || !integer(event.t,context.time,Number.MAX_SAFE_INTEGER)
      || (kind ? event.kind!==kind : !['state','decision'].includes(event.kind))) throw invalid('Invalid replay frame sequence')
    const players = event.view?.players
    const hands = event.view?.watchedHands
    if (!Array.isArray(players) || players.length!==2 || !object(hands)
      || !players.every(player=>object(player) && typeof player.playerId==='string' && player.playerId.length>0
        && player.playerId.length<=200 && typeof player.name==='string' && Object.hasOwn(hands,player.playerId)
        && object(hands[player.playerId]))) throw invalid('Replay must include both players and their hands')
    const ids = players.map(player=>player.playerId)
    if (new Set(ids).size!==2 || (context.ids && context.ids.some(id=>!ids.includes(id))))
      throw invalid('Replay player identities changed')
    context.ids ??= ids
    if (event.kind==='decision') {
      const decision = event.decision
      if (!object(decision) || !integer(decision.id,context.lastDecisionId+1,Number.MAX_SAFE_INTEGER)
        || ![0,1].includes(decision.actor_seat) || !ids.includes(decision.actor_player_id))
        throw invalid('Invalid replay decision')
      context.lastDecisionId = decision.id
      context.decisions++
    }
    context.cursor++
    context.time = event.t
  }
}

export async function packLocalReplay(value) {
  if (!fields(value,['artifact','pages']) || !fields(value.artifact,['frameCount','decisionCount','basePolicy'])
    || !Array.isArray(value.pages) || !integer(value.pages.length,1,maxPages)) throw invalid('Provide a complete local replay')
  const {frameCount,decisionCount} = value.artifact
  const basePolicy = textValue(value.artifact.basePolicy,'base policy',120)
  if (!integer(frameCount,2,maxFrames) || !integer(decisionCount,0,frameCount)) throw invalid('Invalid replay counts')
  const context = {total:frameCount,cursor:0,time:0,decisions:0,lastDecisionId:0,ids:null}
  const compressed = []
  const pages = []
  let bytes = 0, rawTotal = 0
  for (const page of value.pages) {
    if (!fields(page,['firstCursor','frameCount','rawBytes','sha256','data']) || page.firstCursor!==context.cursor
      || !integer(page.frameCount,1,frameCount-context.cursor) || !integer(page.rawBytes,1,maxRawPage)
      || typeof page.sha256!=='string' || !sha256Pattern.test(page.sha256)
      || typeof page.data!=='string' || page.data.length%4!==0 || !base64Pattern.test(page.data))
      throw invalid('Invalid replay page metadata')
    const data = Buffer.from(page.data,'base64')
    if (data.length===0 || data.toString('base64')!==page.data || replayDigest(data)!==page.sha256)
      throw invalid('Replay page checksum does not match')
    rawTotal += page.rawBytes
    if (rawTotal>maxRawGame || bytes+data.length>replayUploadBytes) throw invalid('Local replay is too large')
    let raw
    try { raw=await inflate(data,{maxOutputLength:page.rawBytes}) } catch { throw invalid('Replay page is not valid gzip') }
    if (raw.length!==page.rawBytes) throw invalid('Replay page size does not match')
    replayFrames(raw,page.frameCount,context)
    pages.push({offset:bytes,bytes:data.length,rawBytes:page.rawBytes,sha256:page.sha256,
      firstCursor:page.firstCursor,frameCount:page.frameCount})
    compressed.push(data)
    bytes += data.length
  }
  if (context.cursor!==frameCount || context.decisions!==decisionCount) throw invalid('Replay counts do not match')
  const artifact = {frameCount,decisionCount,basePolicy}
  return {artifact,pages,bytes:Buffer.concat(compressed,bytes),
    digest:replayDigest(JSON.stringify({artifact,pages}))}
}
