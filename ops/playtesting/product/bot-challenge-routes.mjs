import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { clientKey, createConcurrencyLimit } from './limits.mjs'
import { getDeck, isUuid, normalizeFormat, ProductError } from './decks.mjs'
import { conflict, integer, invalid, normalizeBotDeck, notFound, object, pilotFormat, versionDetails } from './bot-tournaments-model.mjs'
import { startChallengeProcess } from './bot-challenge-engine.mjs'
import { explainDecision } from '../bot-worker/replay.mjs'

const root = '/api/playtesting/ruleset-bots'
const path = /^\/api\/playtesting\/ruleset-bots\/([^/]+)\/challenge(?:\/([^/]+)(?:\/(action|close|undo))?)?$/
const cookieName = 'playmat_challenge'
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
const digest = input => createHash('sha256').update(input).digest('hex')
const idleTime = 10 * 60_000
const lifeTime = 60 * 60_000
const terminalTime = 2 * 60_000
const maximumSessions = 80
const maxSteps = 6_000
const humanRuleset = {id:'human',version:'challenge',archetype:'human',rules:[]}

function challengeToken(req) {
  const prefix = cookieName+'='
  const item = req.headers.cookie?.split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith(prefix))
  const token = item?.slice(prefix.length)
  return tokenPattern.test(token??'')?token:null
}

async function snapshot(db,id,versionId) {
  if (!isUuid(id) || (versionId!==null && !isUuid(versionId))) throw notFound('Bot version')
  const {rows:[row]} = await db.query(`SELECT v.*,b.name,b.archetype FROM bot_local_round_versions rv
    JOIN bot_local_tournaments t ON t.id=rv.tournament_id AND t.round_count=rv.round_number
    JOIN ruleset_bots b ON b.id=rv.bot_id JOIN ruleset_bot_versions v ON v.id=rv.version_id
    WHERE b.id=$1 AND ($2::uuid IS NULL OR v.id=$2) ORDER BY t.published_at DESC,t.id LIMIT 1`,[id,versionId])
  if (!row) throw notFound('Bot version')
  return row
}

