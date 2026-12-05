import { spawn } from 'node:child_process'
import { ProductError } from './decks.mjs'
import { integer, object } from './bot-tournaments-model.mjs'

const maximumMessageBytes = 2 * 1024 * 1024
const maximumOptions = 2_048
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
const select = (data,fields) => Object.fromEntries(fields.filter(key=>Object.hasOwn(data,key)).map(key=>[key,data[key]]))
const unavailable = () => new ProductError(503,'The challenge engine is unavailable')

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
    || !object(view) || !object(view.myHand) || !Array.isArray(view.players) || view.players.length!==2
    || !view.players.every(object) || typeof view.myPlayerId!=='string' || view.myPlayerId!==view.players[0].playerId
    || !Array.isArray(options) || !integer(options.length,1,maximumOptions)) throw unavailable()
  const ids = new Set()
  for (const option of options) {
    if (!object(option) || typeof option.id!=='string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(option.id)
      || typeof option.type!=='string' || ids.has(option.id)) throw unavailable()
    ids.add(option.id)
  }
  return {type:'decision',id:message.id,decision:message.decision,
    ...(typeof message.prompt==='string'&&{prompt:message.prompt.slice(0,1000)}),
    view:{...select(view,viewFields),players:view.players.map(player=>select(player,playerFields)),watchedHands:{},opponentHands:{}},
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
    current.resolve(state)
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
      if (buffered.length>maximumMessageBytes) throw unavailable()
      const end = buffered.indexOf(10)
      if (end<0) return
      if (end!==buffered.length-1) throw unavailable()
      const message = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffered.subarray(0,end)))
      buffered = Buffer.alloc(0)
      resolveNext(message)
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
        pending = {resolve,reject,timeout}
        child.stdin.write(JSON.stringify(input)+'\n')
      })
    },
    close,
    exited,
  }
}
