import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { tournamentMeta } from './tournament-meta.mjs'
import { archetypePalette, landColors } from './archetype-palette.mjs'
import { createTournamentService } from './tournaments.mjs'
import { archetypeColors, archetypesFor } from './deck-performance-identity.mjs'

const url = process.env.PLAYMAT_TEST_DATABASE_URL
// W=1 U=2 B=4 R=8 G=16, as the packaged catalog stores a card's identity.
const lands = new Map([
  ['plains', 1], ['island', 2], ['mountain', 8], ['forest', 16],
  ['spirebluff canal', 2 | 8], ['sacred foundry', 1 | 8], ['mutavault', 0], ['hengegate pathway', 1 | 2],
])

test('an archetype is drawn in its own colors, else in the colors its lists lands produce', () => {
  assert.deepEqual(landColors(['Spirebluff Canal', 'Mutavault', 'Lightning Bolt', 'Island'], lands), ['U', 'R'])
  assert.deepEqual(landColors(['Hengegate Pathway // Mistgate Pathway'], lands), ['W', 'U'])
  assert.equal(landColors(['Mutavault', 'Lightning Bolt'], lands), null)
  assert.deepEqual(archetypePalette('Pioneer', 'Boros Aggro', [['Forest']], lands), ['W', 'R'])
  assert.deepEqual(archetypePalette('Pioneer', 'Other - Aggro', [['Forest'], ['Island', 'Mountain'], ['Island', 'Mountain']], lands), ['U', 'R'])
  // A tie merges both palettes.
  assert.deepEqual(archetypePalette('Pioneer', 'Other - Aggro', [['Forest'], ['Plains']], lands), ['W', 'G'])
  assert.equal(archetypePalette('Pioneer', 'Other - Aggro', [], lands), null)
})

test('every archetype seen in Thoughtseize tournaments has its own palette', () => {
  for (const [name, colors] of [['Amalia Life', ['W', 'B']], ['Humans', ['W']], ['Retraction Helix', ['U', 'B']],
    ['Archfiend Alteration', ['U', 'B']], ['Creativity', ['U', 'R']]]) {
    assert.ok(archetypesFor('Pioneer').includes(name), name)
    assert.deepEqual(archetypeColors(name), colors, name)
  }
})

async function fixture(t) {
  const schema = 'cup_meta_' + randomUUID().replaceAll('-', '')
  const base = new Pool({ connectionString: url })
  await base.query('CREATE SCHEMA ' + schema)
  const db = new Pool({ connectionString: url, options: '-c search_path=' + schema })
  t.after(async () => {
    await db.end()
    await base.query('DROP SCHEMA ' + schema + ' CASCADE')
    await base.end()
  })
  for (const file of ['schema', 'oauth-schema', 'player-identities', 'review-schema', 'tournaments', 'performance-schema', 'public-deck-identity'])
    await db.query(await readFile(new URL(file + '.sql', import.meta.url), 'utf8'))
  const owner = randomUUID()
  await db.query("INSERT INTO accounts(id,username,username_key,password_hash) VALUES($1,'owner','owner','fixture')", [owner])

  async function cup(name, status, seats, { voided = false } = {}) {
    const id = randomUUID()
    await db.query(`INSERT INTO tournaments(id,name,format,organizer_id,template,cut,capacity,swiss_best_of,playoff_best_of,
      max_agents_per_owner,coaching,break_minutes,created_at,status,stage,voided_at)
      VALUES($1,$2,'Pioneer',$3,'attendance','none',8,3,3,8,false,5,$4,$5,'swiss',$6)`,
    [id, name, owner, Date.now(), status, voided ? 1 : null])
    const entries = {}
    for (const [engine, archetype, cards = []] of seats) {
      const entry = randomUUID()
      entries[engine] = entry
      await db.query(`INSERT INTO tournament_entries(id,tournament_id,owner_id,name,owner_name,engine_name,deck_id,deck_revision,
        deck_name,opening_archetype) VALUES($1,$2,$3,$4,'owner',$4,'d',1,'Private list',$5)`, [entry, id, owner, engine, archetype])
      for (const [i, card] of cards.entries())
        await db.query("INSERT INTO tournament_entry_cards(entry_id,zone,position,card_name,amount) VALUES($1,'cards',$2,$3,4)", [entry, i, card])
    }
    let number = 0
    const pair = async (a, b, winner, matchId = null, reason = 'played') =>
      db.query(`INSERT INTO tournament_pairings(tournament_id,round_number,stage,number,best_of,entry_a,entry_b,winner_entry,
        match_id,opened_at,completed,result_reason) VALUES($1,1,'swiss',$2,3,$3,$4,$5,$6,0,true,$7) RETURNING id`,
      [id, ++number, entries[a], entries[b], winner ? entries[winner] : null, matchId, reason])
    return { id, entries, pair }
  }
  async function match(games, table = randomUUID()) {
    const id = randomUUID()
    await db.query("INSERT INTO matches(id,table_id,engine_format,started_at,status) VALUES($1,$2,'Pioneer',0,'completed')", [id, table])
    for (const [n, { winner, hands, endCause = null }] of games.entries()) {
      const game = randomUUID()
      await db.query("INSERT INTO games(id,match_id,game_number,started_at,status,archive_state,winner,end_cause) VALUES($1,$2,$3,0,'completed','ready',$4,$5)",
        [game, id, n + 1, winner, endCause])
      for (const [engine, cards] of Object.entries(hands)) {
        await db.query('INSERT INTO game_players(game_id,engine_key,engine_name,human) VALUES($1,lower($2),$2,false)', [game, engine])
        await db.query('INSERT INTO game_performance_evidence(game_id,engine_key,kept_hand_known,opponent_view_known) VALUES($1,lower($2),true,false)', [game, engine])
        for (const card of cards)
          await db.query("INSERT INTO game_performance_cards(game_id,engine_key,evidence,card_name) VALUES($1,lower($2),'keep',$3)", [game, engine, card])
      }
    }
    return id
  }
  return { db, owner, cup, match }
}

