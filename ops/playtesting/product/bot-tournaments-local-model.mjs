import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { constants, gunzip, zstdDecompress } from 'node:zlib'
import { isUuid } from './decks.mjs'
import { integer, invalid, normalizeVersion, object, pilotFormat, textValue } from './bot-tournaments-model.mjs'

export const importBytes = 20 * 1024 * 1024
export const replayUploadBytes = 16 * 1024 * 1024
export const replayBatchSize = 8
const maxRawPage = 48 * 1024 * 1024
const maxRawGame = 768 * 1024 * 1024
const maxFrames = 20_000
const maxPages = 1000
const maxGames = 12
const maxRounds = 9
const maxBots = 16
const maxMatchesPerPair = 120
const maxImportedSeries = 40_000
export const cardOutcomes = ['wins','losses','draws']
const sha256Pattern = /^[a-f0-9]{64}$/
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/
const inflate = {gzip:promisify(gunzip),zstd:promisify(zstdDecompress)}
const zstdWindowLog = 26 // Bound the decompression window to 64 MiB independently of the advertised size.
const pageKeys = ['firstCursor','frameCount','rawBytes','sha256','data']

export const replayDigest = value => createHash('sha256').update(value).digest('hex')

function fields(value, keys) {
  return object(value) && Object.keys(value).length === keys.length && keys.every(key=>Object.hasOwn(value,key))
}

export function replayBatchEntries(value) {
  if (!fields(value,['replays']) || !Array.isArray(value.replays) || !integer(value.replays.length,1,replayBatchSize))
    throw invalid(`Provide 1 to ${replayBatchSize} local replays`)
  const games = new Set()
  return value.replays.map(entry=>{
    if (!fields(entry,['gameId','artifact','pages']) || typeof entry.gameId!=='string' || entry.gameId.length>40)
      throw invalid('Provide gameId, artifact and pages for each replay')
    const gameId = entry.gameId.toLowerCase()
    if (games.has(gameId)) throw invalid('Each game can appear only once in a replay batch')
    games.add(gameId)
    return {gameId,replay:{artifact:entry.artifact,pages:entry.pages}}
  })
}

function versionsForRound(items,bots,engineRevision) {
  if (!Array.isArray(items) || items.length!==bots.length) throw invalid('Provide one local version for each bot')
  const registered = new Map(bots.map(bot=>[bot.id,bot]))
  return items.map(item=>{
    if (!fields(item,['botId','deck','ruleset']) || !registered.has(item.botId)) throw invalid('Invalid local bot version')
    const {archetype} = registered.get(item.botId)
    registered.delete(item.botId)
    return {botId:item.botId,...normalizeVersion(item,archetype,engineRevision)}
  })
}

const matchupKey = (bot,opponent) => JSON.stringify([bot,opponent])

function availableOutcomes(matches) {
  const outcomes = new Map()
  for (const {a,b,games} of matches) {
    for (const [seat,bot,opponent] of [[0,a,b],[1,b,a]]) {
      const key = matchupKey(bot,opponent)
      const counts = outcomes.get(key) ?? {wins:0,losses:0,draws:0}
      for (const {winner} of games) counts[winner===null?'draws':winner===seat?'wins':'losses']++
      outcomes.set(key,counts)
    }
  }
  return outcomes
}

