import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import pg from 'pg'
import { importBytes, normalizeLocalTournament } from './bot-tournaments-local-model.mjs'
import { createBotTournamentService } from './bot-tournaments-service.mjs'
import { putDeck, transaction } from './decks.mjs'
import { digest, ensureOAuthAgent, newToken } from './identity.mjs'
import { backfillLocalTournamentStrategies } from './local-tournament-strategies.mjs'
import { createProduct } from './product.mjs'

const databaseUrl = process.env.PLAYMAT_TEST_DATABASE_URL
const challengeEngine = process.env.PLAYMAT_TEST_CHALLENGE_ENGINE
const issuer = 'https://bot-pilot.test'
const botRoute = '/api/playtesting/ruleset-bots'
const tournaments = '/api/playtesting/bot-tournaments'

async function fixture(t,options={}) {
  const schema='test_bot_http_'+randomUUID().replaceAll('-','')
  const replayDirectory=await mkdtemp(join(tmpdir(),'playmat-bot-http-'))
  const pages=new Map()
  const signed=[]
  const validated=[]
  let storageAvailable=true
  let storageWritesRemaining=Infinity
  let storePutAttempts=0
  const product=await createProduct({
    databaseUrl,schema,replayDirectory,insecureCookie:true,publicUrl:issuer,botEngineRevision:'fixture-sha',
    store:{put:async (key,data)=>{
      storePutAttempts++
      if (!storageAvailable || storageWritesRemaining===0) throw new Error('Unavailable fixture store')
      storageWritesRemaining--
      pages.set(key,data)
    },get:async key=>pages.get(key),
      signGet:async (key,options)=>{signed.push({key,expiresIn:options.expiresIn}); return 'https://archive.test/'+key} },
    validateRulesetBotVersion:async ({ruleset})=>{validated.push({type:'rust',archetype:ruleset.archetype})},
    validateTournamentDeck:async (_db,_actor,deck,format)=>{validated.push({type:'java',format,cards:deck.data.cards})},
    ...options,
  })
  const db = new pg.Pool({connectionString:databaseUrl,options:'-c search_path='+schema})
  product.server.listen(0,'127.0.0.1')
  await once(product.server,'listening')
  t.after(async()=>{
    product.server.closeAllConnections()
    await new Promise(resolve=>product.server.close(resolve))
    await db.end()
    await product.dropTestSchema()
    await product.close()
    await rm(replayDirectory,{force:true,recursive:true})
  })
  const base='http://127.0.0.1:'+product.server.address().port
  const owner = await product.provisionHuman('BotOwner','fictitious-test-credential-only')
  await product.setTournamentAdmins([owner])
  async function browserFor(username) {
    const response=await fetch(base+'/login',{
      method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({username,password:'fictitious-test-credential-only'}),
    })
    assert.equal(response.status,303)
    return {Cookie:response.headers.get('set-cookie').split(';')[0]}
  }
  await transaction(db,async sql=>{
    const engineKey=await ensureOAuthAgent(sql,owner)
    await sql.query(`UPDATE agent_grants SET scopes=array_append(scopes,'tournaments:manage') WHERE engine_key=$1`,[engineKey])
  })
  async function oauth(scopes) {
    const access=newToken()
    const cid=randomUUID()
    await db.query(`INSERT INTO oauth_connections(id,account_id,engine_key,client_id,audience,scopes_approved,refresh_digest,expires_at)
      VALUES($1,$2,'mcp_botowner','fixture',$3,$4,$5,now()+interval '1 hour')`,[cid,owner,issuer+'/mcp',scopes,digest(newToken())])
    await db.query(`INSERT INTO oauth_access_tokens(digest,connection_id,expires_at) VALUES($1,$2,now()+interval '15 minutes')`,[digest(access),cid])
    return { Authorization:'Bearer '+access }
  }
  const request=(route,headers={},body)=>fetch(base+route,{
    headers:{...headers,...(body!==undefined && {'Content-Type':'application/json'})},redirect:'manual',
    ...(body!==undefined && {method:'POST',body:JSON.stringify(body)}),
  })
  async function addStaff(username) {
    const accountId=await product.provisionHuman(username,'fictitious-test-credential-only')
    await product.setTournamentAdmins([owner,accountId])
    return browserFor(username)
  }
  return {db,owner,pages,signed,validated,browser:await browserFor('BotOwner'),library:await oauth(['library']),
    staff:await oauth(['library','tournaments:manage']),manage:await oauth(['tournaments:manage']),
    setStorageAvailable(value){storageAvailable=value},
    allowStorageWrites(count){storageWritesRemaining=count},
    get storePutAttempts(){return storePutAttempts},
    request,addStaff}
}

const formatOnly = archetype => ({ deck:{main:[{name:'Mountain',count:60}],sideboard:[]},ruleset:{archetype,rules:[]} })

function localTournament() {
  return {version:1,localId:randomUUID(),name:'Mac Pioneer',format:'Pioneer',bestOf:3,matchesPerPair:1,engineRevision:'local-sha',
    bots:[{id:'red',name:'Mono Red',archetype:'Burn'},{id:'black',name:'Waste Not',archetype:'Black'}],
    rounds:[1,2,3].map(number=>({number,matches:[{
      id:randomUUID(), a:'red',b:'black',winner:0,
      games:[{winner:0,turns:4,startSeat:0},{winner:0,turns:5,startSeat:1}],
    }]}))}
}

function expandedLocalTournament() {
  const bots=Array.from({length:13},(_,index)=>({
    id:'local-pioneer-'+(index+1),name:'Pioneer pilot '+(index+1),archetype:'pioneer-archetype-'+(index+1),
  }))
  const main=Array.from({length:20},(_,index)=>({name:'Fixture card '+(index+1),count:3}))
  const outcomes=(wins,losses)=>({wins,losses,draws:0})
  const rules=Array.from({length:160},(_,index)=>({
    id:'hold-'+index,title:'Preserve interaction before ending the turn',
    explanation:'Keep the available interaction for the opposing attack when the board shows pressure. '.repeat(7),
    decision:'priority',priority:index,when:{your_turn:false,step:'BEGIN_COMBAT'},then:{type:'pass'},
  }))
  const rounds=Array.from({length:4},(_,index)=>{
    const number=index+1
    const matches=[],cardWinrates=[]
    for (const [first,a] of bots.entries()) {
      for (const b of bots.slice(first+1)) {
        for (let match=0;match<120;match++) {
          matches.push({id:randomUUID(),a:a.id,b:b.id,winner:0,games:[
            {winner:0,turns:7,startSeat:match%2},{winner:1,turns:9,startSeat:1},{winner:0,turns:8,startSeat:0},
          ]})
        }
        for (const {name} of main) {
          cardWinrates.push({botId:a.id,opponentBotId:b.id,name,with:outcomes(70,45),without:outcomes(170,75)})
          cardWinrates.push({botId:b.id,opponentBotId:a.id,name,with:outcomes(45,70),without:outcomes(75,170)})
        }
      }
    }
    const versions=bots.map(({id,archetype})=>({
      botId:id,deck:{main,sideboard:[]},ruleset:{id,archetype,version:'r'+number,rules},
    }))
    return {number,matches,versions,cardWinrates}
  })
  return {version:2,localId:randomUUID(),name:'Thirteen Pioneer pilots',format:'Pioneer',bestOf:3,
    matchesPerPair:120,engineRevision:'fixture-local-pioneer',bots,rounds}
}

