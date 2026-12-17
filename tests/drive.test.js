const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
test('Drive music isolation, queue controls, blocks and scheduled rides', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(fs.readFileSync('hosted/drizzle/0001.sql', 'utf8'))
  const DB = {
    batch(stmts) {
      return stmts.map((q) => q.run())
    },
    prepare(sql) {
      const stmt = db.prepare(sql)
      let args = []
      return {
        bind(...a) {
          args = a
          return this
        },
        all() {
          return { results: stmt.all(...args) }
        },
        first() {
          return stmt.get(...args)
        },
        run() {
          return { meta: stmt.run(...args) }
        },
      }
    },
  }
  const env = {
    DB,
    DRIVER_DIGEST: require('crypto')
      .createHash('sha256')
      .update('driver')
      .digest('hex'),
  }
  const mock = async (url) =>
    Response.json({
      data: (url.includes('playlists/')
        ? ['1', '2', '3']
        : [url.split('/').pop()]
      ).map((id) => ({
        id,
        type: 'songs',
        attributes: { name: 'Song ' + id },
      })),
    })
  const code = ['payments', 'extras', 'booking', 'worker']
    .map((n) => fs.readFileSync('hosted/' + n + '.mjs', 'utf8'))
    .join('\n')
    .replace('export default {', 'return {rideMusic,')
  const app = Function('fetch', code)(mock)
  const rider = crypto.randomUUID()
  let epoch
  async function call(op, fields = {}, driver = true, expected = 200) {
    const res = await app.fetch(
      new Request('https://zypkc.com/api', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(driver ? { 'X-Driver-Key': 'driver' } : { 'X-Rider': rider }),
        },
        body: JSON.stringify({ op, epoch, ...fields }),
      }),
      env,
    )
    const body = await res.json()
    assert.equal(res.status, expected, body.error)
    if (driver && body.epoch) epoch = body.epoch
    return body
  }
  await call('state')
  await call('service')
  const personal = await call('add', { id: '1' })
  const queued = await call('add', { id: '4' })
  await call('remove', { qid: queued.queue[0].qid })
  const joined = await call('join', { intent: 'joinMusic' }, false)
  assert.equal(joined.now, null)
  assert.equal(joined.parkedQid, undefined)
  await call('add', { id: '5' })
  const song = await call('add', { id: '2' }, false)
  await call('addPlaylist', { id: 'pl.test' }, false)
  await call('blockSong', { qid: song.now.qid }, false, 400)
  const blocked = await call('blockSong', { qid: song.now.qid })
  assert.equal(blocked.now.id, '1')
  assert.deepEqual(
    blocked.queue.map((t) => t.id),
    ['3'],
  )
  await call('blockSong', { qid: song.now.qid }, true, 400)
  const restored = await call('end')
  assert.equal(restored.now.qid, personal.now.qid)
  assert.deepEqual(
    restored.queue.map((t) => t.id),
    ['5'],
  )
  assert.equal((await call('state', {}, false)).joined, false)
  await call('add', { id: '2' }, true, 400)
  await app.rideMusic(DB, 'user', {
    id: 'a',
    songs: [{ id: '2' }, { id: '3' }],
  })
  assert.equal((await call('state')).now.id, '3')
  assert.equal((await call('end')).now.id, '1')
  await app.rideMusic(DB, 'user', { id: 'b', direct: true })
  assert.equal((await call('state')).now, null)
  assert.equal((await call('end')).now.id, '1')
  await call('service')
  await call('service')
  await call('add', { id: '2' }, true, 400)
  const list = await call('addPlaylist', { id: 'pl.test' })
  const fields = {
    qid: list.now.qid,
    count: list.queue.length,
    tail: list.queue.at(-1).qid,
  }
  await call('clearQueue', { ...fields, stop: true }, false, 400)
  await call('clearQueue', { ...fields, tail: 'stale' }, true, 400)
  const kept = await call('clearQueue', fields)
  assert.equal(kept.now.qid, list.now.qid)
  assert.deepEqual(kept.queue, [])
  for (let i = 0; i < 52; i++) await call('addPlaylist', { id: 'pl.test' })
  const big = await call('state')
  assert.equal(big.queue.length, 104)
  const empty = await call('clearQueue', {
    qid: big.now.qid,
    count: 104,
    tail: big.queue.at(-1).qid,
    stop: true,
  })
  assert.equal(empty.now, null)
  assert.deepEqual(empty.queue, [])
  assert.equal(empty.service, true)
  assert.equal(empty.epoch, big.epoch)
  db.exec(fs.readFileSync('hosted/drizzle/0002.sql', 'utf8'))
  const scan = { intent: 'savedMusic', menu: true }
  assert.equal((await call('scan', scan, false)).joined, false)
  const owner = require('crypto')
    .createHash('sha256')
    .update(rider)
    .digest('hex')
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(
    owner,
    JSON.stringify({ songs: [{ id: '2' }, { id: '6' }, { id: '7' }] }),
  )
  const auto = await call('scan', scan, false)
  assert.equal(auto.now.id, '6')
  assert.equal(auto.rideTypes.length, 9)
  assert.equal((await call('scan', scan, false)).now.qid, auto.now.qid)
  const choice = await call('join', { intent: 'joinMusic', choice: 0 }, false)
  assert.equal(choice.queue.length, 1)
  assert.equal(choice.rideRequests, undefined)
  assert.equal((await call('state')).rideRequests[0].num, auto.num)
  await call('acceptRideType', { num: auto.num }, false, 400)
  assert.deepEqual(
    (await call('acceptRideType', { num: auto.num })).rideRequests,
    [],
  )
  db.exec(fs.readFileSync('hosted/drizzle/0006.sql', 'utf8'))
  const review = {
    kind: 'review',
    request: crypto.randomUUID(),
    stars: 4,
    comments: 'Nice',
  }
  await call('feedback', { ...review, stars: 6 }, false, 400)
  await call('feedback', review, false)
  await call('feedback', review, false)
  await call(
    'feedback',
    { kind: 'suggestion', request: crypto.randomUUID(), comments: 'Water' },
    false,
  )
  await call('feedbackInbox', {}, false, 400)
  const inbox = (await call('feedbackInbox')).items
  assert.equal(inbox.length, 2)
  assert.equal(inbox[1].stars, 4)
  await call('deleteFeedback', { ids: [inbox[0].id] }, false, 400)
  await call('deleteFeedback', { ids: [inbox[0].id] })
  await call('disable')
  await call('climate', { level: 0 }, false)
  await call('climate', { level: 1 }, false, 400)
  const climate = (await call('state')).rideRequests[0]
  assert.equal(climate.title, 'Turn the heat up')
  await call('acceptRideType', { num: auto.num, climateID: 'old' }, true, 400)
  await call('acceptRideType', { num: auto.num, climateID: climate.climateID })
  assert.equal((await call('state', {}, false)).climatePending, false)
  const beforeEnd = epoch
  await call('end')
  await call('feedback', { ...review, epoch: beforeEnd }, false, 400)
  await call('climate', { level: 3, epoch: beforeEnd }, false, 400)
  assert.equal((await call('feedbackInbox')).items.length, 1)
  await call('scan', { ...scan, epoch: beforeEnd }, false, 400)
  assert.deepEqual((await call('state')).people, [])
  assert.equal((await call('scan', scan, false)).now.id, '6')
  const profileFields = {
    name: 'Test Rider',
    phone: '8165550100',
    email: 'test@example.com',
    home: 'Test address',
    accountTexts: true,
    source: '/scan',
  }
  const profile = (await call('saveProfile', profileFields, false)).profile
  assert.equal(profile.smsConsent.optedIn, true)
  assert.equal(profile.smsConsent.number, '+18165550100')
  assert.equal(profile.songs.length, 3)
  await call('saveMusic', { songs: [] }, false)
  assert.equal((await call('profile', {}, false)).profile.songs.length, 0)
  const update = await call(
    'saveProfile',
    { ...profileFields, phone: '8165550123', accountTexts: false },
    false,
  )
  assert.equal(update.profile.smsConsent.optedIn, false)
  await call('riderAccounts', {}, false, 400)
  const [account] = (await call('riderAccounts')).accounts
  const removal = { account: account.id, revision: account.revision }
  await call('deleteAccount', removal, false, 400)
  await call('deleteAccount', removal, true, 400)
  await call('end')
  db.prepare('INSERT INTO trips VALUES(?,?,?,?)').run(
    'sample',
    owner,
    Date.now(),
    JSON.stringify({ status: 'approved' }),
  )
  await call('deleteAccount', removal, true, 400)
  db.prepare('UPDATE trips SET body=?').run(
    JSON.stringify({ status: 'completed' }),
  )
  await call('deleteAccount', { ...removal, revision: 'stale' }, true, 400)
  assert.equal((await call('deleteAccount', removal)).ok, true)
  assert.equal((await call('riderAccounts')).accounts.length, 0)
  assert.notEqual(db.prepare('SELECT owner FROM trips').get().owner, owner)
  await call('profile', {}, false, 410)
  await call('saveProfile', profileFields, false, 410)
  db.close()
})
