import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pg from 'pg'
import { createBotTournamentService } from './bot-tournaments-service.mjs'
import { transaction } from './decks.mjs'
import { digest, ensureOAuthAgent, newToken } from './identity.mjs'
import { createProduct } from './product.mjs'

const databaseUrl = process.env.PLAYMAT_TEST_DATABASE_URL
const issuer = 'https://bot-pilot.test'
const botRoute = '/api/playtesting/ruleset-bots'
const tournaments = '/api/playtesting/bot-tournaments'

async function fixture(t) {
  const schema='test_bot_http_'+randomUUID().replaceAll('-','')
  const replayDirectory=await mkdtemp(join(tmpdir(),'playmat-bot-http-'))
  const pages=new Map()
  const signed=[]
  const validated=[]
  const product=await createProduct({
    databaseUrl,schema,replayDirectory,insecureCookie:true,publicUrl:issuer,botEngineRevision:'fixture-sha',
    store:{put:async (key,data)=>pages.set(key,data),get:async key=>pages.get(key),
      signGet:async (key,options)=>{signed.push({key,expiresIn:options.expiresIn}); return 'https://archive.test/'+key} },
    validateRulesetBotVersion:async ({ruleset})=>{validated.push({type:'rust',archetype:ruleset.archetype})},
    validateTournamentDeck:async (_db,_actor,deck,format)=>{validated.push({type:'java',format,cards:deck.data.cards})},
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
  const browser = await fetch(base+'/login',{
    method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({username:'BotOwner',password:'fictitious-test-credential-only'}),
  })
  assert.equal(browser.status,303)
  const cookie=browser.headers.get('set-cookie').split(';')[0]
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
  return {db,pages,signed,validated,browser:{Cookie:cookie},library:await oauth(['library']),staff:await oauth(['library','tournaments:manage']),request}
}

const formatOnly = archetype => ({ deck:{main:[{name:'Mountain',count:60}],sideboard:[]},ruleset:{archetype,rules:[]} })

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