test('[BOT-LOCAL-AC-010] the public import route accepts the product body limit', async ()=>{
  const config=await readFile(new URL('../Caddyfile',import.meta.url),'utf8')
  const matcher=config.match(/@localBotTournamentImport\s*\{\s*method POST\s+path ([^\s]+)\s*\}/)
  assert.equal(matcher?.[1],tournaments+'/import')
  const bodyLimit=config.match(/handle @localBotTournamentImport\s*\{\s*request_body\s*\{\s*max_size (\d+)/)
  assert.equal(Number(bodyLimit?.[1]),importBytes)
})

test('[BOT-LOCAL-AC-010] validates a complete local league of 37,440 BO3 and bounds aggregate work', ()=>{
  const input=expandedLocalTournament()
  const bytes=Buffer.byteLength(JSON.stringify(input))
  assert.ok(bytes>16*1024*1024)
  assert.ok(bytes<=importBytes)
  assert.equal(importBytes,20*1024*1024)
  const normalized=normalizeLocalTournament(input)
  assert.deepEqual(normalized.rounds.map(round=>round.matches.length),[9360,9360,9360,9360])
  assert.equal(normalized.rounds[3].versions.length,13)
  assert.equal(normalized.rounds[3].versions[12].ruleset.version,'r4')
  assert.equal(normalized.rounds[3].cardWinrates.length,13*12*20)
  assert.throws(()=>normalizeLocalTournament({...input,matchesPerPair:121}),{status:400})
  const tooManyBots=[...input.bots,...Array.from({length:4},(_,n)=>({id:'extra-'+n,name:'Extra '+n,archetype:'Extra'}))]
  assert.throws(()=>normalizeLocalTournament({...input,bots:tooManyBots}),{status:400})
  const fiveRounds=[...input.rounds,{...input.rounds[0],number:5}]
  assert.throws(()=>normalizeLocalTournament({...input,rounds:fiveRounds}), /40,000/)
  const incomplete=structuredClone(input)
  incomplete.rounds[3].matches.pop()
  assert.throws(()=>normalizeLocalTournament(incomplete),/incomplete/)
})

test('[BOT-LOCAL-AC-010] migrates legacy caps twice and imports the expanded local league idempotently',
  {skip:!databaseUrl},async t=>{
    const f=await fixture(t)
    await f.db.query(`
      ALTER TABLE bot_local_tournaments DROP CONSTRAINT bot_local_tournaments_matches_per_pair_range;
      ALTER TABLE bot_local_tournaments ADD CHECK (matches_per_pair BETWEEN 1 AND 100);
      ALTER TABLE bot_local_entries DROP CONSTRAINT bot_local_entries_seat_range;
      ALTER TABLE bot_local_entries ADD CHECK (seat BETWEEN 1 AND 8);
    `)
    const schema=await readFile(new URL('./bot-tournaments-local-schema.sql',import.meta.url),'utf8')
    await f.db.query(schema)
    await f.db.query(schema)
    const input=expandedLocalTournament()
    const importUrl=tournaments+'/import'
    const started=performance.now()
    const first=await f.request(importUrl,f.staff,input)
    assert.equal(first.status,201)
    const {tournamentId}=await first.json()
    const elapsed=Math.round(performance.now()-started)
    t.diagnostic('Expanded local import: '+Buffer.byteLength(JSON.stringify(input))+' bytes, '+elapsed+' ms')
    const again=await f.request(importUrl,f.staff,input)
    assert.equal(again.status,200)
    assert.equal((await again.json()).tournamentId,tournamentId)
    const {rows:[counts]}=await f.db.query(`SELECT
      (SELECT count(*)::int FROM bot_local_entries WHERE tournament_id=$1) AS seats,
      (SELECT count(*)::int FROM bot_local_series WHERE tournament_id=$1) AS series,
      (SELECT count(*)::int FROM bot_local_games WHERE tournament_id=$1) AS games,
      (SELECT count(*)::int FROM bot_local_round_versions WHERE tournament_id=$1) AS versions,
      (SELECT count(*)::int FROM bot_local_card_winrates WHERE tournament_id=$1) AS card_stats`,[tournamentId])
    assert.deepEqual(counts,{seats:13,series:37_440,games:112_320,versions:52,card_stats:12_480})
    const final=await(await f.request(tournaments+'/'+tournamentId+'/rounds/4?view=summary')).json()
    assert.equal(final.pairings.length,78)
    assert.ok(final.pairings.every(pairing=>pairing.aWins+pairing.bWins===120))
    assert.equal(final.versions.length,13)
    assert.equal(await createBotTournamentService(f.db).claimBotTournamentJob('local-import',60,'fixture-sha'),null)
  })

function localReplay(encoding='gzip') {
  const view={players:[{playerId:'red',name:'Mono Red'},{playerId:'black',name:'Waste Not'}],watchedHands:{red:{},black:{}}}
  const page=(firstCursor,events)=>{
    const raw=Buffer.from(JSON.stringify({events}))
    const data=encoding==='zstd'?zstdCompressSync(raw):gzipSync(raw)
    return {firstCursor,frameCount:events.length,rawBytes:raw.length,sha256:createHash('sha256').update(data).digest('hex'),
      data:data.toString('base64'),...(encoding==='zstd'&&{encoding})}
  }
  return {artifact:{frameCount:3,decisionCount:1,basePolicy:'playmat-rust-quick'},pages:[
    page(0,[{cursor:0,t:0,kind:'opening',view},
      {cursor:1,t:1,kind:'decision',view,decision:{id:1,actor:'Mono Red',actor_seat:0,actor_player_id:'red',title:'Reserve removal'}}]),
    page(2,[{cursor:2,t:2,kind:'final',view}]),
  ]}
}

test('[BOT-LOCAL-AC-001] imports a completed tournament with account-owned bots and no worker jobs', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const input=localTournament()
  const importUrl=tournaments+'/import'
  assert.equal((await f.request(importUrl,{},input)).status,401)
  assert.equal((await f.request(importUrl,f.library,input)).status,403)
  assert.equal((await f.request(importUrl,f.manage,input)).status,403)
  const bad=structuredClone(input)
  bad.rounds[2].matches[0].games[1].winner=1
  assert.equal((await f.request(importUrl,f.staff,bad)).status,400)
  assert.equal((await f.request(importUrl,f.staff,{...input,ownerId:randomUUID()})).status,400)
  assert.deepEqual((await (await f.request(botRoute,f.library)).json()).bots,[])

  const response=await f.request(importUrl,f.staff,input)
  assert.equal(response.status,201)
  const { tournamentId,source,publicUrl }=await response.json()
  assert.equal(source,'local')
  assert.equal(publicUrl,'/tournaments/bots/'+tournamentId)
  const retry=await f.request(importUrl,f.staff,input)
  assert.equal(retry.status,200)
  assert.equal((await retry.json()).tournamentId,tournamentId)
  assert.equal((await f.request(importUrl,f.staff,{...input,name:'Different'})).status,409)

  const base=tournaments+'/'+tournamentId
  const detail=await (await f.request(base)).json()
  assert.equal(detail.source,'local')
  assert.equal(detail.status,'finished')
  assert.equal(detail.roundNumber,3)
  assert.equal(detail.standings[0].name,'Mono Red')
  assert.equal(detail.standings[0].wins,1)
  assert.equal((await (await f.request(tournaments)).json()).tournaments[0].id,tournamentId)
  const round=await (await f.request(base+'/rounds/3')).json()
  assert.deepEqual(round.versions,[])
  assert.equal(round.pairings[0].aWins,1)
  assert.deepEqual((await (await f.request(botRoute,f.library)).json()).bots.map(b=>[b.name,b.latestVersionId]).sort(),
    [['Mono Red',null],['Waste Not',null]])
  assert.equal(await createBotTournamentService(f.db).claimBotTournamentJob('local-import',60,'local-sha'),null)

  const reversed=localTournament()
  for (const round of reversed.rounds) {
    const match=round.matches[0]
    match.a='black'; match.b='red'; match.winner=1
    match.games=match.games.map(game=>({...game,winner:1,startSeat:1-game.startSeat}))
  }
  const sameOwner=await f.request(importUrl,f.staff,reversed)
  assert.equal(sameOwner.status,201)
  const nextUrl=tournaments+'/'+(await sameOwner.json()).tournamentId
  const next=await (await f.request(nextUrl)).json()
  assert.deepEqual(next.entries,detail.entries)
  assert.equal(next.standings[0].name,'Mono Red')
  const conflictBot=localTournament()
  conflictBot.bots[1].archetype='Different'
  assert.equal((await f.request(importUrl,f.staff,conflictBot)).status,409)

  // The same local ID is independent for another account.
  const other=await f.addStaff('OtherOwner')
  const independent=await f.request(importUrl,other,input)
  assert.equal(independent.status,201)
  assert.notEqual((await independent.json()).tournamentId,tournamentId)
  const otherBots=(await (await f.request(botRoute,other)).json()).bots
  assert.equal(otherBots.some(bot=>detail.entries.some(entry=>entry.botId===bot.id)),false)
  assert.equal((await f.request(botRoute+'/'+detail.entries[0].botId,other)).status,404)
})


test('adds frozen strategies to an imported local tournament without invalidating its results or replays', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const baseInput=localTournament()
  baseInput.version=2
  baseInput.rounds=baseInput.rounds.slice(0,2)
  baseInput.rounds[1].engineRevision='fixture-final-sha'
  const importRoute=tournaments+'/import'
  const created=await f.request(importRoute,f.staff,baseInput)
  assert.equal(created.status,201)
  const {tournamentId}=await created.json()
  const route=tournaments+'/'+tournamentId
  const {id}=baseInput.rounds[0].matches[0]
  const replayRoute=route+'/games/'+id+'-g1'
  assert.equal((await f.request(replayRoute+'/replay',f.staff,localReplay())).status,200)
  const roundBefore=await (await f.request(route+'/rounds/1')).json()
  assert.deepEqual(roundBefore.versions,[])

  const input=structuredClone(baseInput)
  for (const round of input.rounds) {
    round.versions=input.bots.map(bot=>({
      botId:bot.id,...formatOnly(bot.archetype),
      ruleset:{archetype:bot.archetype,rules:[{round:round.number}]},
    }))
    round.cardWinrates=[]
  }
  const check=await backfillLocalTournamentStrategies(f.db,tournamentId,baseInput.localId,input)
  assert.deepEqual(check,{tournamentId,rounds:2,versions:4,existing:0,inserted:0})
  assert.deepEqual((await (await f.request(route+'/rounds/1')).json()).versions,[])
  assert.equal((await f.request(importRoute,f.staff,input)).status,409)
  const wrongResult=structuredClone(input)
  wrongResult.rounds[0].matches[0].games[0].turns++
  await assert.rejects(backfillLocalTournamentStrategies(f.db,tournamentId,baseInput.localId,wrongResult,{apply:true}),/scoreboard/)
  await assert.rejects(backfillLocalTournamentStrategies(f.db,tournamentId,randomUUID(),input,{apply:true}),/local ID/)
  await assert.rejects(backfillLocalTournamentStrategies(f.db,randomUUID(),baseInput.localId,input,{apply:true}),/tournament/)
  const incomplete=structuredClone(input)
  delete incomplete.rounds[1].versions
  await assert.rejects(backfillLocalTournamentStrategies(f.db,tournamentId,baseInput.localId,incomplete,{apply:true}),/every round/)
  assert.deepEqual((await (await f.request(route+'/rounds/1')).json()).versions,[])

  const apply=async (payload=input)=>backfillLocalTournamentStrategies(f.db,tournamentId,baseInput.localId,payload,{apply:true})
  assert.deepEqual(await apply(),{tournamentId,rounds:2,versions:4,existing:0,inserted:4})
  assert.deepEqual(await apply(),{tournamentId,rounds:2,versions:4,existing:4,inserted:0})
  for (const number of [1,2]) {
    const round=await (await f.request(route+'/rounds/'+number)).json()
    assert.equal(round.versions.length,2)
    for (const version of round.versions) {
      assert.deepEqual(version.deck.main,[{name:'Mountain',count:60}])
      assert.deepEqual(version.ruleset.rules,[{round:number}])
      assert.equal(version.engineRevision,number===1?'local-sha':'fixture-final-sha')
    }
    assert.deepEqual(round.pairings,roundBefore.pairings)
  }
  const conflict=structuredClone(input)
  conflict.rounds[1].versions[1].ruleset.rules=[{round:3}]
  await assert.rejects(apply(conflict),/different strategy/)
  const failedWrite=await f.db.query('SELECT COUNT(*)::int AS n FROM ruleset_bot_versions')
  assert.equal(failedWrite.rows[0].n,4)

  const resultRetry=await f.request(importRoute,f.staff,baseInput)
  assert.equal(resultRetry.status,200)
  assert.equal((await resultRetry.json()).tournamentId,tournamentId)
  assert.equal((await (await f.request(replayRoute)).json()).replayAvailable,true)
  assert.equal((await f.request(replayRoute+'/replay',f.staff,localReplay())).status,200)
})