function cardWinratesForRound(items,matches,bots) {
  if (!Array.isArray(items) || items.length>bots.length*(bots.length-1)*265) throw invalid('Too many card-stat rows')
  const outcomes = availableOutcomes(matches)
  const seen = new Set()
  return items.map(row=>{
    if (!fields(row,['botId','opponentBotId','name','with','without'])
      || !fields(row.with,cardOutcomes) || !fields(row.without,cardOutcomes)) throw invalid('Invalid card-stat row')
    const {botId,opponentBotId,with:present,without:absent} = row
    const name = textValue(row.name,'card name',200)
    const key = matchupKey(botId,opponentBotId)
    const total = outcomes.get(key)
    const identity = JSON.stringify([botId,opponentBotId,name.toLowerCase()])
    if (!total || seen.has(identity)) throw invalid('Invalid or duplicate card-stat row')
    seen.add(identity)
    const unknown = {}
    for (const outcome of cardOutcomes) {
      if (!integer(present[outcome],0,total[outcome]) || !integer(absent[outcome],0,total[outcome]-present[outcome]))
        throw invalid('Card-stat cohort exceeds the game results for its matchup')
      unknown[outcome] = total[outcome]-present[outcome]-absent[outcome]
    }
    const ordered = cohort=>Object.fromEntries(cardOutcomes.map(outcome=>[outcome,cohort[outcome]]))
    return {botId,opponentBotId,name,with:ordered(present),without:ordered(absent),unknown}
  })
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
    || ![1,2].includes(value.version) || !isUuid(value.localId) || value.format!==pilotFormat || value.bestOf!==3
    || !integer(value.matchesPerPair,1,maxMatchesPerPair) || !Array.isArray(value.bots) || !integer(value.bots.length,2,maxBots)
    || !Array.isArray(value.rounds) || !integer(value.rounds.length,1,maxRounds)
    || (value.version===1 && value.rounds.length!==3)) throw invalid('Provide a completed local Pioneer BO3 tournament')
  const {matchesPerPair} = value
  const matchesPerRound = value.bots.length*(value.bots.length-1)*matchesPerPair/2
  if (value.rounds.length*matchesPerRound>maxImportedSeries)
    throw invalid('A local tournament can contain at most 40,000 BO3 series')
  const engineRevision = textValue(value.engineRevision,'engine revision',120)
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
    const required = ['number','matches']
    const optional = value.version===2?['versions','cardWinrates','engineRevision']:[]
    if (!object(round) || !required.every(key=>Object.hasOwn(round,key))
      || Object.keys(round).some(key=>!required.includes(key) && !optional.includes(key))
      || round.number!==index+1 || !Array.isArray(round.matches)
      || round.matches.length!==matchesPerRound) throw invalid('Local round is incomplete')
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
    const roundRevision = Object.hasOwn(round,'engineRevision')
      ? textValue(round.engineRevision,'round engine revision',120) : undefined
    return {number:round.number,matches,
      ...(roundRevision!==undefined&&{engineRevision:roundRevision}),
      ...(Object.hasOwn(round,'versions')&&{versions:versionsForRound(round.versions,bots,roundRevision??engineRevision)}),
      ...(Object.hasOwn(round,'cardWinrates')&&{cardWinrates:cardWinratesForRound(round.cardWinrates,matches,bots)})}
  })
  return {localId:value.localId.toLowerCase(),name:textValue(value.name,'tournament name'),
    matchesPerPair,engineRevision,bots,rounds,...(value.version===2&&{version:2})}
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
  let bytes = 0, rawTotal = 0, encoding
  for (const page of value.pages) {
    const encoded = object(page) && Object.hasOwn(page,'encoding')
    if (!fields(page,encoded?[...pageKeys,'encoding']:pageKeys) || page.firstCursor!==context.cursor
      || !integer(page.frameCount,1,frameCount-context.cursor) || !integer(page.rawBytes,1,maxRawPage)
      || typeof page.sha256!=='string' || !sha256Pattern.test(page.sha256)
      || typeof page.data!=='string' || page.data.length%4!==0 || !base64Pattern.test(page.data))
      throw invalid('Invalid replay page metadata')
    const pageEncoding = encoded?page.encoding:'gzip'
    if (pageEncoding!=='gzip' && pageEncoding!=='zstd') throw invalid('Invalid replay page encoding')
    if (encoding && encoding!==pageEncoding) throw invalid('Replay pages must share one encoding')
    encoding = pageEncoding
    const data = Buffer.from(page.data,'base64')
    if (data.length===0 || data.toString('base64')!==page.data || replayDigest(data)!==page.sha256)
      throw invalid('Replay page checksum does not match')
    rawTotal += page.rawBytes
    if (rawTotal>maxRawGame || bytes+data.length>replayUploadBytes) throw invalid('Local replay is too large')
    let raw
    const limits = {maxOutputLength:page.rawBytes,...(encoding==='zstd'&&{
      params:{[constants.ZSTD_d_windowLogMax]:zstdWindowLog},
    })}
    try { raw=await inflate[encoding](data,limits) } catch { throw invalid('Replay page could not be decompressed') }
    if (raw.length!==page.rawBytes) throw invalid('Replay page size does not match')
    replayFrames(raw,page.frameCount,context)
    pages.push({offset:bytes,bytes:data.length,rawBytes:page.rawBytes,sha256:page.sha256,
      firstCursor:page.firstCursor,frameCount:page.frameCount})
    compressed.push(data)
    bytes += data.length
  }
  if (context.cursor!==frameCount || context.decisions!==decisionCount) throw invalid('Replay counts do not match')
  const artifact = {frameCount,decisionCount,basePolicy,...(encoding==='zstd'&&{encoding})}
  return {artifact,encoding,pages,bytes:Buffer.concat(compressed,bytes),
    digest:replayDigest(JSON.stringify({artifact,pages}))}
}
