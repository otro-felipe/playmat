import { isUuid } from './decks.mjs'
import { cardOutcomes, replayDigest } from './bot-tournaments-local-model.mjs'
import { integer, invalid, notFound, textValue } from './bot-tournaments-model.mjs'

const cohorts = ['with','without','unknown']
const countColumns = cohorts.flatMap(cohort=>cardOutcomes.map(outcome=>cohort+'_'+outcome))

export async function saveLocalCardWinrates(db,id,round,rows,ids) {
  if (!rows?.length) return
  const values = [rows.map(row=>ids.get(row.botId)),rows.map(row=>ids.get(row.opponentBotId)),rows.map(row=>row.name),
    ...cohorts.flatMap(cohort=>cardOutcomes.map(outcome=>rows.map(row=>row[cohort][outcome])))]
  const columns = ['bot_id','opponent_bot_id','card_name',...countColumns].join(',')
  const placeholders = ['uuid','uuid','text',...countColumns.map(()=>'int')].map((type,index)=>'$'+(index+3)+'::'+type+'[]')
  await db.query(`INSERT INTO bot_local_card_winrates(tournament_id,round_number,${columns})
    SELECT $1,$2,cards.* FROM unnest(${placeholders.join(',')}) cards`,[id,round,...values])
}

function afterCard(token,scope) {
  if (token===null) return ''
  try {
    if (typeof token!=='string' || token.length>1500 || !/^[A-Za-z0-9_-]+$/.test(token)) throw Error()
    const page = JSON.parse(Buffer.from(token,'base64url').toString('utf8'))
    if (page.scope!==scope) throw Error()
    return textValue(page.name,'card cursor',200)
  } catch {
    throw invalid('Invalid card-stat cursor for this scope')
  }
}

export const maxCardWinrateLimit = 500

// Without botId the rows of every bot in the round are pooled by card name (the global view),
// optionally restricted to games against opponentBotId.
export async function getLocalCardWinrates(db,tournament,round,{botId,opponentBotId,after=null,limit=30,exposure='opening'}={}) {
  if (!integer(round,1,tournament.round_count)) throw notFound('Round')
  botId ??= undefined
  opponentBotId ??= undefined
  if ((botId!==undefined && !isUuid(botId)) || (opponentBotId!==undefined && (!isUuid(opponentBotId) || botId===opponentBotId)))
    throw invalid('Choose a valid bot and a different valid opponent')
  if (exposure!=='opening') throw invalid('Choose opening-hand evidence')
  if (!integer(limit,1,maxCardWinrateLimit)) throw invalid(`Provide a card-stat limit between 1 and ${maxCardWinrateLimit}`)
  const bots = [botId,opponentBotId].filter(id=>id!==undefined)
  if (bots.length) {
    const participants = await db.query('SELECT bot_id FROM bot_local_entries WHERE tournament_id=$1 AND bot_id=ANY($2::uuid[])',
      [tournament.id,bots])
    if (participants.rowCount!==bots.length) throw notFound('Bot')
  }
  // Absent IDs serialize as null, so each bot/opponent shape has its own cursor scope.
  const scope = replayDigest(JSON.stringify([tournament.id,round,botId??null,opponentBotId??null,exposure]))
  const sums = countColumns.map(column=>'SUM('+column+')::int AS '+column).join(',')
  const {rows} = await db.query(`SELECT MIN(card_name) AS name,${sums}
    FROM bot_local_card_winrates WHERE tournament_id=$1 AND round_number=$2 AND ($3::uuid IS NULL OR bot_id=$3::uuid)
    AND ($4::uuid IS NULL OR opponent_bot_id=$4::uuid) AND lower(card_name)>lower($5)
    GROUP BY lower(card_name) ORDER BY lower(card_name) LIMIT $6`,
    [tournament.id,round,botId??null,opponentBotId??null,afterCard(after,scope),limit+1])
  const cards = rows.slice(0,limit).map(row=>({name:row.name,...Object.fromEntries(cohorts.map(cohort=>
    [cohort,Object.fromEntries(cardOutcomes.map(outcome=>[outcome,row[cohort+'_'+outcome]]))]))}))
  const nextCursor = rows.length>limit?Buffer.from(JSON.stringify({scope,name:cards.at(-1).name})).toString('base64url'):null
  return {cards,nextCursor}
}