test('[BOT-LOCAL-AC-008] attaches bounded auth-only replay batches and resumes after a partial write', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const input=localTournament()
  const imported=await f.request(tournaments+'/import',f.staff,input)
  assert.equal(imported.status,201)
  const {tournamentId,replayBatchSize}=await imported.json()
  assert.equal(replayBatchSize,8)
  const reused=await f.request(tournaments+'/import',f.staff,input)
  assert.equal(reused.status,200)
  assert.equal((await reused.json()).replayBatchSize,8)

  const base=tournaments+'/'+tournamentId
  const url=base+'/replays'
  const replays=input.rounds.flatMap(({matches:[series]})=>series.games.map((_,index)=>({
    gameId:series.id+'-g'+(index+1),...localReplay(index===0?'zstd':'gzip'),
  })))
  const batch={replays:replays.slice(0,2)}
  const other=await f.addStaff('BatchOtherOwner')
  const attached=async index=>await (await f.request(base+'/games/'+replays[index].gameId)).json()
  assert.equal((await f.request(url,{},batch)).status,401)
  assert.equal((await f.request(url,f.library,batch)).status,403)
  assert.equal((await f.request(url,other,batch)).status,404)
  assert.equal((await f.request(url,f.staff,{replays:[]})).status,400)
  assert.equal((await f.request(url,f.staff,{replays:Array(9).fill(replays[0])})).status,400)
  assert.equal((await f.request(url,f.staff,{replays:[replays[0],{...replays[0],gameId:replays[0].gameId.toUpperCase()}]})).status,400)
  assert.equal((await f.request(url,f.staff,{replays:batch.replays,padding:'x'.repeat(16*1024*1024)})).status,413)
  assert.equal(f.storePutAttempts,0)

  f.allowStorageWrites(1)
  const interrupted=await f.request(url,f.staff,batch)
  assert.equal(interrupted.status,503)
  assert.deepEqual(await interrupted.json(),{error:'Simulation service unavailable',failedIndex:1})
  assert.equal(f.storePutAttempts,2)
  assert.equal((await attached(0)).replayAvailable,true)
  assert.equal((await attached(1)).replayAvailable,false)

  f.allowStorageWrites(Infinity)
  for (let attempt=0;attempt<2;attempt++) {
    const response=await f.request(url,f.staff,batch)
    assert.equal(response.status,200)
    assert.deepEqual(await response.json(),{replays:batch.replays.map(({gameId})=>({gameId,replayAvailable:true}))})
    assert.equal(f.storePutAttempts,3,'successfully persisted objects are not written again')
  }
  assert.equal((await attached(1)).replayAvailable,true)
  const invalidReplay=structuredClone(replays[2])
  invalidReplay.pages[0].sha256='a'.repeat(64)
  const rejected=await f.request(url,f.staff,{replays:[replays[0],invalidReplay,replays[3]]})
  assert.equal(rejected.status,400)
  assert.deepEqual(await rejected.json(),{error:'Replay page checksum does not match',failedIndex:1})
  assert.equal((await attached(2)).replayAvailable,false)
  assert.equal((await attached(3)).replayAvailable,false)
  const mismatch={...replays[0],artifact:{...replays[0].artifact,basePolicy:'Other'}}
  const conflict=await f.request(url,f.staff,{replays:[mismatch,replays[3]]})
  assert.equal(conflict.status,409)
  assert.equal((await conflict.json()).failedIndex,0)
  assert.equal(f.storePutAttempts,3)
})

test('[BOT-LOCAL-AC-002] attaches replay pages once, then serves the verified game without a worker', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const input=localTournament()
  const {tournamentId}=await (await f.request(tournaments+'/import',f.staff,input)).json()
  const base=tournaments+'/'+tournamentId
  const gameId=input.rounds[0].matches[0].id+'-g1'
  const game=base+'/games/'+gameId
  const other=await f.addStaff('OtherOwner')
  const body=localReplay()
  assert.equal((await (await f.request(game)).json()).replayAvailable,false)
  assert.equal((await f.request(game+'/replay',other,body)).status,404)
  const corrupt=structuredClone(body)
  corrupt.pages[0].sha256='a'.repeat(64)
  assert.equal((await f.request(game+'/replay',f.staff,corrupt)).status,400)
  assert.equal(f.pages.size,0)
  f.setStorageAvailable(false)
  assert.equal((await f.request(game+'/replay',f.staff,body)).status,503)
  assert.equal((await (await f.request(game)).json()).replayAvailable,false)
  f.setStorageAvailable(true)
  assert.equal((await f.request(game+'/replay',f.staff,body)).status,200)
  await f.db.query('ALTER TABLE bot_local_replays DROP COLUMN encoding')
  await f.db.query(await readFile(new URL('./bot-tournaments-local-schema.sql',import.meta.url),'utf8'))
  assert.equal((await f.request(game+'/replay',f.staff,body)).status,200)
  assert.equal((await f.request(game+'/replay',f.staff,{...body,artifact:{...body.artifact,basePolicy:'Different'}})).status,409)
  assert.equal(f.pages.size,1,'one object stores the whole game')
  const listing=await (await f.request(base+'/rounds/1/games?limit=1')).json()
  assert.equal(listing.games[0].id,gameId)
  assert.equal(listing.games[0].replayAvailable,true)
  const second=await (await f.request(base+'/rounds/1/games?after='+listing.nextCursor)).json()
  assert.equal(second.games[0].result.turns,5)
  assert.equal(second.games[0].replayAvailable,false)
  const manifest=await (await f.request(game+'?includeDownloadUrls=1')).json()
  assert.equal(manifest.artifact.frameCount,3)
  assert.equal(manifest.artifact.encoding,'gzip')
  for (const [index,{artifact}] of manifest.pages.entries()) {
    assert.equal(artifact.encoding,'gzip')
    assert.equal(artifact.signedDownloadUrl,undefined)
    const response=await f.request(artifact.url)
    assert.equal(response.status,200)
    assert.equal(response.headers.get('content-type'),'application/gzip')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(body.pages[index].data,'base64'))
  }
  assert.equal((await f.request(game+'/reproduction')).status,404)
})

