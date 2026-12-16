const fs = require('fs'),
  assert = require('node:assert/strict')
const file = fs.readFileSync(process.argv[2], 'utf8')
const key = file.match(/sk_test_[a-zA-Z0-9]+/)[0]
const db = new (require('node:sqlite').DatabaseSync)(':memory:')
for (const f of fs
  .readdirSync('hosted/drizzle')
  .filter((f) => f.endsWith('.sql')))
  db.exec(fs.readFileSync('hosted/drizzle/' + f, 'utf8'))
const DB = {
  prepare(q) {
    const stmt = db.prepare(q)
    let a = []
    return {
      bind(...args) {
        a = args
        return this
      },
      run() {
        return { meta: stmt.run(...a) }
      },
      first() {
        return stmt.get(...a)
      },
      all() {
        return { results: stmt.all(...a) }
      },
    }
  },
  batch(s) {
    return s.map((x) => x.run())
  },
}
const source = ['payments', 'extras', 'booking', 'worker']
  .map((f) => fs.readFileSync('hosted/' + f + '.mjs', 'utf8'))
  .join('\n')
const driver = crypto.randomUUID()
const env = {
  STRIPE_SECRET: key,
  DB,
  DRIVER_DIGEST: require('crypto')
    .createHash('sha256')
    .update(driver)
    .digest('hex'),
}
const worker = Function(
  'fetch',
  source
    .replace('result.livemode === true', 'result.livemode === false')
    .replace('export default {', 'return {'),
)(async (url, o) => {
  if (new URL(url).pathname === '/v1/token')
    return Response.json({ accessToken: 'test', expiresInSeconds: 900 })
  if (new URL(url).pathname === '/v1/directions')
    return Response.json({
      routes: [{ distanceMeters: 12000, durationSeconds: 1200 }],
    })
  assert(
    new URL(url).origin === 'https://api.stripe.com' &&
      o.headers.Authorization === 'Bearer ' + key,
  )
  const r = await fetch(url, o)
  const data = await r.clone().json()
  console.log(r.status, data.status || data.object || data.error?.code)
  return r
})
const sid = crypto.randomUUID(),
  other = crypto.randomUUID()
async function call(op, body = {}, user = sid) {
  const r = await worker.fetch(
    new Request('https://zypkc.com/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rider': user,
        ...(user === driver ? { 'X-Driver-Key': driver } : {}),
      },
      body: JSON.stringify({ op, ...body }),
    }),
    env,
  )
  const j = await r.json()
  if (j.error) throw Error(j.error)
  return j
}
;(async () => {
  const account = await fetch('https://api.stripe.com/v1/account', {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error',
  }).then((r) => r.json())
  assert.equal(
    account.settings.dashboard.display_name.trim().toLowerCase(),
    'zypkc sb test',
  )
  console.log('Verified zypkc sb test')
  const profile = {
    name: 'ZYPKC Sandbox',
    email: 'sandbox@example.com',
    phone: '8165550100',
  }
  for (const u of [sid, other]) await call('saveProfile', profile, u)
  for (const method of ['pm_card_visa', 'pm_card_mastercard']) {
    const { setup } = await call('addCard', { consent: true })
    const res = await fetch(
      'https://api.stripe.com/v1/setup_intents/' + setup + '/confirm',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key },
        body: new URLSearchParams({ payment_method: method }),
      },
    )
    assert(res.ok)
    const saved = await call('saveCard', { setup })
    console.log(saved.cards.map((c) => c.brand))
    await assert.rejects(call('saveCard', { setup }, other))
  }
  const { cards } = await call('cards')
  const stored = JSON.parse(
    db.prepare("SELECT body FROM profiles WHERE id LIKE 'cards:%'").get().body,
  )
  assert(stored.length === 2 && stored[0].customer === stored[1].customer)
  console.log('Shared customer verified')
  const card = cards[1].id
  assert.equal((await call('defaultCard', { card })).cards[0].id, card)
  const args = {
    ...profile,
    card,
    time: Date.now() + 172800000,
    from: 'Demo Street 100',
    to: 'Example Street 200',
    count: 1,
    stops: [],
    tip: 0,
    payment: 'card',
    authorize: true,
    total: 1400,
  }
  await assert.rejects(call('request', args, other))
  const { trip } = await call('request', args)
  await call('confirm', { trip })
  assert(
    (await call('status', { trip, status: 'approved' }, driver)).trips[0].paid,
  )
  assert.equal(
    (await call('refund', { trip, base: 0, cents: 100 }, driver)).trips[0]
      .refunded,
    100,
  )
  const history = (await call('transactions')).entries[0]
  assert.equal(history.paid - history.refunded, 1300)
  assert.equal(history.reference, undefined)
  assert.equal((await call('transactions', {}, other)).entries.length, 0)
  assert(
    (await call('transactions', { phone: profile.phone }, driver)).entries[0]
      .reference,
  )
  console.log(
    'Account separation, history and net balance verified',
    history.method.split(' · ')[0],
  )
  assert.equal((await call('cancel', { trip }, driver)).trips[0].refunded, 1400)
  assert.equal((await call('removeCard', { card })).cards.length, 1)
  console.log('Saved card flow passed')
  const confirmTest = async (path) => {
    const r = await fetch('https://api.stripe.com/v1/' + path + '/confirm', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: new URLSearchParams({ payment_method: 'pm_card_visa' }),
      redirect: 'error',
    })
    assert(r.ok && (await r.json()).livemode === false)
  }
  const fresh = await call('request', { ...args, card: '' })
  const tripBody = (id) =>
    JSON.parse(db.prepare('SELECT body FROM trips WHERE id=?').get(id).body)
  assert(tripBody(fresh.trip).billing.customer === stored[0].customer)
  await confirmTest('setup_intents/' + tripBody(fresh.trip).billing.setup)
  await call('confirm', { trip: fresh.trip })
  await call('status', { trip: fresh.trip, status: 'approved' }, driver)
  assert(tripBody(fresh.trip).paid)
  await call(
    'refund',
    { trip: fresh.trip, cents: 1400, base: 0, reason: 'Sandbox return' },
    driver,
  )
  console.log('New card reused account and full refund passed')
  const direct = crypto.randomUUID()
  await call(
    'scheduleRide',
    { ...args, requestId: direct, time: args.time + 86400000 },
    driver,
  )
  await call('pickupCheckout', { trip: direct }, driver)
  await confirmTest('payment_intents/' + tripBody(direct).billing.intent)
  await call('checkPayment', { trip: direct }, driver)
  assert(tripBody(direct).paid)
  await call('refund', { trip: direct, cents: 1400, base: 0 }, driver)
  const receipts = (
    await call('transactions', { phone: profile.phone }, driver)
  ).entries
  assert(
    receipts.length === 3 &&
      receipts.every((t) => t.paid === 1400 && t.refunded === 1400),
  )
  assert.equal((await call('transactions')).entries.length, 2)
  console.log(
    'Pickup capture and refund passed. Three driver receipts, two authenticated rider receipts.',
  )
})().catch((e) => {
  console.log(e.message.slice(0, 120))
  process.exitCode = 1
})
