const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
test('Driver saved cards, pickup payment, early start and outside charges', async () => {
  const db = new DatabaseSync(':memory:')
  for (const f of fs
    .readdirSync('hosted/drizzle')
    .filter((f) => f.endsWith('.sql'))
    .sort())
    db.exec(fs.readFileSync('hosted/drizzle/' + f, 'utf8'))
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
  env.STRIPE_PUBLIC = 'pk_' + 'live_mock'
  env.STRIPE_SECRET = 'mock'
  let confirmed = 0,
    setup,
    pi
  const outside = {
    object: 'charge',
    livemode: true,
    created: 200,
    id: 'ch_other',
    amount_captured: 1200,
    amount_refunded: 0,
    paid: true,
    captured: true,
    status: 'succeeded',
    currency: 'usd',
    payment_method_details: {
      type: 'card_present',
      card_present: { last4: '1234' },
    },
    refunds: { data: [] },
  }
  const receipts = []
  let captures = 0
  const mock = async (url, opts) => {
    if (url === 'https://api.resend.com/emails') {
      receipts.push(JSON.parse(opts.body))
      return Response.json({ id: 'sent' })
    }
    const path = url.split('/v1/')[1].split('?')[0],
      p = Object.fromEntries(new URLSearchParams(opts.body))
    const ok = (x) => Response.json({ ...x, livemode: true })
    if (path === 'customers') return ok({ id: 'cus_mock' })
    if (path === 'setup_intents') {
      setup = {
        id: 'seti_mock',
        client_secret: 'fake',
        customer: p.customer,
        usage: p.usage,
        metadata: {
          account: p['metadata[account]'],
          source: p['metadata[source]'],
        },
        created: 100,
      }
      return ok(setup)
    }
    if (path === 'setup_intents/seti_mock')
      return ok({
        ...setup,
        status: 'succeeded',
        payment_method: {
          id: 'pm_mock',
          customer: p.customer || setup.customer,
          type: 'card',
          card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
        },
      })
    if (path === 'payment_intents') {
      pi = {
        id: 'pi_mock',
        client_secret: 'mock_secret',
        status: 'requires_payment_method',
        currency: 'usd',
        customer: p.customer,
        amount: +p.amount,
        metadata: { ride: p['metadata[ride]'] },
      }
      return ok(pi)
    }
    if (path === 'payment_intents/pi_mock/confirm') {
      assert.equal(p.payment_method, 'pm_mock')
      confirmed++
      pi.status = 'succeeded'
      pi.amount_received = pi.amount
      return ok(pi)
    }
    if (path === 'payment_intents/pi_mock/capture') {
      assert.equal(opts.headers['Idempotency-Key'], 'zy-recovery-capture')
      if (++captures === 1) throw Error('connection lost')
      pi.status = 'succeeded'
      pi.amount_received = pi.amount
      return ok(pi)
    }
    if (path === 'payment_intents/pi_mock') return ok(pi)
    if (path === 'payment_intents/pi_mock/cancel') {
      pi.status = 'canceled'
      return ok(pi)
    }
    if (path === 'charges')
      return Response.json({
        object: 'list',
        data: [
          outside,
          { ...outside, id: 'ch_ride', metadata: { ride: 'internal' } },
        ],
      })
    if (path === 'charges/ch_other') return ok(outside)
    if (path === 'refunds') {
      outside.amount_refunded += +p.amount
      const refund = {
        object: 'refund',
        charge: p.charge,
        id: 're_mock',
        status: 'succeeded',
        amount: +p.amount,
      }
      outside.refunds.data.push(refund)
      return Response.json(refund)
    }
    throw Error(path)
  }
  const code = ['sms', 'payments', 'extras', 'booking', 'worker']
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
  const account = 'a'.repeat(64),
    phone = '8165550100',
    trip = 'example'
  const user = { name: 'Demo Rider', phone, email: 'demo@example.org' }
  db.prepare('INSERT INTO profiles VALUES (?,?)').run(
    account,
    JSON.stringify(user),
  )
  const ride = {
    ...user,
    id: trip,
    direct: true,
    status: 'arrived',
    fare: 100,
    tip: 0,
    messages: [],
    paid: false,
    stops: [],
    time: Date.now() + 3600000,
  }
  db.prepare('INSERT INTO trips VALUES (?,?,?,?)').run(
    trip,
    'dispatch',
    ride.time,
    JSON.stringify(ride),
  )
  await call('driverAddCard', { account }, false, 400)
  const session = await call('driverAddCard', { account })
  const save = { account, setup: session.setup }
  const list = await call('driverSaveCard', save)
  assert.equal(list.cards[0].last4, '4242')
  assert.equal(list.cards[0].method, undefined)
  assert.equal((await call('driverSaveCard', save)).cards.length, 1)
  assert.equal((await call('rideWallets', { trip })).accounts[0].id, account)
  assert.equal(pi, undefined)
  const start = { trip, early: true, status: 'riding' }
  await call('status', start, true, 400)
  const charge = { trip, account, card: list.cards[0].id, amount: 100 }
  await call('chargeSaved', { ...charge, account: 'b'.repeat(64) }, true, 400)
  await call('chargeSaved', { ...charge, amount: 101 }, true, 400)
  assert.equal(confirmed, 0)
  const entry = await call('driverCard', { trip, amount: 100 })
  assert.equal(entry.secret, 'mock_secret')
  await call('cash', { trip }, true, 400)
  await call('chargeSaved', charge, true, 400)
  await call('closePayment', { trip })
  assert.equal((await call('chargeSaved', charge)).trips[0].paid, true)
  await call('chargeSaved', charge, true, 400)
  assert.equal(confirmed, 1)
  const active = (await call('status', start)).trips[0]
  assert.equal(active.status, 'riding')
  assert.ok(active.startedAt < ride.time)
  await call('rideWallets', { trip }, false, 400)
  assert.equal((await call('rideWallets', { trip })).accounts[0].id, account)
  await call('chargeSaved', charge, true, 400)
  await call('driverRemoveCard', charge)
  assert.equal((await call('driverCards', { account })).cards.length, 0)
  const contact = (await call('saveContact', user)).contacts[0]
  const contactAccount = 'contact:' + contact.id
  const added = await call('driverAddCard', { account: contactAccount })
  await call('driverSaveCard', { account, setup: added.setup }, true, 400)
  assert.equal(
    (
      await call('driverSaveCard', {
        account: contactAccount,
        setup: added.setup,
      })
    ).cards.length,
    1,
  )
  assert.equal((await call('driverCards', { account })).cards.length, 0)
  const nextRide = { ...ride, id: 'second', contactId: contact.id }
  db.prepare('INSERT INTO trips VALUES (?,?,?,?)').run(
    nextRide.id,
    'dispatch',
    ride.time,
    JSON.stringify(nextRide),
  )
  assert.ok(
    (await call('rideWallets', { trip: nextRide.id })).accounts.some(
      (a) => a.id === contactAccount,
    ),
  )
  await call('driverCard', { trip: nextRide.id, amount: 100 })
  env.STRIPE_WEBHOOK_SECRET = 'mock-only'
  env.RESEND_API_KEY = 'mock'
  env.RESEND_FROM = 'rides@example.org'
  const hook = async (type, age = 0, bad = false) => {
    const created = Math.floor(Date.now() / 1000) - age
    const body = JSON.stringify({
      id: 'evt_' + type,
      type,
      created,
      livemode: true,
      data: {
        object: { object: 'payment_intent', id: pi.id, metadata: pi.metadata },
      },
    })
    const sig = require('node:crypto')
      .createHmac('sha256', bad ? 'wrong' : env.STRIPE_WEBHOOK_SECRET)
      .update(created + '.' + body)
      .digest('hex')
    const result = await app.fetch(
      new Request('https://zypkc.com/stripe/webhook', {
        method: 'POST',
        body,
        headers: { 'Stripe-Signature': 't=' + created + ',v1=' + sig },
      }),
      env,
    )
    return result.status
  }
  pi.last_payment_error = {
    code: 'card_declined',
    decline_code: 'insufficient_funds',
  }
  assert.equal(await hook('payment_intent.payment_failed', 0, true), 400)
  assert.equal(await hook('payment_intent.payment_failed', 600), 400)
  assert.equal(await hook('payment_intent.payment_failed'), 200)
  assert.equal(await hook('payment_intent.payment_failed'), 200)
  const lookup = (id) =>
    JSON.parse(db.prepare('SELECT body FROM trips WHERE id=?').get(id).body)
  assert.equal(lookup(nextRide.id).paymentFailures.length, 1)
  assert.equal(
    lookup(nextRide.id).paymentFailures[0].reason,
    'Insufficient funds',
  )
  assert.equal(receipts.length, 0)
  pi.status = 'succeeded'
  pi.amount_received = 99
  assert.equal(await hook('payment_intent.succeeded'), 503)
  assert.equal(lookup(nextRide.id).paid, false)
  pi.amount_received = 100
  assert.equal(await hook('payment_intent.succeeded'), 200)
  assert.equal(await hook('payment_intent.succeeded'), 200)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].to[0], user.email)
  assert.match(receipts[0].text, /Total paid: \$1\.00/)
  const updated = await call('checkPayment', { trip: nextRide.id })
  assert.equal(updated.trips.find((r) => r.id === nextRide.id).paid, true)
  await call('status', { ...start, trip: nextRide.id }, true, 400)
  const recovery = {
    ...ride,
    id: 'recovery',
    direct: false,
    status: 'charging',
    consent: Date.now(),
    billing: { intent: pi.id, customer: pi.customer, method: 'pm_mock' },
  }
  db.prepare('INSERT INTO trips VALUES(?,?,?,?)').run(
    recovery.id,
    account,
    ride.time,
    JSON.stringify(recovery),
  )
  Object.assign(pi, {
    metadata: { ride: 'recovery' },
    payment_method: 'pm_mock',
    status: 'requires_capture',
    amount_capturable: 100,
  })
  const authorized = 'payment_intent.amount_capturable_updated'
  assert.equal(await hook(authorized), 503)
  assert.equal(lookup('recovery').paid, false)
  assert.equal(await hook(authorized), 200)
  assert.equal(await hook(authorized), 200)
  assert.equal(captures, 2)
  assert.equal(lookup('recovery').status, 'approved')
  assert.equal(lookup('recovery').paid, true)
  assert.equal(receipts.length, 2)
  const copy = { trip: 'recovery', email: user.email }
  await call('emailReceipt', copy, false, 400)
  await call('emailReceipt', { ...copy, email: 'wrong@example.org' }, true, 400)
  assert.ok((await call('emailReceipt', copy)).ok)
  await call('emailReceipt', copy, true, 400)
  assert.equal(receipts.length, 3)
  assert.equal(captures, 2)
  db.prepare("DELETE FROM trips WHERE id='recovery'").run()
  const ref = { phone, charge: 'ch_other', amount: 1200 }
  assert.equal((await call('stripeBrowse', ref)).items.length, 1)
  await call('stripeLink', ref)
  await call('stripeLink', { ...ref, phone: '8165550101' }, true, 400)
  await call('stripeRefresh', { ...ref, phone: '8165550101' }, true, 400)
  assert.equal((await call('stripeBrowse', ref)).items.length, 0)
  assert.equal((await call('stripeLinked', ref)).items.length, 1)
  assert.equal(
    (await call('stripeReturn', { ...ref, base: 0, cents: 200 })).refunded,
    200,
  )
  await call('stripeReturn', { ...ref, base: 0, cents: 200 }, true, 400)
  assert.equal(
    (await call('stripeReturn', { ...ref, base: 200, cents: 1000 })).refunded,
    1200,
  )

  const removal = { id: contact.id, phone, revision: contact.revision }
  await call('deleteContact', removal, false, 400)
  assert.match(
    (await call('deleteContact', removal, true, 400)).error,
    /ride is still/,
  )
  await call('deleteRide', { trip }, true, 400)
  db.exec("UPDATE trips SET body=json_set(body,'$.status','completed')")
  db.prepare('INSERT INTO trips VALUES (?,?,?,?)').run(
    'unfinished',
    account,
    ride.time,
    JSON.stringify({
      ...ride,
      id: 'unfinished',
      status: 'setup',
      contactId: contact.id,
    }),
  )
  db.prepare(
    "UPDATE trips SET body=json_set(body,'$.refundStatus','pending') WHERE id=?",
  ).run(trip)
  assert.match(
    (await call('deleteContact', removal, true, 400)).error,
    /refund is pending/,
  )
  await call('deleteRide', { trip }, true, 400)
  db.prepare(
    "UPDATE trips SET body=json_remove(body,'$.refundStatus') WHERE id=?",
  ).run(trip)
  await call('deleteContact', { ...removal, revision: 'bad' }, true, 400)
  assert.ok((await call('deleteContact', removal)).ok)
  const directory = await call('contacts')
  assert.deepEqual(directory.hidden, [phone])
  assert.equal(directory.contacts.length, 0)
  assert.equal((await call('stripeLinked', ref)).items.length, 1)
  assert.equal((await call('riderAccounts')).accounts.length, 1)
  assert.equal((await call('trips')).trips.length, 2)
  assert.equal(lookup('unfinished').status, 'setup')
  await call('deleteRide', { trip }, false, 400)
  const beforeDelete = lookup(trip)
  assert.equal((await call('deleteRide', { trip })).trips.length, 1)
  assert.equal((await call('deleteRide', { trip })).trips.length, 1)
  assert.equal(
    (await call('trips')).trips.some((t) => t.id === trip),
    false,
  )
  const { driverDeletedAt, ...afterDelete } = lookup(trip)
  assert.ok(driverDeletedAt)
  assert.deepEqual(afterDelete, beforeDelete)
  assert.equal((await call('saveContact', user)).hidden.length, 0)
})