test('[BOT-LOCAL-AC-004] stores bounded Zstd replay pages, while omitted encoding remains gzip', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const input=localTournament()
  const {tournamentId}=await (await f.request(tournaments+'/import',f.staff,input)).json()
  const game=`${tournaments}/${tournamentId}/games/${input.rounds[0].matches[0].id}-g1`
  const replay=localReplay('zstd')
  const expected=localReplay()
  for (const invalid of [
    [replay.pages[0],expected.pages[1]],
    [{...replay.pages[0],rawBytes:10},replay.pages[1]],
    [{...replay.pages[0],rawBytes:replay.pages[0].rawBytes+1},replay.pages[1]],
    [{...expected.pages[0],rawBytes:10},expected.pages[1]],
    [{...replay.pages[0],encoding:'zip'},replay.pages[1]],
    [{...expected.pages[0],encoding:'zstd'},replay.pages[1]],
  ]) {
    const response=await f.request(game+'/replay',f.staff,{...replay,pages:invalid})
    assert.equal(response.status,400)
    assert.doesNotMatch(await response.text(),/[A-Za-z0-9+/]{80,}/)
  }
  assert.equal(f.pages.size,0)
  assert.equal((await f.request(game+'/replay',f.staff,replay)).status,200)
  assert.equal((await f.request(game+'/replay',f.staff,replay)).status,200)
  assert.equal(f.pages.size,1)
  const manifest=await (await f.request(game)).json()
  assert.equal(manifest.artifact.encoding,'zstd')
  for (const [index,{artifact}] of manifest.pages.entries()) {
    assert.equal(artifact.encoding,'zstd')
    const response=await f.request(artifact.downloadUrl)
    assert.equal(response.status,200)
    assert.equal(response.headers.get('content-type'),'application/zstd')
    const bytes=Buffer.from(await response.arrayBuffer())
    assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256)
    assert.equal(zstdDecompressSync(bytes).length,artifact.rawBytes)
    assert.deepEqual(bytes,Buffer.from(replay.pages[index].data,'base64'))
  }
})

test('[BOT-LOCAL-AC-003] six local rounds preserve frozen decks, final winners and game win-rate cohorts', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const old=localTournament()
  const input={...old,version:2,rounds:Array.from({length:6},(_,index)=>{
    const number=index+1
    const wins=number===6?1:0
    const report={botId:'red',opponentBotId:'black',with:{wins:1,losses:0,draws:0},without:{wins:0,losses:0,draws:0}}
    return {number,...(number===1&&{engineRevision:'practice-sha'}),matches:[{id:randomUUID(),a:'red',b:'black',winner:wins,games:[
      {winner:wins,turns:8,startSeat:0},{winner:wins,turns:9,startSeat:1-wins},
    ]}],versions:old.bots.map(({id,archetype})=>({botId:id,
      deck:{main:[{name:id==='red'?'Mountain':'Swamp',count:60}],
        sideboard:id==='red'&&number===6?[{name:'Abrade',count:2},{name:'Yorion, Sky Nomad',count:1}]:[],
        ...(id==='red'&&number===6&&{companion:'Yorion, Sky Nomad'})},
      ruleset:{id,archetype,version:id==='red'&&number===6?'final':'v1',rules:[]},
    })),...(number===1&&{cardWinrates:[{...report,name:'Mountain'},{...report,name:'Shock'}]})}
  })}
  const unsupported=structuredClone(input)
  unsupported.version=1
  assert.equal((await f.request(tournaments+'/import',f.staff,unsupported)).status,400)
  const impossible=structuredClone(input)
  impossible.rounds[0].cardWinrates[0].with.wins=3
  assert.equal((await f.request(tournaments+'/import',f.staff,impossible)).status,400)
  const duplicate=structuredClone(input)
  duplicate.rounds[0].versions[1].botId='red'
  assert.equal((await f.request(tournaments+'/import',f.staff,duplicate)).status,400)

  const response=await f.request(tournaments+'/import',f.staff,input)
  assert.equal(response.status,201)
  const {tournamentId}=await response.json()
  const base=tournaments+'/'+tournamentId
  const {rounds,entries,standings,roundNumber}=await (await f.request(base)).json()
  assert.equal(roundNumber,6)
  assert.deepEqual(rounds.map(round=>round.kind),['practice','practice','practice','practice','practice','final'])
  assert.equal(standings[0].name,'Waste Not')
  const [red,black]=entries
  assert.ok(red.versionId)
  const final=await (await f.request(base+'/rounds/6')).json()
  assert.equal(final.versions[0].versionId,red.versionId)
  assert.equal(final.versions[0].ruleset.version,'final')
  assert.deepEqual(final.versions[0].deck.sideboard,[{name:'Abrade',count:2},{name:'Yorion, Sky Nomad',count:1}])
  assert.equal(final.versions[0].deck.companion,'Yorion, Sky Nomad')
  const firstVersion=await (await f.request(base+'/rounds/1?view=summary&botId='+red.botId)).json()
  assert.equal(firstVersion.engineRevision,'practice-sha')
  assert.equal(firstVersion.versions[0].engineRevision,'practice-sha')
  assert.equal(final.engineRevision,'local-sha')
  const practiceGame=base+'/games/'+input.rounds[0].matches[0].id+'-g1'
  assert.equal((await f.request(practiceGame+'/replay',f.staff,localReplay('zstd'))).status,200)
  const practiceReplay=await (await f.request(practiceGame)).json()
  assert.equal(practiceReplay.artifact.engineRevision,'practice-sha')
  assert.equal(firstVersion.versions.length,1)
  assert.notEqual(firstVersion.versions[0].versionId,red.versionId)
  assert.equal(firstVersion.versions[0].deck,undefined)
  const finalGames=await (await f.request(base+'/rounds/6/games')).json()
  assert.equal(finalGames.games[0].bots[0].versionId,red.versionId)
  assert.equal((await f.request(base+'/rounds/7/games')).status,404)

  const stats=base+'/rounds/1/card-winrates?botId='+red.botId+'&opponentBotId='+black.botId+'&limit=1'
  const page=await (await f.request(stats)).json()
  assert.deepEqual(page.cards,[{name:'Mountain',with:{wins:1,losses:0,draws:0},
    without:{wins:0,losses:0,draws:0},unknown:{wins:1,losses:0,draws:0}}])
  const rest=await (await f.request(stats+'&after='+encodeURIComponent(page.nextCursor))).json()
  assert.equal(rest.cards[0].name,'Shock')
  assert.equal(rest.nextCursor,null)
  assert.equal((await f.request(base+'/rounds/1/card-winrates?botId='+black.botId+
    '&after='+encodeURIComponent(page.nextCursor))).status,400)
  const listing=await (await f.request(tournaments)).json()
  assert.deepEqual(listing.tournaments[0].winners,[{botId:black.botId,name:'Waste Not',archetype:'Black',
    series:{wins:1,losses:0,draws:0},games:{wins:2,losses:0,draws:0}}])
  assert.equal((await f.request(tournaments+'/import',f.staff,input)).status,200)
  assert.equal(await createBotTournamentService(f.db).claimBotTournamentJob('local-import',60,'local-sha'),null)
})