test('the tournament metagame reads finished cups only and leaves absence out: series by archetype, champions and opening-hand cards', { skip: !url }, async (t) => {
  const { db, cup, match } = await fixture(t)
  const done = await cup('Finished', 'finished', [
    ['Alice', 'Boros Aggro', ['Sacred Foundry', 'Plains', 'Lightning Helix']],
    ['Bob', 'Boros Aggro'],
    ['Carol', 'Humans'],
    ['Dan', 'Other - Aggro', ['Spirebluff Canal', 'Island', 'Lightning Bolt']],
  ])
  const opening = await match([
    { winner: 'Alice', hands: { Alice: ['Lightning Helix', 'Mountain'], Carol: ['Thalia, Guardian of Thraben'] } },
    { winner: 'Alice', hands: { Alice: ['Lightning Helix'], Carol: ['Thalia, Guardian of Thraben', 'Mutavault'] } },
  ])
  await done.pair('Alice', 'Carol', 'Alice', opening)
  await done.pair('Alice', 'Bob', 'Alice')
  await done.pair('Dan', 'Bob', 'Dan')
  await done.pair('Carol', 'Dan', null)
  await db.query('UPDATE tournaments SET champion_id=$2 WHERE id=$1', [done.id, done.entries.Alice])
  // Absence decides nothing, whoever it favoured: an attendance forfeit, and a played series with a game lost to inactivity.
  const absent = await match([{ winner: 'Dan', hands: { Dan: ['Lightning Bolt'], Bob: ['Lightning Helix'] } }])
  await done.pair('Dan', 'Bob', 'Dan', absent, 'afk')
  const idle = await match([
    { winner: 'Bob', hands: { Bob: ['Lightning Helix'], Carol: ['Thalia, Guardian of Thraben'] } },
    { winner: 'Bob', endCause: 'inactivity', hands: { Bob: ['Lightning Helix'], Carol: ['Thalia, Guardian of Thraben'] } },
  ])
  await done.pair('Bob', 'Carol', 'Bob', idle)
  // A match excluded from statistics leaves its series out, even when the pairing names it only through a physical table.
  const excludedTable = randomUUID()
  const excluded = await match([{ winner: 'Carol', hands: { Carol: ['Thalia, Guardian of Thraben'], Dan: ['Lightning Bolt'] } }], excludedTable)
  await db.query("INSERT INTO match_statistics_exclusions(match_id,reason,author) VALUES($1,'fixture','fixture')", [excluded])
  const restored = (await done.pair('Carol', 'Dan', 'Carol')).rows[0].id
  await db.query('INSERT INTO tournament_pairing_tables(table_id,pairing_id) VALUES($1,$2)', [excludedTable, restored])

  // Neither a voided nor a running cup moves the metagame.
  for (const [status, voided] of [['finished', true], ['playing', false]]) {
    const other = await cup(status, status, [['Eve', 'Humans'], ['Fay', 'Boros Aggro']], { voided })
    const friendly = await match([{ winner: 'Eve', hands: { Eve: ['Thalia, Guardian of Thraben'], Fay: ['Lightning Helix'] } }])
    await other.pair('Eve', 'Fay', 'Eve', friendly)
  }

  const meta = await tournamentMeta(db, { lands, minHands: 1, minHandShare: 0 })
  assert.equal(meta.format, 'Pioneer')
  assert.deepEqual([meta.tournaments, meta.series, meta.hands], [1, 4, 4])
  const row = (name) => meta.archetypes.find((r) => r.name === name)
  assert.deepEqual(meta.archetypes.map((r) => r.name), ['Boros Aggro', 'Other - Aggro', 'Humans'])
  assert.deepEqual(row('Boros Aggro'), { name: 'Boros Aggro', appearances: 2, series: 2, wins: 1, losses: 1, draws: 0, mirrors: 2, colors: ['W', 'R'], winRate: 0.5 })
  assert.deepEqual([row('Humans').series, row('Humans').draws, row('Humans').winRate, row('Humans').colors], [2, 1, 0, ['W']])
  assert.deepEqual([row('Other - Aggro').winRate, row('Other - Aggro').colors], [0.5, ['U', 'R']])
  // Lands never rank; a kept card counts once per hand.
  assert.deepEqual(meta.cards, [
    { name: 'Lightning Helix', games: 2, wins: 2, winRate: 1 },
    { name: 'Thalia, Guardian of Thraben', games: 2, wins: 0, winRate: 0 },
  ])
  assert.ok(!JSON.stringify(meta).includes('Private list'))
  assert.equal((await tournamentMeta(db, { lands, minHands: 3 })).cards.length, 0)

  const [listed] = (await createTournamentService(db).list()).filter((cup) => cup.id === done.id)
  assert.deepEqual(listed.champion, { name: 'Alice', archetype: 'Boros Aggro', colors: ['W', 'R'] })
  assert.equal(listed.playerCount, 4)
  const running = (await createTournamentService(db).list()).find((cup) => cup.status === 'playing')
  assert.equal(running.champion, undefined)
})