function inputShape(input) {
  if (!object(input) || Object.keys(input).some(key=>!['deck','deckId','first','versionId'].includes(key))
    || Object.hasOwn(input,'deck')===Object.hasOwn(input,'deckId')
    || (input.first!==undefined && !integer(input.first,0,1))
    || (input.versionId!==undefined && !isUuid(input.versionId))
    || (input.deckId!==undefined && typeof input.deckId!=='string')) throw invalid('Provide a deck or a saved deck ID')
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const passKeys = new Set(['PASS_PRIORITY_UNTIL_TURN_END_STEP','PASS_PRIORITY_UNTIL_NEXT_TURN','PASS_PRIORITY_UNTIL_MY_NEXT_TURN',
  'PASS_PRIORITY_UNTIL_STACK_RESOLVED','PASS_PRIORITY_CANCEL_ALL_ACTIONS'])
/** One of the board's answers: the game client's call (a clicked object, a button, an amount, a mana type, a pass key) */
function boardCall(call) {
  if (!object(call) || Object.keys(call).some(key=>!['type','value'].includes(key))) return false
  const {type,value} = call
  if (type==='uuid') return value===null || (typeof value==='string' && uuidPattern.test(value))
  if (type==='boolean') return typeof value==='boolean'
  if (type==='integer') return integer(value,-(2**31),2**31-1)
  if (type==='string') return typeof value==='string' && value.length<=1000
  if (type==='manaType') return typeof value==='string' && /^[A-Z_]{1,24}$/.test(value)
  if (type==='action') return passKeys.has(value)
  return false
}

const asDeckCards = cards => cards.map(({cardName,amount})=>({name:cardName,count:amount}))
const validatorDeck = deck => ({name:'Challenge',data:{
  cards:deck.main.map(({name,count})=>({cardName:name,amount:count})),
  sideboard:deck.sideboard.map(({name,count})=>({cardName:name,amount:count})),
}})
const engineDeck = deck => ({main:Object.fromEntries(deck.main.map(({name,count})=>[name,count])),
  sideboard:Object.fromEntries(deck.sideboard.map(({name,count})=>[name,count])),
  ...(deck.companion&&{companion:deck.companion})})

export function createBotChallengeRoutes({pool,resolveActor,validateDeck,body,send,insecureCookie,binary,
  maxActive=6,maxPerSource=2,responseTimeout}) {
  const sessions = new Map()
  const reserve = createConcurrencyLimit(maxActive,maxPerSource)
  const stopEngine = session => {
    if (!session.engine) return
    session.engine.close()
    session.engine = null
    session.release()
  }
  const watchEngine = (session,engine) => {
    void engine.exited.then(()=>{ if (session.engine===engine) closeSession(session) })
  }
  /** The bot's decisions in a step list, explained as a replay explains them: rule, title and provenance. */
  const explain = (session,state) => {
    if (!state.steps) return state
    const players = [state.steps[0].view.myPlayerId,state.steps[0].view.players[1].playerId]
    return {...state,steps:state.steps.map(step=>step.decision
      ? {...step,decision:explainDecision(step.decision,session.bots,players)} : step)}
  }
  /**
   * The human's last decision this turn that changed the game, which an undo returns to: a misclick is fixed within
   * the turn it happened. A board click the game ignored (a tapped land, a pass key outside priority) is skipped.
   */
  const undoIndex = session => {
    if (session.state?.type!=='decision') return -1
    for (let index=session.history.length-1; index>=0; index--) {
      const entry = session.history[index]
      if (entry.turn!==session.state.view.turn) return -1
      if (!entry.noop) return index
    }
    return -1
  }
  const undoTarget = session => {
    const index = undoIndex(session)
    return index<0 ? null : session.history[index].id
  }
  const payload = session => {
    const undo = undoTarget(session)
    return {sessionId:session.id,state:session.state,...(undo!==null&&{undo})}
  }
  const closeSession = session => {
    sessions.delete(session.id)
    stopEngine(session)
  }
  const sweep = () => {
    const now = Date.now()
    for (const session of sessions.values()) if (session.expiresAt<=now) closeSession(session)
  }
  const cleanup = setInterval(sweep,30_000)
  cleanup.unref()

  async function humanDeck(req,input) {
    if (input.deckId===undefined) return {deck:normalizeBotDeck(input.deck),archetype:'human'}
    const actor = await resolveActor(req)
    if (!actor?.accountId) throw new ProductError(401,'Sign in to select a saved deck')
    if (!actor.scopes.includes('library')) throw new ProductError(403,'This credential cannot read saved decks')
    const saved = await getDeck(pool,actor.accountId,input.deckId,null,actor.playerId?'agent':null,
      actor.playerId??(actor.agent?'':null))
    if (!saved) throw notFound('Deck')
    if (normalizeFormat(saved.format)!==pilotFormat) throw invalid('Choose a saved Pioneer deck')
    const {cards,sideboard,companion} = saved.data
    return {deck:normalizeBotDeck({main:asDeckCards(cards),sideboard:asDeckCards(sideboard),
      ...(typeof companion==='string'&&{companion})}),archetype:saved.archetype??'human'}
  }

  async function advance(session,input) {
    session.busy = true
    try {
      const previous = session.state
      session.state = explain(session,await session.engine.step(input))
      if (previous?.type==='decision' && input.id!==undefined) {
        const next = session.state
        // the same question again, or a new one on an unchanged board: the game ignored the answer
        const noop = next.type==='decision' && !next.steps && next.decision===previous.decision
          && (next.id===input.id || JSON.stringify(next.view)===JSON.stringify(previous.view))
        const {id,...answer} = input
        session.history.push({id,answer,turn:previous.view.turn,...(noop&&{noop})})
      }
      const now = Date.now()
      session.expiresAt = Math.min(session.createdAt+lifeTime,now+(session.state.type==='finished'?terminalTime:idleTime))
      if (session.state.type==='finished') stopEngine(session)
      return payload(session)
    } catch (error) {
      closeSession(session)
      throw error
    } finally {
      session.busy = false
    }
  }

  /**
   * Back to the human's last decision: the engine is deterministic for a seed, so a new process replays the same game
   * with every earlier answer and stops where that decision is asked again. The old process keeps the game until the
   * new one arrives there, so a failed undo changes nothing.
   */
  async function undo(session) {
    session.busy = true
    const index = undoIndex(session)
    const kept = session.history.slice(0,index)
    const target = session.history[index]
    const engine = startChallengeProcess(binary,{responseTimeout})
    try {
      let state = await engine.step(session.request)
      for (const choice of kept) {
        if (state.type!=='decision' || state.id!==choice.id) throw conflict('The game could not be replayed to that action')
        state = await engine.step({id:choice.id,...choice.answer})
      }
      if (state.type!=='decision' || state.id!==target.id) throw conflict('The game could not be replayed to that action')
      const old = session.engine
      session.engine = engine
      watchEngine(session,engine)
      old.close()
      session.history = kept
      // the replayed answers' steps were already played back: only the decision returns
      const {steps:_replayed,...decision} = state
      session.state = decision
      session.steps = (session.steps??0)+kept.length
      session.expiresAt = Math.min(session.createdAt+lifeTime,Date.now()+idleTime)
      return payload(session)
    } catch (error) {
      engine.close()
      throw error instanceof ProductError ? error : conflict('The game could not be replayed to that action')
    } finally {
      session.busy = false
    }
  }

  async function start(req,res,id,input) {
    inputShape(input)
    sweep()
    const release = sessions.size<maximumSessions?reserve(clientKey(req)):undefined
    if (!release) {
      res.setHeader('Retry-After','30')
      throw new ProductError(429,'There are too many active challenges. Try again shortly.')
    }
    let session
    try {
      const row = await snapshot(pool,id,input.versionId??null)
      const [version] = await versionDetails(pool,[row])
      const human = await humanDeck(req,input)
      await validateDeck(pool,null,validatorDeck(human.deck),pilotFormat)
      const token = challengeToken(req)??randomBytes(32).toString('base64url')
      const now = Date.now()
      const request = {seed:randomInt(2**47),first:input.first??randomInt(2),
        decks:[engineDeck(human.deck),engineDeck(version.deck)],rulesets:[humanRuleset,version.ruleset],
        archetypes:[human.archetype,row.archetype],turn_cap:150,open_archetypes:true}
      const rules = ruleset => new Map((ruleset.rules??[]).map(rule=>[rule.id,rule]))
      session = {id:randomUUID(),botId:row.bot_id,token:digest(token),createdAt:now,expiresAt:now+idleTime,
        engine:startChallengeProcess(binary,{responseTimeout}),release,request,history:[],
        bots:[{name:'You',ruleset:humanRuleset,rules:new Map(),versionId:null},
          {name:row.name,ruleset:version.ruleset,rules:rules(version.ruleset),versionId:row.id}]}
      watchEngine(session,session.engine)
      sessions.set(session.id,session)
      const result = await advance(session,request)
      if (res.destroyed) { closeSession(session); return }
      res.setHeader('Set-Cookie',cookieName+'='+token+'; Path='+root+'; Max-Age=3600; HttpOnly; SameSite=Strict'
        +(insecureCookie?'':'; Secure'))
      send(res,201,result)
    } catch (error) {
      if (session) closeSession(session)
      else release()
      throw error
    }
  }

  async function route(req,res,url) {
    const match = path.exec(url.pathname)
    if (!match) return false
    const [,botId,sessionId,operation] = match
    if (!sessionId) {
      if (req.method==='POST') await start(req,res,botId,await body(req,'json',64*1024))
      else if (req.method==='GET') {
        const row = await snapshot(pool,botId,url.searchParams.get('versionId'))
        send(res,200,{botId:row.bot_id,name:row.name,archetype:row.archetype,versionId:row.id,format:pilotFormat})
      } else throw new ProductError(405,'Use GET or POST')
      return true
    }

    const session = sessions.get(sessionId)
    const token = challengeToken(req)
    if (!session || session.botId!==botId.toLowerCase() || !token || digest(token)!==session.token) throw notFound('Challenge')
    if (session.expiresAt<=Date.now()) { closeSession(session); throw notFound('Challenge') }
    if (!operation && req.method==='GET') send(res,200,payload(session))
    else if (operation==='close' && req.method==='POST') {
      closeSession(session)
      send(res,200,{closed:true})
    } else if (operation==='action' && req.method==='POST') {
      const input = await body(req,'json',2048)
      if (!object(input) || Object.keys(input).length!==2 || !integer(input.id,0,Number.MAX_SAFE_INTEGER)
        || (Object.hasOwn(input,'option') ? typeof input.option!=='string' || input.option.length>80 : !boardCall(input.call)))
        throw invalid('Provide the decision ID and one option or board answer')
      if (session.busy || session.state?.type!=='decision' || session.state.id!==input.id || !session.engine)
        throw conflict('This decision is no longer active')
      if (input.option!==undefined && !session.state.options.some(option=>option.id===input.option))
        throw invalid('Choose one of the offered options')
      session.steps = (session.steps??0)+1
      if (session.steps>maxSteps) { closeSession(session); throw new ProductError(410,'The challenge reached its action limit') }
      send(res,200,await advance(session,input.option!==undefined?{id:input.id,option:input.option}:{id:input.id,call:input.call}))
    } else if (operation==='undo' && req.method==='POST') {
      const input = await body(req,'json',512)
      if (!object(input) || Object.keys(input).length!==1 || !integer(input.id,0,Number.MAX_SAFE_INTEGER))
        throw invalid('Provide the decision ID to return to')
      if (session.busy || !session.engine || undoTarget(session)!==input.id) throw conflict('That action can no longer be undone')
      send(res,200,await undo(session))
    } else throw new ProductError(405,'Use GET or POST on a challenge route')
    return true
  }

  return {route,close(){
    clearInterval(cleanup)
    for (const session of sessions.values()) closeSession(session)
  }}
}