test('[BOT-LOCAL-AC-009] local game counts, series totals, filtered replay indexes and global card win rates', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const game=(winner,startSeat)=>({winner,turns:6,startSeat})
  const cohort=(wins,losses,draws)=>({wins,losses,draws})
  const matches=[
    // Seat order is red, black, green; reversed series are normalized to that order.
    {a:'black',b:'red',winner:1,games:[game(1,0),game(null,0),game(1,0)]},
    {a:'red',b:'black',winner:1,games:[game(0,0),game(1,1),game(1,0)]},
    {a:'red',b:'green',winner:0,games:[game(0,0),game(0,1)]},
    {a:'green',b:'red',winner:0,games:[game(0,1),game(0,1)]},
    {a:'black',b:'green',winner:0,games:[game(0,0),game(0,1)]},
    {a:'green',b:'black',winner:1,games:[game(1,0),game(1,0)]},
  ].map(match=>({id:randomUUID(),...match}))
  const input={version:2,localId:randomUUID(),name:'Three bots',format:'Pioneer',bestOf:3,matchesPerPair:2,engineRevision:'local-sha',
    bots:[{id:'red',name:'Mono Red',archetype:'Burn'},{id:'black',name:'Waste Not',archetype:'Black'},{id:'green',name:'Ramp',archetype:'Green'}],
    rounds:[{number:1,matches,cardWinrates:[
      {botId:'red',opponentBotId:'black',name:'Shock',with:cohort(1,0,0),without:cohort(0,1,0)},
      {botId:'black',opponentBotId:'red',name:'shock',with:cohort(1,0,0),without:cohort(0,0,0)},
      {botId:'green',opponentBotId:'black',name:'Mountain',with:cohort(0,1,0),without:cohort(0,0,0)},
      {botId:'red',opponentBotId:'green',name:'Mountain',with:cohort(1,1,0),without:cohort(0,0,0)},
    ]}]}
  const imported=await f.request(tournaments+'/import',f.staff,input)
  assert.equal(imported.status,201)
  const {tournamentId}=await imported.json()
  const base=tournaments+'/'+tournamentId
  const detail=await (await f.request(base)).json()
  const [red,black,green]=detail.entries.map(entry=>entry.botId)

  const round=await (await f.request(base+'/rounds/1?view=summary')).json()
  assert.deepEqual(round.pairings.map(({a,b,aWins,bWins,draws,games})=>({a,b,aWins,bWins,draws,games})),[
    {a:red,b:black,aWins:1,bWins:1,draws:0,games:{aWins:3,bWins:2,draws:1}},
    {a:red,b:green,aWins:1,bWins:1,draws:0,games:{aWins:2,bWins:2,draws:0}},
    {a:black,b:green,aWins:2,bWins:0,draws:0,games:{aWins:4,bWins:0,draws:0}},
  ])
  const totals=Object.fromEntries(detail.standings.map(({botId,wins,losses,draws,series,games})=>[botId,{wins,losses,draws,series,games}]))
  assert.deepEqual(totals,{
    [red]:{wins:0,losses:0,draws:2,series:cohort(2,2,0),games:cohort(5,4,1)},
    [black]:{wins:1,losses:0,draws:1,series:cohort(3,1,0),games:cohort(6,3,1)},
    [green]:{wins:0,losses:1,draws:1,series:cohort(1,3,0),games:cohort(2,6,0)},
  })
  assert.equal(detail.standings[0].botId,black)
  assert.equal(detail.standings[0].rank,1)

  const summary=(await (await f.request(tournaments)).json()).tournaments.find(item=>item.id===tournamentId)
  assert.deepEqual(summary.winners,[{botId:black,name:'Waste Not',archetype:'Black',series:cohort(3,1,0),games:cohort(6,3,1)}])
  assert.deepEqual(summary.entries,[{botId:red,name:'Mono Red',archetype:'Burn'},{botId:black,name:'Waste Not',archetype:'Black'},
    {botId:green,name:'Ramp',archetype:'Green'}])

  const gamesUrl=base+'/rounds/1/games'
  const all=(await (await f.request(gamesUrl+'?limit=100')).json()).games
  assert.equal(all.length,14)
  assert.deepEqual(all.slice(0,3).map(item=>item.winnerBotId),[red,null,red])
  assert.deepEqual(all.slice(3,6).map(item=>item.winnerBotId),[red,black,black])
  async function pages(query,limit) {
    const ids=[]
    let after=null
    do {
      const response=await f.request(gamesUrl+'?'+query+'&limit='+limit+(after?'&after='+after:''))
      assert.equal(response.status,200)
      const page=await response.json()
      assert.ok(page.games.length<=limit)
      ids.push(...page.games.map(item=>item.id))
      after=page.nextCursor
    } while (after)
    return ids
  }
  const between=(item,...bots)=>bots.every(bot=>item.bots.some(entry=>entry.id===bot))
  const pair=all.filter(item=>between(item,red,black)).map(item=>item.id)
  assert.equal(pair.length,6)
  assert.deepEqual(await pages(`botId=${red}&opponentBotId=${black}`,4),pair)
  assert.deepEqual(await pages(`botId=${black}&opponentBotId=${red}`,5),pair)
  const withGreen=all.filter(item=>between(item,green)).map(item=>item.id)
  assert.equal(withGreen.length,8)
  assert.deepEqual(await pages(`botId=${green}`,3),withGreen)
  assert.deepEqual(await pages(`opponentBotId=${green}`,8),withGreen)
  assert.deepEqual((await (await f.request(gamesUrl+`?botId=${randomUUID()}`)).json()).games,[])
  for (const query of ['botId=unknown',`botId=${red}&opponentBotId=${red}`,`opponentBotId=`])
    assert.equal((await f.request(gamesUrl+'?'+query)).status,400,query)
  const manifest=await (await f.request(base+'/games/'+all[1].id)).json()
  assert.equal(manifest.winnerBotId,null)

  const stats=base+'/rounds/1/card-winrates'
  const read=async query=>{
    const response=await f.request(stats+query)
    assert.equal(response.status,200,query)
    return response.json()
  }
  const lowerNames=cards=>cards.map(card=>({...card,name:card.name.toLowerCase()}))
  const global=await read('')
  assert.deepEqual(lowerNames(global.cards),[
    {name:'mountain',with:cohort(1,2,0),without:cohort(0,0,0),unknown:cohort(1,4,0)},
    {name:'shock',with:cohort(2,0,0),without:cohort(0,1,0),unknown:cohort(3,4,2)},
  ])
  assert.equal(global.nextCursor,null)
  assert.deepEqual(lowerNames((await read('?opponentBotId='+black)).cards),[
    {name:'mountain',with:cohort(0,1,0),without:cohort(0,0,0),unknown:cohort(0,3,0)},
    {name:'shock',with:cohort(1,0,0),without:cohort(0,1,0),unknown:cohort(2,1,1)},
  ])
  assert.deepEqual((await read('?botId='+red)).cards.map(card=>card.name),['Mountain','Shock'])
  const first=await read('?limit=1')
  assert.equal(first.cards[0].name.toLowerCase(),'mountain')
  const cursor='&after='+encodeURIComponent(first.nextCursor)
  assert.equal((await read('?limit=1'+cursor)).cards[0].name.toLowerCase(),'shock')
  for (const scope of ['?botId='+red,'?opponentBotId='+black,`?botId=${red}&opponentBotId=${black}`])
    assert.equal((await f.request(stats+scope+cursor)).status,400,scope)
  const scoped=await read('?opponentBotId='+black+'&limit=1')
  assert.equal((await f.request(stats+'?limit=1&after='+encodeURIComponent(scoped.nextCursor))).status,400)
  assert.equal((await read('?opponentBotId='+black+'&limit=1&after='+encodeURIComponent(scoped.nextCursor))).cards[0].name,'Shock')
  assert.equal((await read('?limit=500')).cards.length,2)
  for (const query of ['?limit=501','?botId=unknown',`?botId=${red}&opponentBotId=${red}`,'?opponentBotId=bad'])
    assert.equal((await f.request(stats+query)).status,400,query)
  assert.equal((await f.request(stats+'?opponentBotId='+randomUUID())).status,404)
})

