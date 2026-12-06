import { spawn } from 'node:child_process'
import { ProductError } from './decks.mjs'
import { integer, object } from './bot-tournaments-model.mjs'

const maximumMessageBytes = 2 * 1024 * 1024
const maximumOptions = 2_048
// What one answer may set off before the human is asked again: the bot's whole turn, as boards and decisions.
const maximumSteps = 3_000
const maximumStepBytes = 48 * 1024 * 1024
const viewFields = ['myPlayerId','phase','step','turn','activePlayerId','activePlayerName','priorityPlayerName',
  'special','rollbackTurnsAllowed','attackOption','rangeOfInfluence','myHand','myHelperEmblems','stack','exiles',
  'combat','revealed','lookedAt','companion','canPlayObjects']
const playerFields = ['playerId','name','controlled','isHuman','life','counters','wins','winsNeeded','libraryCount',
  'handCount','isActive','hasPriority','hasLeft','manaPool','battlefield','graveyard','exile','attachments','commandList',
  'designationNames','helperCards','passedTurn','passedUntilEndOfTurn','passedUntilNextMain','passedUntilStackResolved',
  'passedAllTurns','passedUntilEndStepBeforeMyTurn','monarch','initiative']
const contextFields = ['step','your_turn','on_play','mulligans','own_hand','own_life','opponent_life','opponent_hand_count',
  'own_mana_pool','remaining_mana_cost','source_card','enter_untapped_life','revolt','opponent_archetype','archetype_basis','choice_context','announcing_x']
const optionFields = ['id','type','action_kind','card','player','zone','controller','index','value','battlefield','mode','ability_text','mana_affordable','mana_affordable_without_reduction','choice_cost','additional_costs','card_types','legendary',
  'same_name_on_battlefield','same_name_on_battlefield_targeted_by_opponent','spendable_mana']
const decisionFields = ['id','seat','decision','rule_id','turn','step','observation','options','chosen','fallback','excluded_by',
  'overridden','guarded']
const observationFields = [...contextFields,'own_hand','lands_in_hand','stack','archetype_evidence']
/** The board's prompts (the game host's callbacks), which the visitor answers by clicking the board */
const boardMethods = new Set(['GAME_SELECT','GAME_TARGET','GAME_ASK','GAME_CHOOSE_ABILITY','GAME_CHOOSE_PILE',
  'GAME_CHOOSE_CHOICE','GAME_PLAY_MANA','GAME_PLAY_XMANA','GAME_GET_AMOUNT','GAME_GET_MULTI_AMOUNT'])
const select = (data,fields) => Object.fromEntries(fields.filter(key=>Object.hasOwn(data,key)).map(key=>[key,data[key]]))
const unavailable = () => new ProductError(503,'The challenge engine is unavailable')

const humanView = view => object(view) && object(view.myHand) && Array.isArray(view.players) && view.players.length===2
  && view.players.every(object) && typeof view.myPlayerId==='string' && view.myPlayerId===view.players[0].playerId
// The board from the human's seat: the engine's view of seat 0 never lists the bot's hand, and these are dropped anyway.
const publicView = view => ({...select(view,viewFields),players:view.players.map(player=>select(player,playerFields)),
  watchedHands:{},opponentHands:{}})

/**
 * A step between the human's prompts: the board after a change, or a decision the bot made with its record (the bot's
 * own view, rule and options: the visitor sees these in the game's replay, the board during play).
 */
function stepMessage(message) {
  const {view,decision} = message
  if (!humanView(view)) throw unavailable()
  const step = {view:publicView(view)}
  if (decision!==undefined) {
    if (!object(decision) || decision.seat!==1 || !integer(decision.id,0,Number.MAX_SAFE_INTEGER)
      || typeof decision.decision!=='string' || !object(decision.observation)) throw unavailable()
    step.decision = {...select(decision,decisionFields),observation:select(decision.observation,observationFields)}
  }
  return step
}

function seatMessage(message) {
  if (message?.type==='error') throw new ProductError(422,'The challenge engine rejected the registered inputs')
  if (message?.type==='finished') {
    if (!['complete','incomplete'].includes(message.status) || ![0,1,null].includes(message.winner)
      || !integer(message.turns,0,10000)) throw unavailable()
    return select(message,['type','status','winner','turns'])
  }
  const {view,context,options} = message ?? {}
  if (message?.type!=='decision' || !integer(message.id,0,Number.MAX_SAFE_INTEGER)
    || typeof message.decision!=='string' || message.decision.length>48
    || !humanView(view) || !Array.isArray(options) || !integer(options.length,1,maximumOptions)) throw unavailable()
  const ids = new Set()
  for (const option of options) {
    if (!object(option) || typeof option.id!=='string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(option.id)
      || typeof option.type!=='string' || ids.has(option.id)) throw unavailable()
    ids.add(option.id)
  }
  const {board} = message
  if (board!==undefined && (!object(board) || !boardMethods.has(board.method) || !object(board.data))) throw unavailable()
  return {type:'decision',id:message.id,decision:message.decision,
    ...(typeof message.prompt==='string'&&{prompt:message.prompt.slice(0,1000)}),
    ...(board&&{board:{method:board.method,data:board.data}}),
    view:publicView(view),
    context:object(context)?select(context,contextFields):{},options:options.map(option=>select(option,optionFields))}
}

export function startChallengeProcess(binary,{responseTimeout=12_000}={}) {
  const child = spawn(binary,['--challenge'],{stdio:['pipe','pipe','ignore'],env:{RUST_BACKTRACE:'0'}})
  let pending, buffered=Buffer.alloc(0), closed=false
  function resolveNext(message) {
    if (!pending) throw unavailable()
    const state = seatMessage(message)
    const current = pending
    pending = undefined
    clearTimeout(current.timeout)
    current.resolve(current.steps.length ? {...state,steps:current.steps} : state)
  }
  function addStep(message,bytes) {
    if (!pending) throw unavailable()
    pending.bytes += bytes
    if (pending.steps.length>=maximumSteps || pending.bytes>maximumStepBytes) throw unavailable()
    pending.steps.push(stepMessage(message))
  }
  function close(error=unavailable()) {
    if (closed) return
    closed = true
    if (pending) {
      clearTimeout(pending.timeout)
      pending.reject(error instanceof ProductError?error:unavailable())
      pending = undefined
    }
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
  }
  child.on('error',()=>close())
  child.stdin.on('error',()=>close())
  child.stdout.on('error',()=>close())
  const exited = new Promise(resolve=>child.once('close',()=>{
    close()
    resolve()
  }))
  child.stdout.on('data',chunk=>{
    if (closed) return
    try {
      buffered = Buffer.concat([buffered,chunk])
      for (let end=buffered.indexOf(10); end>=0; end=buffered.indexOf(10)) {
        if (end>maximumMessageBytes) throw unavailable()
        const message = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffered.subarray(0,end)))
        buffered = buffered.subarray(end+1)
        if (message?.type==='step') addStep(message,end)
        else resolveNext(message)
      }
      if (buffered.length>maximumMessageBytes) throw unavailable()
    } catch (error) {
      close(error)
    }
  })
  return {
    step(input) {
      if (closed || pending) throw unavailable()
      return new Promise((resolve,reject)=>{
        const timeout = setTimeout(()=>close(new ProductError(504,'The challenge engine did not answer in time')),responseTimeout)
        timeout.unref()
        pending = {resolve,reject,timeout,steps:[],bytes:0}
        child.stdin.write(JSON.stringify(input)+'\n')
      })
    },
    close,
    exited,
  }
}