test('[BOT-CHALLENGE-AC-001] a public frozen bot plays against a pasted deck in an isolated ephemeral session', {skip:!databaseUrl}, async t=>{
  const directory=await mkdtemp(join(tmpdir(),'playmat-challenge-engine-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const binary=join(directory,'challenge.cjs')
  await writeFile(binary,`#!${process.execPath}
const readline=require('node:readline')
const lines=readline.createInterface({input:process.stdin})
let initial=true
for (const arg of process.argv.slice(2)) if (arg!=='--challenge') process.exit(1)
lines.on('line',line=>{
 const input=JSON.parse(line)
 if (initial) {
   if (input.decks[0].main.Mountain!==60 || input.rulesets[1].version!=='final' || input.archetypes[1]!=='Black') process.exit(2)
   initial=false
   console.log(JSON.stringify({type:'decision',id:5,decision:'priority',seed:666,
     view:{myPlayerId:'P0',players:[{playerId:'P0',life:20},{playerId:'P1',life:20,hand:['test hidden']}],
       myHand:{},watchedHands:{P1:['test hidden']},opponentHands:{P1:['test hidden']}},
     context:{source_card:'Mountain',opponent_hand:['test hidden']},
     options:[{id:'pass',type:'pass',privateOption:'test hidden'}]}))
   if (input.first===1) setTimeout(()=>process.exit(0),250)
 } else {
   if (input.id!==5 || input.option!=='pass') process.exit(3)
   const board={myPlayerId:'P0',players:[{playerId:'P0',life:20},{playerId:'P1',life:0}],myHand:{},opponentHands:{P1:['test hidden']}}
   console.log(JSON.stringify({type:'step',view:board,decision:{id:9,seat:1,decision:'priority',rule_id:null,
     observation:{own_hand:['Bot card'],opponent_life:3,secret:'test hidden'},options:[{id:'a',type:'cast',card:'Shock'}],
     chosen:{id:'a',type:'cast',card:'Shock'},fallback:true,excluded_by:[]}}))
   console.log(JSON.stringify({type:'step',view:board}))
   console.log(JSON.stringify({type:'finished',status:'complete',winner:1,turns:10}))
   lines.close()
 }
})
`,{mode:0o700})
  const f=await fixture(t,{botChallenge:{binary,maxActive:1}})
  const input=localTournament()
  input.version=2
  input.rounds.at(-1).versions=input.bots.map(({id,archetype})=>({botId:id,...formatOnly(archetype),
    ruleset:{id,archetype,version:'final',rules:[]}}))
  const imported=await (await f.request(tournaments+'/import',f.staff,input)).json()
  const tournament=await (await f.request(tournaments+'/'+imported.tournamentId)).json()
  const bot=tournament.entries[1]
  const challenge=botRoute+'/'+bot.botId+'/challenge'
  const card=await (await f.request(challenge+'?versionId='+bot.versionId)).json()
  assert.deepEqual(card,{botId:bot.botId,name:'Waste Not',archetype:'Black',versionId:bot.versionId,format:'Pioneer'})
  const deck={main:[{name:'Mountain',count:60}],sideboard:[]}
  assert.equal((await f.request(challenge,{Origin:'https://example.test'},{deck})).status,403)
  assert.equal((await f.request(challenge,{}, {deck:{main:[],sideboard:[]}})).status,400)
  assert.equal((await f.request(challenge,{}, {deckId:'library-deck'})).status,401)
  const started=await f.request(challenge,{}, {deck,versionId:bot.versionId,first:0})
  assert.equal(started.status,201,started.status===201?'':await started.clone().text())
  const cookie=started.headers.get('set-cookie')
  assert.ok(Boolean(cookie?.includes('HttpOnly') && cookie?.includes('SameSite=Strict')))
  const owner={Cookie:cookie.split(';')[0]}
  const {sessionId,state}=await started.json()
  assert.equal(state.id,5)
  assert.equal(state.type,'decision')
  assert.ok(!JSON.stringify(state).includes('test hidden'))
  assert.equal(state.seed,undefined)
  const session=challenge+'/'+sessionId
  assert.equal((await f.request(challenge,{}, {deck})).status,429)
  assert.equal((await f.request(session)).status,404)
  assert.equal((await f.request(session+'/action',{}, {id:5,option:'pass'})).status,404)
  assert.equal((await f.request(session+'/action',owner,{id:6,option:'pass'})).status,409)
  assert.equal((await f.request(session+'/action',owner,{id:5,option:'not-emitted'})).status,400)
  assert.deepEqual((await (await f.request(session,owner)).json()).state,state)
  const {steps,...finished}=(await (await f.request(session+'/action',owner,{id:5,option:'pass'})).json()).state
  assert.deepEqual(finished,{type:'finished',status:'complete',winner:1,turns:10})
  assert.equal(steps.length,2,'the bot\'s decision and the board after it')
  assert.ok(!JSON.stringify(steps).includes('test hidden'))
  assert.deepEqual(steps[1].view.opponentHands,{})
  assert.equal(steps[1].decision,undefined)
  assert.equal(steps[0].decision.actor,'Waste Not')
  assert.equal(steps[0].decision.selected,'Shock')
  assert.equal(steps[0].decision.provenance.kind,'base_policy')
  assert.deepEqual(steps[0].decision.context.opponent_life,3)
  assert.equal((await f.request(session+'/action',owner,{id:5,option:'pass'})).status,409)
  assert.equal((await f.request(session+'/close',owner,{})).status,200)
  assert.equal((await f.request(session,owner)).status,404)

  const interrupted=await f.request(challenge,owner,{deck,first:1})
  assert.equal(interrupted.status,201)
  const stale=challenge+'/'+(await interrupted.json()).sessionId
  let removed=false
  for (let attempt=0;attempt<12;attempt++) {
    if ((await f.request(stale,owner)).status===404) { removed=true; break }
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.equal(removed,true,'an exited engine releases its session while waiting on the visitor')
  assert.equal((await f.request(challenge,owner,{deck,first:0})).status,201)
})

test('[BOT-CHALLENGE-AC-002] a saved Pioneer deck can answer prompts from the real Rust challenge process',
  {skip:!databaseUrl||!challengeEngine},async t=>{
    const f=await fixture(t,{botChallenge:{binary:challengeEngine}})
    const input=localTournament()
    input.version=2
    input.rounds.at(-1).versions=input.bots.map(({id,archetype})=>({botId:id,
      deck:{main:[{name:id==='red'?'Mountain':'Swamp',count:60}],sideboard:[]},
      ruleset:{id,archetype,version:'final',rules:[]},
    }))
    const imported=await (await f.request(tournaments+'/import',f.staff,input)).json()
    const tournament=await (await f.request(tournaments+'/'+imported.tournamentId)).json()
    const black=tournament.entries[1]
    const challenge=botRoute+'/'+black.botId+'/challenge'
    await putDeck(f.db,f.owner,'challenge-library',{expectedRevision:0,name:'Library deck',format:'Pioneer',
      data:{cards:[{cardName:'Island',amount:60}],sideboard:[]}})
    const started=await f.request(challenge,f.browser,{deckId:'challenge-library',versionId:black.versionId,first:0})
    const reply=await started.json()
    assert.equal(started.status,201,reply.error)
    const cookie=started.headers.get('set-cookie')
    assert.ok(Boolean(cookie))
    const player={Cookie:f.browser.Cookie+'; '+cookie.split(';')[0]}
    const session=challenge+'/'+reply.sessionId
    let state=reply.state
    for (let prompt=0;prompt<5;prompt++) {
      assert.equal(state.type,'decision')
      assert.deepEqual(state.view.opponentHands,{})
      assert.deepEqual(state.view.watchedHands,{})
      assert.equal(state.view.players.length,2)
      const option=state.options.find(option=>['keep','pass'].includes(option.type)) ?? state.options[0]
      const action=await f.request(session+'/action',player,{id:state.id,option:option.id})
      const next=await action.json()
      assert.equal(action.status,200,next.error)
      assert.notEqual(next.state.id,state.id)
      state=next.state
    }
    assert.equal((await f.request(session+'/close',player,{})).status,200)
})

test('[BOT-CHALLENGE-AC-003] the real challenge streams the bot\'s turn and undoes the visitor\'s last action this turn',
  {skip:!databaseUrl||!challengeEngine},async t=>{
    const f=await fixture(t,{botChallenge:{binary:challengeEngine}})
    const input=localTournament()
    input.version=2
    input.rounds.at(-1).versions=input.bots.map(({id,archetype})=>({botId:id,
      deck:{main:id==='red'?[{name:'Mountain',count:56},{name:'Shock',count:4}]:[{name:'Swamp',count:60}],sideboard:[]},
      ruleset:{id,archetype,version:'final',rules:[{id:'keep',title:'Keep seven',explanation:'Keep.',decision:'mulligan',priority:5,then:{type:'keep'}}]},
    }))
    const imported=await (await f.request(tournaments+'/import',f.staff,input)).json()
    const tournament=await (await f.request(tournaments+'/'+imported.tournamentId)).json()
    const red=tournament.entries.find(entry=>entry.name!=='Waste Not')
    const challenge=botRoute+'/'+red.botId+'/challenge'
    const deck={main:[{name:'Island',count:60}],sideboard:[]}
    const started=await f.request(challenge,{}, {deck,versionId:red.versionId,first:0})
    const reply=await started.json()
    assert.equal(started.status,201,reply.error)
    const player={Cookie:started.headers.get('set-cookie').split(';')[0]}
    const session=challenge+'/'+reply.sessionId
    let current=reply, decisions=0, boards=0, undone=false
    for (let prompt=0;prompt<40 && current.state.type==='decision';prompt++) {
      const {state}=current
      for (const step of state.steps??[]) {
        assert.deepEqual(step.view.opponentHands,{})
        if (step.decision) {
          decisions++
          assert.equal(step.decision.actor_seat,1)
          assert.ok(step.decision.provenance.kind)
        } else boards++
      }
      const option=state.options.find(option=>['keep','pass'].includes(option.type)) ?? state.options[0]
      const action=await f.request(session+'/action',player,{id:state.id,option:option.id})
      const next=await action.json()
      assert.equal(action.status,200,next.error)
      if (!undone && next.undo===state.id && next.state.type==='decision') {
        const back=await f.request(session+'/undo',player,{id:state.id})
        const returned=await back.json()
        assert.equal(back.status,200,returned.error)
        assert.equal(returned.state.id,state.id)
        assert.equal(returned.state.steps,undefined)
        assert.deepEqual(returned.state.options.map(option=>option.id),state.options.map(option=>option.id))
        const again=await (await f.request(session+'/action',player,{id:state.id,option:option.id})).json()
        assert.equal(again.state.id,next.state.id,'the replayed game asks the same next question')
        assert.equal((await f.request(session+'/undo',player,{id:next.state.id})).status,409)
        undone=true
      }
      current=next
    }
    assert.ok(decisions>0,'the bot\'s mulligan and turns arrive as decisions')
    assert.ok(boards>0,'committed boards arrive between prompts')
    assert.ok(undone,'an action within the turn could be undone')
    assert.equal((await f.request(session+'/close',player,{})).status,200)
})

test('[BOT-CHALLENGE-AC-004] the real challenge is played with the board\'s calls: clicks, ignored clicks and undo',
  {skip:!databaseUrl||!challengeEngine},async t=>{
    const f=await fixture(t,{botChallenge:{binary:challengeEngine}})
    const input=localTournament()
    input.version=2
    input.rounds.at(-1).versions=input.bots.map(({id,archetype})=>({botId:id,
      deck:{main:[{name:id==='red'?'Mountain':'Swamp',count:60}],sideboard:[]},
      ruleset:{id,archetype,version:'final',rules:[]},
    }))
    const imported=await (await f.request(tournaments+'/import',f.staff,input)).json()
    const tournament=await (await f.request(tournaments+'/'+imported.tournamentId)).json()
    const black=tournament.entries.find(entry=>entry.name==='Waste Not')
    const challenge=botRoute+'/'+black.botId+'/challenge'
    const deck={main:[{name:'Mountain',count:30},{name:'Monastery Swiftspear',count:30}],sideboard:[]}
    // the seed is random: a hand with a Mountain and a Swiftspear keeps priority after the land, so the land can be undone
    let player,session,state,next
    const act=async body=>{
      const response=await f.request(session+'/action',player,body)
      const json=await response.json()
      return {status:response.status,...json}
    }
    for (let attempt=0; attempt<10; attempt++) {
      const started=await f.request(challenge,{},{deck,versionId:black.versionId,first:0})
      const reply=await started.json()
      assert.equal(started.status,201,reply.error)
      player={Cookie:started.headers.get('set-cookie').split(';')[0]}
      session=challenge+'/'+reply.sessionId
      state=reply.state
      if (attempt===0) {
        assert.equal(state.decision,'mulligan')
        assert.equal(state.board.method,'GAME_ASK')
        assert.equal(state.board.data.options.webPrompt,'mulligan')
        assert.match(state.view.myPlayerId,/^[0-9a-f-]{36}$/)
        for (const call of [{type:'action',value:'CONCEDE'},{type:'uuid',value:'B12'},{type:'boolean',value:'no'},{type:'mystery',value:1}])
          assert.equal((await act({id:state.id,call})).status,400,JSON.stringify(call))
      }
      const names=Object.values(state.view.myHand).map(card=>card.name)
      if (names.includes('Mountain') && names.includes('Monastery Swiftspear')) break
      assert.equal((await f.request(session+'/close',player,{})).status,200)
    }
    next=await act({id:state.id,call:{type:'boolean',value:false}})
    assert.equal(next.status,200,next.error)
    state=next.state
    while (state.type==='decision' && state.decision!=='priority') {
      next=await act({id:state.id,call:{type:'boolean',value:true}})
      assert.equal(next.status,200,next.error)
      state=next.state
    }
    assert.equal(state.board.method,'GAME_SELECT')
    const playable=Object.keys(state.view.canPlayObjects.objects)
    const land=playable.find(id=>state.view.myHand[id]?.name==='Mountain')
    assert.ok(land,'a Mountain in hand can be played')
    const played=await act({id:state.id,call:{type:'uuid',value:land}})
    assert.equal(played.status,200,played.error)
    assert.equal(played.state.view.players[0].battlefield[land]?.name,'Mountain','the land keeps its id on the battlefield')
    assert.equal(played.undo,state.id)
    // a click the game ignores is asked again, and an undo skips it
    const ignored=await act({id:played.state.id,call:{type:'uuid',value:'00000000-0000-4000-8000-000000000000'}})
    assert.equal(ignored.status,200,ignored.error)
    assert.equal(ignored.state.type,'decision')
    assert.equal(ignored.state.decision,played.state.decision)
    assert.equal(ignored.undo,state.id,'the ignored click is not the action an undo returns to')
    const back=await f.request(session+'/undo',player,{id:state.id})
    const undone=await back.json()
    assert.equal(back.status,200,undone.error)
    assert.equal(undone.state.id,state.id)
    assert.ok(undone.state.view.myHand[land],'the Mountain is back in hand')
    const again=await act({id:state.id,call:{type:'uuid',value:land}})
    assert.equal(again.state.id,played.state.id,'the replayed game asks the same next question')
    // F5 passes the turn: the bot's turn comes back as steps
    const passed=await act({id:again.state.id,call:{type:'action',value:'PASS_PRIORITY_UNTIL_NEXT_TURN'}})
    assert.equal(passed.status,200,passed.error)
    assert.ok(passed.state.type==='finished' || passed.state.view.turn>again.state.view.turn)
    assert.ok((passed.state.steps??[]).length>0)
    assert.equal((await f.request(session+'/close',player,{})).status,200)
})

test('[BOT-AC-006] exports exact reproduction inputs for a finished round only', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const {id}=await (await f.request(tournaments,f.staff,{name:'Reproduction',bestOf:3,capacity:2,matchesPerPair:1})).json()
  const sideboardPlan={id:'postboard',when:{opponent_is_archetype:'Control',opponent_has_played:['Opt']},in:{Island:1},out:{Mountain:1}}
  const inputs=[{
    deck:{main:[{name:'Mountain',count:60}],sideboard:[{name:'Island',count:1}]},
    ruleset:{id:'red',version:'v1',archetype:'Burn',rules:[],sideboard:[sideboardPlan]},
  },{
    deck:{main:[{name:'Island',count:60}],sideboard:[]},
    ruleset:{id:'blue',version:'v1',archetype:'Control',rules:[]},
  }]
  const entered=[]
  for (const input of inputs) {
    const {archetype}=input.ruleset
    const {id:botId}=await (await f.request(botRoute,f.library,{name:archetype,archetype})).json()
    const published=await (await f.request(`${botRoute}/${botId}/versions`,f.library,input)).json()
    assert.equal((await f.request(`${tournaments}/${id}/entries`,f.library,{botId,versionId:published.versionId})).status,201)
    entered.push(published)
  }
  assert.equal((await f.request(`${tournaments}/${id}/open`,f.browser,{})).status,200)
  await f.db.query('UPDATE bot_sim_jobs SET seed=37,start_seat=0 WHERE tournament_id=$1',[id])
  const queue=createBotTournamentService(f.db)
  const job=await queue.claimBotTournamentJob('reproduction-worker',60, 'fixture-sha')
  const seeds=['-7240753270413534601','-1137515067953999347','7895600280232753863']
  const played=[['Opt'],['Mountain']]
  const urlFor=number=>`${tournaments}/${id}/games/${job.jobId}-g${number}/reproduction`
  async function record(gameNumber, first, winner, sideboardPlans, seen) {
    const gameId=job.jobId+'-g'+gameNumber
    const sha256='a'.repeat(64)
    const key=`bot-tournaments/${id}/1/${job.jobId}/${gameNumber}/0-${sha256}.zst`
    await queue.publishBotTournamentPage(job.jobId,job.leaseToken,{gameNumber,pageNumber:0,artifact:{
      key,sha256,bytes:1,rawBytes:1,firstCursor:0,frameCount:1,encoding:'zstd',
    }})
    await queue.checkpointBotTournamentGame(job.jobId,job.leaseToken,{gameNumber,
      result:{status:'complete',winner,turns:4,first,seed:seeds[gameNumber-1],sideboardPlans,seen},
      artifact:{gameId,encoding:'zstd',pageCount:1,frameCount:1,decisionCount:1,basePolicy:'test'},
    })
  }
  await record(1,0,0,[null,null],played)
  assert.equal((await f.request(urlFor(1))).status,409)
  await record(2,1,1,['postboard',null],[['Other'],['Swamp']])
  await record(3,0,0,[null,null],[[],[]])
  const updated={...inputs[0],ruleset:{...inputs[0].ruleset,version:'v2'}}
  assert.equal((await f.request(`${botRoute}/${entered[0].botId}/versions`,f.library,updated)).status,201)

  const response=await f.request(urlFor(2))
  assert.equal(response.status,200)
  const replay=await response.json()
  assert.equal(replay.gameId,job.jobId+'-g2')
  assert.equal(replay.version,1)
  assert.equal(replay.engineRevision,'fixture-sha')
  assert.equal(replay.basePolicy,'test')
  assert.deepEqual(replay.bots.map(x=>x.versionId),entered.map(x=>x.versionId))
  assert.deepEqual(replay.sideboardPlans,['postboard',null])
  assert.deepEqual(replay.request,{
    seed:seeds[1],first:1,decks:[{main:{Mountain:59,Island:1},sideboard:{Mountain:1}},{main:{Island:60},sideboard:{}}],
    rulesets:inputs.map(x=>x.ruleset),archetypes:['Burn','Control'],open_archetypes:true,prior_seen:played,turn_cap:150,
    trace:true,native_replay_stream:true,native_replay_live:true,
    native_replay_id:job.jobId+'-g2',native_replay_names:job.bots.map(bot=>bot.name),
  })
  const last=await (await f.request(urlFor(3))).json()
  assert.deepEqual(last.sideboardPlans,[null,null])
  assert.deepEqual(last.request,{...replay.request,seed:seeds[2],first:0,prior_seen:[['Opt','Other'],['Mountain','Swamp']],
    native_replay_id:job.jobId+'-g3'})
  const before=await (await f.request(urlFor(1))).json()
  assert.equal(before.request.seed,seeds[0])
  assert.equal(before.request.open_archetypes,false)
  assert.deepEqual(before.request.prior_seen,[[],[]])
  assert.deepEqual(before.request.decks[0],{main:{Mountain:60},sideboard:{Island:1}})

  await f.db.query("UPDATE bot_sim_rounds SET status='failed' WHERE tournament_id=$1",[id])
  assert.equal((await f.request(urlFor(2))).status,409)
})

test('[BOT-AC-005] bounds public round details while preserving frozen versions and sealed rounds', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  const response=await f.request(tournaments,f.staff,{name:'Scoped round',bestOf:1,capacity:2,matchesPerPair:1})
  assert.equal(response.status,201)
  const {id}=await response.json()
  const roundUrl=`${tournaments}/${id}/rounds/1`
  const entered=[]
  for (const name of ['Burn','Green']) {
    const {id:botId}=await (await f.request(botRoute,f.library,{name,archetype:name})).json()
    const version=await (await f.request(`${botRoute}/${botId}/versions`,f.library,formatOnly(name))).json()
    assert.equal((await f.request(`${tournaments}/${id}/entries`,f.library,{botId,versionId:version.versionId})).status,201)
    entered.push(version)
  }
  assert.equal((await f.request(roundUrl+'?view=summary')).status,404)
  assert.equal((await f.request(roundUrl+'?view=summary',f.browser)).status,404)
  assert.equal((await f.request(`${tournaments}/${id}/open`,f.browser,{})).status,200)
  // Publishing another version after the round started must not change its frozen result.
  const first=entered[0]
  const updated=await f.request(`${botRoute}/${first.botId}/versions`,f.library,{
    ...formatOnly('Burn'),ruleset:{archetype:'Burn',rules:[{id:'new'}]},
  })
  assert.equal(updated.status,201)

  async function getRound(query='') {
    const request=await f.request(roundUrl+query)
    assert.equal(request.status,200)
    return request.json()
  }
  const full=await getRound()
  assert.deepEqual(full.versions,entered)
  assert.deepEqual(await getRound('?view=full'),full)
  const headers=entered.map(({deck,ruleset,...metadata})=>metadata)
  const summary=await getRound('?view=summary')
  assert.deepEqual(summary,{...full,versions:headers})
  assert.deepEqual(await getRound(`?botId=${first.botId}`),{...full,versions:[first]})
  assert.deepEqual(await getRound(`?view=summary&botId=${first.botId}`),{...full,versions:[headers[0]]})
  assert.equal((await f.request(roundUrl+'?view=unknown')).status,400)
  assert.equal((await f.request(roundUrl+'?botId=unknown')).status,400)
  assert.equal((await f.request(roundUrl+'?botId='+randomUUID())).status,404)
})

test('[BOT-AC-001, BOT-AC-002, BOT-AC-004] HTTP admin consent, sealed entries and integrity-checked public replay delivery', {skip:!databaseUrl}, async t=>{
  const f=await fixture(t)
  assert.equal((await f.request(tournaments,{}, {name:'Pilot'})).status,401)
  assert.equal((await f.request(tournaments,f.library,{name:'Pilot'})).status,403)
  const created=await f.request(tournaments,f.staff,{name:'Pilot',bestOf:1,capacity:2,matchesPerPair:1})
  assert.equal(created.status,201)
  const {id}=await created.json()
  assert.equal((await f.request(`${tournaments}/${id}`)).status,404)
  for (const [n,scope] of [['Burn',f.library],['Green',f.browser]]) {
    const createdBot=await f.request(botRoute,scope,{name:n,archetype:n})
    assert.equal(createdBot.status,201)
    const {id:botId}=await createdBot.json()
    const published=await f.request(`${botRoute}/${botId}/versions`,scope,formatOnly(n))
    assert.equal(published.status,201)
    const {versionId}=await published.json()
    assert.equal((await f.request(`${tournaments}/${id}/entries`,scope,{botId,versionId})).status,201)
  }
  assert.deepEqual(f.validated.map(x=>x.type),['rust','java','rust','java'])
  assert.deepEqual(f.validated[1],{type:'java',format:'Pioneer',cards:[{cardName:'Mountain',amount:60}]})
  assert.deepEqual((await (await f.request(tournaments)).json()).tournaments,[])
  assert.equal((await f.request(`${tournaments}/${id}/open`,f.library,{})).status,403)
  assert.equal((await f.request(`${tournaments}/${id}/open`,f.browser,{})).status,200)
  const detail=await (await f.request(`${tournaments}/${id}`)).json()
  assert.equal(detail.status,'running')
  assert.equal(detail.entryCount,2)
  const live=await (await f.request(`${tournaments}/${id}/rounds/1`)).json()
  assert.equal(live.settings.openArchetypesGameOne,false)
  const queue=createBotTournamentService(f.db)
  const job=await queue.claimBotTournamentJob('http_worker',60, 'fixture-sha')
  const gameId=job.jobId+'-g1'
  const archive=Buffer.from('zstd fixture bytes')
  const sha256=createHash('sha256').update(archive).digest('hex')
  const key=`bot-tournaments/${id}/1/${job.jobId}/1/0-${sha256}.zst`
  await queue.publishBotTournamentPage(job.jobId,job.leaseToken,{gameNumber:1,pageNumber:0,
    artifact:{key,sha256,bytes:archive.length,rawBytes:500,firstCursor:0,frameCount:1,encoding:'zstd'}})
  const gameUrl=`${tournaments}/${id}/games/${gameId}`
  const signedManifestUrl=gameUrl+'?includeDownloadUrls=1'
  const manifest=await (await f.request(signedManifestUrl)).json()
  assert.equal(manifest.status,'running')
  assert.equal('signedDownloadUrl' in manifest.pages[0].artifact,false)
  assert.equal(f.signed.length,0)
  const { url,downloadUrl }=manifest.pages[0].artifact
  assert.equal((await f.request(url)).status,503,'an indexed missing object is unavailable')
  f.pages.set(key, Buffer.from('corrupt fixture bytes'))
  assert.equal((await f.request(url)).status,503,'an indexed corrupt object is unavailable')
  f.pages.set(key,archive)
  const binary=await f.request(url)
  assert.equal(binary.headers.get('content-type'),'application/zstd')
  assert.equal(binary.headers.get('etag'),'"'+sha256+'"')
  assert.deepEqual(Buffer.from(await binary.arrayBuffer()),archive)
  assert.equal((await f.request(url.replace(sha256,'b'.repeat(64)))).status,404)
  const direct=await f.request(downloadUrl)
  assert.equal(direct.status,302)
  const destination=new URL(direct.headers.get('location'))
  assert.equal(destination.hostname,'archive.test')
  assert.equal(destination.pathname,'/'+key)
  assert.deepEqual(f.signed,[{key,expiresIn:300}])
  await queue.checkpointBotTournamentGame(job.jobId,job.leaseToken,{gameNumber:1,result:{winner:0,turns:1},
    artifact:{gameId,encoding:'zstd',pageCount:1,frameCount:1,decisionCount:0,basePolicy:'fixture'}})
  const ordinary=await (await f.request(gameUrl)).json()
  assert.equal('signedDownloadUrl' in ordinary.pages[0].artifact,false)
  const bulkResponse=await f.request(signedManifestUrl)
  assert.equal(bulkResponse.headers.get('cache-control'),'no-store')
  const bulk=await bulkResponse.json()
  assert.equal(bulk.status,'finished')
  assert.equal(bulk.pages[0].artifact.url,url)
  assert.equal(bulk.pages[0].artifact.downloadUrl,downloadUrl)
  const signedDestination=new URL(bulk.pages[0].artifact.signedDownloadUrl)
  assert.equal(signedDestination.hostname,'archive.test')
  assert.equal(signedDestination.pathname,'/'+key)
  assert.deepEqual(f.signed,[{key,expiresIn:300},{key,expiresIn:300}])
})
