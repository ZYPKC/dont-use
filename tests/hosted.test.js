const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  { DatabaseSync } = require('node:sqlite')
for (const mode of ['paid', 'decline', 'cash', 'series'])
  test('Stripe approval ' + mode, async () => {
    const decline = mode === 'decline'
    const db = new DatabaseSync(':memory:')
    db.exec(fs.readFileSync('hosted/drizzle/0001.sql', 'utf8'))
    const DB = {
      prepare(sql) {
        let v = []
        const stmt = db.prepare(sql)
        return {
          bind(...data) {
            v = data
            return this
          },
          all() {
            return { results: stmt.all(...v) }
          },
          first() {
            return stmt.get(...v)
          },
          run() {
            return { meta: stmt.run(...v) }
          },
        }
      },
    }
    db.exec(fs.readFileSync('hosted/drizzle/0002.sql', 'utf8'))
    db.exec(fs.readFileSync('hosted/drizzle/0003.sql', 'utf8'))
    db.exec(fs.readFileSync('hosted/drizzle/0007.sql', 'utf8'))
    DB.batch = (stmts) => stmts.map((x) => x.run())
    let cardOwner
    let ride,
      pi,
      charges = 0,
      refunds = 0
    const mail = []
    const mock = async (url, o) => {
      if (url === 'https://api.resend.com/emails') {
        mail.push({ ...JSON.parse(o.body), key: o.headers['Idempotency-Key'] })
        if (mail.length === 1 && mail[0].subject.includes('refund'))
          return Response.json({}, { status: 503 })
        return Response.json({ id: 'mail-test' })
      }
      const p = new URL(url).pathname,
        data = Object.fromEntries(new URLSearchParams(o.body))
      const ok = (x) => Response.json({ livemode: true, ...x })
      if (p === '/v1/token')
        return ok({ accessToken: 'test', expiresInSeconds: 900 })
      if (
        p === '/v1/directions' &&
        new URL(url).searchParams.get('requestsAlternateRoutes') === 'true'
      ) {
        return ok({
          routes: [
            { name: 'Slow', durationSeconds: 900, stepIndexes: [0] },
            { name: 'Fast', durationSeconds: 620, stepIndexes: [1] },
          ],
          steps: [
            { stepPathIndex: 0 },
            { stepPathIndex: 1, instructions: 'Turn left' },
          ],
          stepPaths: [
            [0, 1],
            [0, 2],
          ].map((pair) =>
            pair.map((n) => ({ latitude: 39 + n * 0.01, longitude: -94 })),
          ),
        })
      }
      if (p === '/v1/directions')
        return ok({
          routes: [
            { distanceMeters: 12000, durationSeconds: 1200, stepIndexes: [0] },
          ],
          steps: [{ stepPathIndex: 0 }],
          stepPaths: [
            [
              { latitude: 39, longitude: -94 },
              { latitude: 39.1, longitude: -94.1 },
            ],
          ],
        })
      if (p === '/v1/customers') return ok({ id: 'cus_1' })
      if (p === '/v1/setup_intents') {
        cardOwner = data['metadata[account]']
        ride = data['metadata[ride]']
        assert.equal(data.usage, 'off_session')
        return ok({ id: 'seti_1', client_secret: 'test' })
      }
      if (p === '/v1/setup_intents/seti_1' && cardOwner)
        return ok({
          status: 'succeeded',
          usage: 'off_session',
          metadata: { account: cardOwner },
          payment_method: {
            type: 'card',
            id: 'pm_1',
            card: {
              brand: 'visa',
              last4: '4242',
              exp_month: 12,
              exp_year: 2030,
            },
          },
        })
      if (p === '/v1/setup_intents/seti_1')
        return ok({
          status: 'succeeded',
          usage: 'off_session',
          customer: 'cus_1',
          payment_method: 'pm_1',
          metadata: { ride },
        })
      if (p === '/v1/payment_intents') {
        pi = {
          id: 'pi_1',
          amount: +data.amount,
          customer: data.customer,
          currency: 'usd',
          metadata: { ride: data['metadata[ride]'] },
          status: 'requires_confirmation',
        }
        return ok(pi)
      }
      if (p === '/v1/payment_intents/pi_1') return ok(pi)
      if (p === '/v1/payment_intents/pi_1/confirm') {
        charges++
        assert.equal(data.off_session, 'true')
        if (decline)
          return Response.json(
            { error: { type: 'card_error' } },
            { status: 402 },
          )
        pi.status = 'requires_capture'
        return ok({ ...pi, amount_capturable: pi.amount })
      }
      if (p === '/v1/payment_intents/pi_1/capture') {
        assert.equal(+data.amount_to_capture, pi.amount)
        pi.status = 'succeeded'
        pi.amount_received = pi.amount
        return ok(pi)
      }
      if (p === '/v1/refunds') {
        refunds++
        assert.equal(+data.amount, refunds === 1 ? 200 : 1480)
        return Response.json({
          object: 'refund',
          id: 're_' + refunds,
          payment_intent: 'pi_1',
          amount: +data.amount,
          status: 'succeeded',
        })
      }
      throw Error(p)
    }
    const code = ['sms', 'payments', 'extras', 'booking', 'worker']
      .map((n) => fs.readFileSync('hosted/' + n + '.mjs', 'utf8'))
      .join('\n')
      .replace('export default {', 'return {')
    let clock = Date.parse('2027-01-02T18:00:00Z')
    const app = Function(
      'fetch',
      'Date',
      code,
    )(
      mock,
      class extends Date {
        static now() {
          return clock
        }
      },
    )
    const env = {
      DB,
      STRIPE_SECRET: 'fake',
      RESEND_API_KEY: 'fake',
      RESEND_FROM: 'rides@example.org',
      DRIVER_DIGEST: require('crypto')
        .createHash('sha256')
        .update('private')
        .digest('hex'),
    }
    const sid = crypto.randomUUID()
    const call = async (op, d = false, fields = {}) =>
      (
        await app.fetch(
          new Request('https://zypkc.com/api', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Rider': sid,
              ...(d ? { 'X-Driver-Key': 'private' } : {}),
            },
            body: JSON.stringify({ op, trip: ride, ...fields }),
          }),
          env,
        )
      ).json()
    if (mode === 'paid') {
      const coords = { origin: [39, -94], destination: [39.02, -94] }
      assert.ok((await call('trafficRoutes', false, coords)).error)
      assert.ok(
        (await call('trafficRoutes', true, { ...coords, origin: [100, -94] }))
          .error,
      )
      const { routes } = await call('trafficRoutes', true, coords)
      assert.deepEqual(
        routes.map((x) => x.name),
        ['Fast', 'Slow'],
      )
      assert.equal(routes[0].steps[0].instruction, 'Turn left')
      assert.deepEqual(routes[0].steps[0].points.at(-1), coords.destination)
      const initial = await call('state', true)
      const start = await call('service', true, { epoch: initial.epoch })
      const visitor = await call('state')
      assert.equal(visitor.joined, false)
      assert.ok((await call('join')).error)
      assert.deepEqual((await call('state', true)).people, [])
      await call('saveProfile', false, {
        name: 'Test Person',
        phone: '8165550100',
        email: 'test@example.com',
      })
      assert.ok((await call('addCard')).error)
      const setup = await call('addCard', false, { consent: true })
      const list = await call('saveCard', false, { setup: setup.setup })
      assert.equal(list.cards[0].last4, '4242')
      assert.equal(list.cards[0].method, undefined)
      assert.ok((await call('cards', true)).error)
      const removed = await call('removeCard', false, {
        card: list.cards[0].id,
      })
      assert.equal(removed.cards.length, 0)
      const join = { epoch: visitor.joinEpoch, intent: 'joinMusic' }
      assert.equal((await call('join', false, join)).joined, true)
      await call('join', false, join)
      assert.equal((await call('state', true)).people.length, 1)
      const end = await call('end', true, { epoch: start.epoch })
      assert.deepEqual(end.people, [])
      assert.ok((await call('join', false, join)).error)
      assert.equal((await call('state')).joined, false)
      assert.deepEqual((await call('state', true)).people, [])
      assert.equal(
        (await call('join', false, { ...join, epoch: end.epoch })).num,
        2,
      )
      const disabled = await call('disable', true, { epoch: end.epoch })
      assert.equal(disabled.disabled, true)
      const kicked = await call('kick', true, { epoch: end.epoch, num: 2 })
      assert.equal(kicked.disabled, false)
      assert.ok((await call('disable', true, { epoch: end.epoch })).error)
    }
    const args = {
      name: 'Test Rider',
      phone: '5555555555',
      email: 'test@example.org',
      from: 'first',
      to: 'last',
      time: clock + 172800000,
      count: 1,
      tip: 20,
    }
    const customer = {
      name: 'Local Test',
      phone: '+1 (816) 555-0131',
      address: 'Home',
      notes: 'Private',
    }
    assert.ok((await call('contacts')).error)
    assert.ok((await call('saveContact', false, customer)).error)
    const record = (await call('saveContact', true, customer)).contacts[0]
    assert.equal(record.phone, '8165550131')
    assert.ok((await call('saveContact', true, customer)).error)
    assert.equal(
      (await call('saveContact', true, { ...record, notes: 'Edited' }))
        .contacts[0].notes,
      'Edited',
    )
    assert.ok((await call('saveContact', true, record)).error)
    assert.equal((await call('trips')).trips.length, 0)
    const soon = { ...args, time: clock + 60000 }
    const preview = await call('estimate', false, soon)
    assert.equal(preview.tooSoon, true)
    assert.equal(preview.fare, 1400)
    assert.ok(
      (await call('request', false, { ...soon, total: 1680, authorize: true }))
        .error,
    )
    const manual = {
      ...soon,
      requestId: crypto.randomUUID(),
      total: 1400,
      tip: 0,
    }
    assert.ok((await call('scheduleRide', false, manual)).error)
    assert.ok(
      (await call('scheduleRide', true, { ...manual, ridePrice: -1 })).error,
    )
    const saved = await call('scheduleRide', true, {
      ...manual,
      ridePrice: 1250,
    })
    assert.equal(saved.trips[0].fare, 1250)
    const change = { trip: manual.requestId, previous: 1250, cents: 1350 }
    assert.ok((await call('editPrice', false, change)).error)
    assert.equal((await call('editPrice', true, change)).trips[0].total, 1350)
    assert.ok((await call('editPrice', true, change)).error)
    assert.ok((await call('rideRoute', false, change)).error)
    assert.deepEqual((await call('rideRoute', true, change)).geometry, [
      [
        [39, -94],
        [39.1, -94.1],
      ],
    ])
    assert.equal(saved.trips?.[0]?.status, 'approved', saved.error)
    assert.equal(saved.trips[0].paid, false)
    assert.equal(saved.trips[0].direct, true)
    {
      const directRoute = { trip: manual.requestId }
      assert.ok((await call('viewRoute', false, directRoute)).error)
      const shared = await call('shareRoute', true, directRoute)
      const [ref, expiry, token] = shared.link.split('#route=')[1].split('.')
      const access = { trip: ref, expires: Number(expiry), token }
      assert.ok(
        (await call('viewRoute', false, { ...access, token: 'bad' })).error,
      )
      const preview = await call('viewRoute', false, access)
      assert.equal(preview.fare, 1350)
      assert.equal(preview.phone, undefined)
      const edit = {
        ...access,
        previous: 1350,
        revision: 0,
        to: 'Changed address',
      }
      assert.ok(
        (await call('changeRoute', false, { ...edit, override: 1 })).error,
      )
      assert.equal((await call('changeRoute', false, edit)).fare, 1350)
      assert.ok((await call('changeRoute', false, edit)).error)
      assert.equal(
        (
          await call('changeRoute', true, {
            ...edit,
            revision: 1,
            to: manual.to,
            override: null,
          })
        ).fare,
        1400,
      )
    }
    assert.equal((await call('scheduleRide', true, manual)).trips.length, 1)
    assert.ok(
      (
        await call('scheduleRide', true, {
          ...manual,
          requestId: crypto.randomUUID(),
        })
      ).error,
    )
    assert.equal((await call('trips')).trips.length, 0)
    assert.equal(charges, 0)
    db.prepare('DELETE FROM trips WHERE id=?').run(manual.requestId)
    if (mode === 'cash') {
      const walk = {
        ...manual,
        requestId: crypto.randomUUID(),
        walkUp: true,
        time: 0,
        name: '',
        phone: '',
        email: '',
      }
      const trip = walk.requestId
      assert.ok((await call('scheduleRide', false, walk)).error)
      assert.ok((await call('estimate', false, walk)).error)
      assert.equal((await call('estimate', true, walk)).fare, 1400)
      const created = await call('scheduleRide', true, walk)
      assert.equal(created.trips?.[0]?.status, 'arrived', created.error)
      assert.equal(created.trips[0].time, clock)
      assert.equal((await call('scheduleRide', true, walk)).trips.length, 1)
      assert.ok((await call('status', true, { trip, status: 'riding' })).error)
      assert.ok((await call('cash', false, { trip })).error)
      assert.equal((await call('cash', true, { trip })).trips[0].paid, true)
      assert.ok((await call('cash', true, { trip })).error)
      assert.equal(
        (await call('transactions', true, { walkUpId: trip })).entries[0]
          .method,
        'Cash',
      )
      for (const status of ['riding', 'completed'])
        assert.ok((await call('status', true, { trip, status })).trips)
      assert.equal(charges, 0)
      db.prepare('DELETE FROM trips WHERE id=?').run(trip)
    }
    if (mode === 'paid') {
      const trip = crypto.randomUUID(),
        walk = {
          ...manual,
          requestId: trip,
          walkUp: true,
          name: '',
          phone: '',
          time: 0,
        }
      await call('scheduleRide', true, walk)
      const payment = {
        trip,
        received: true,
        amount: 1400,
        method: 'Tap to Pay',
      }
      assert.ok((await call('markPaid', false, payment)).error)
      assert.ok(
        (await call('markPaid', true, { ...payment, received: false })).error,
      )
      assert.ok((await call('markPaid', true, { ...payment, amount: 1 })).error)
      assert.ok(
        (await call('markPaid', true, { ...payment, method: 'unknown' })).error,
      )
      assert.equal((await call('markPaid', true, payment)).trips[0].paid, true)
      assert.ok((await call('markPaid', true, payment)).error)
      assert.ok((await call('cash', true, { trip })).error)
      assert.ok((await call('pickupCheckout', true, { trip })).error)
      const history = (await call('transactions', true, { walkUpId: trip }))
        .entries[0]
      assert.equal(history.method, 'Tap to Pay')
      assert.equal(history.paid, 1400)
      assert.ok(
        (await call('editPrice', true, { trip, previous: 1400, cents: 1300 }))
          .error,
      )
      assert.ok((await call('status', true, { trip, status: 'riding' })).trips)
      const refund = { trip, cents: 200, base: 0 }
      assert.ok((await call('refund', true, refund)).error)
      assert.equal(
        (await call('refund', true, { ...refund, externalReturned: true }))
          .trips[0].refunded,
        200,
      )
      assert.equal(charges + refunds, 0)
      assert.equal(mail.length, 2)
      assert.match(mail[0].text, /Payment method: Tap to Pay/)
      assert.match(mail[1].text, /Refund recorded/)
      mail.length = 0
      db.prepare('DELETE FROM trips WHERE id=?').run(trip)
    }
    const estimate = await call('estimate', false, args)
    assert.equal(estimate.fare, 1400)
    assert.ok((await call('paymentHealth')).error)
    assert.ok((await call('request', false, { ...args, total: 1680 })).error)
    assert.ok(
      (await call('request', false, { ...args, total: 1, authorize: true }))
        .error,
    )
    assert.equal(ride, undefined)
    assert.ok(
      (
        await call('request', false, {
          ...args,
          total: 1680,
          authorize: true,
          payment: 'cash',
          stops: ['extra'],
        })
      ).error,
    )
    if (mode === 'cash') args.payment = 'cash'
    if (mode === 'series')
      args.extra = [{ time: args.time + 86400000, reverse: true }]
    const setup = await call('request', false, {
      ...args,
      ...(mode === 'paid'
        ? { smsOptIn: true }
        : mode === 'cash'
          ? { smsOptIn: false }
          : mode === 'series'
            ? { smsOptIn: 'false' }
            : {}),
      total: mode === 'series' ? 3360 : 1680,
      authorize: true,
    })
    assert.equal(setup.secret, 'test', setup.error)
    assert.equal((await call('trips', true)).trips.length, 0)
    const r = await call(decline ? 'trips' : 'confirm')
    assert.equal(r.trips[0].status, 'pending')
    assert.equal(r.trips[0].smsConsent, undefined)
    const storedConsent = JSON.parse(
      db.prepare('SELECT body FROM trips WHERE id=?').get(setup.trip).body,
    ).smsConsent
    assert.equal(storedConsent.optedIn, mode === 'paid')
    assert.equal(
      storedConsent.number,
      '+1' + args.phone.replace(/\D/g, '').slice(-10),
    )
    assert.equal(storedConsent.disclosure, 'ride-sms-v1')
    assert.equal(storedConsent.source, 'https://zypkc.com/book')
    assert.ok(storedConsent.recordedAt > 0)
    assert.equal(charges, 0)
    assert.equal(r.trips[0].billing, undefined)
    assert.ok((await call('status', false, { status: 'approved' })).error)
    const result = await call('status', true, { status: 'approved' })
    const t = (await call('trips')).trips[0]
    if (mode === 'series') {
      assert.equal(result.trips.length, 2, result.error)
      assert.equal(charges, 1)
      assert.equal(t.from, 'last')
      assert.equal(t.deferred, true)
      assert.equal((await call('due', true)).done, 0)
      clock = Date.parse('2027-01-05T05:59:59Z')
      assert.equal((await call('due', true)).done, 0)
      clock += 1000
      assert.equal((await call('due', true)).done, 1)
      assert.equal((await call('due', true)).done, 0)
      assert.equal(charges, 2)
      return
    }
    if (mode === 'cash') {
      assert.equal(t.status, 'approved', result.error)
      assert.ok((await call('gps', true, { lat: 39, lon: -94 })).error)
      assert.ok((await call('rate', false, { cents: 100 })).error)
      assert.ok((await call('rate', true, { cents: 3200 })).trips)
      assert.equal(
        (
          await call('estimate', false, {
            ...args,
            time: args.time + 86400000,
            from: args.to,
            to: args.from,
          })
        ).fare,
        3200,
      )
      assert.equal(charges, 0)
      const booked = clock
      assert.ok((await call('status', true, { status: 'on the way' })).trips)
      clock += 600000
      assert.ok((await call('status', true, { status: 'arrived' })).trips)
      clock += 123000
      assert.ok((await call('status', true, { status: 'riding' })).error)
      assert.ok((await call('cash')).error)
      assert.equal((await call('cash', true)).trips[0].paid, true)
      const cashHistory = (await call('transactions')).entries[0]
      assert.equal(cashHistory.method, 'Cash')
      assert.equal(cashHistory.paid, 1680)
      assert.ok((await call('refund', true, { cents: 100, base: 0 })).error)
      const cashReturn = { cashReturned: true, cents: 300, base: 0 }
      assert.match(mail[0].text, /Payment method: Cash/)
      assert.ok((await call('refund', false, cashReturn)).error)
      assert.equal(
        (await call('refund', true, cashReturn)).trips[0].refunded,
        300,
      )
      assert.ok((await call('refund', true, cashReturn)).error)
      assert.equal(refunds, 0)
      assert.ok((await call('cash', true)).error)
      assert.ok((await call('status', true, { status: 'riding' })).trips)
      assert.equal(charges, 0)
      assert.ok((await call('gps', true, { lat: 39, lon: -94 })).ok)
      assert.equal((await call('gps')).point.lat, 39)
      clock += 10000
      await call('gps', true, { lat: 39.001, lon: -94 })
      const changed = await call('changeRoute', false, {
        revision: 0,
        previous: 1400,
        stop: 'Coffee shop',
        to: 'New drop-off',
      })
      assert.deepEqual(changed.stops, ['Coffee shop'])
      assert.equal(changed.fare, 2445)
      assert.equal(charges, 0)
      clock += 320000
      const completed = (await call('status', true, { status: 'completed' }))
        .trips[0]
      assert.equal(completed.history.waitSeconds, 123)
      assert.equal(completed.history.travelSeconds, 330)
      assert.equal(completed.history.scheduledAt, booked)
      assert.equal(completed.history.endedAt, clock)
      assert.ok(completed.history.gpsMiles > 0.06)
      assert.equal(completed.history.edits.at(-1).by, 'Rider')
      const entry = (await call('transactions')).entries[0]
      assert.equal(entry.paid, 1680)
      assert.equal(entry.tip, 280)
      assert.equal(entry.history.waitSeconds, 123)
      assert.ok(
        (
          await call('changeRoute', false, {
            revision: 1,
            previous: 2445,
            to: 'Another stop',
          })
        ).error,
      )
      assert.ok((await call('gps')).error)
      return
    }
    if (decline) assert.equal(mail.length, 0)
    assert.equal(t.paid, !decline, result.error)
    assert.equal(t.status, decline ? 'payment required' : 'approved')
    await call('status', true, { status: 'approved' })
    assert.equal(charges, 1)
    if (!decline) {
      const part = { cents: 200, base: 0, reason: 'Fare correction' }
      assert.ok((await call('refund', false, part)).error)
      assert.ok((await call('refund', true, { cents: 2000, base: 0 })).error)
      assert.equal(mail.length, 1)
      assert.match(mail[0].text, /Total paid: \$16\.80/)
      assert.match(mail[0].html, /Payment receipt/)
      mail.length = 0
      const updated = await call('refund', true, part)
      assert.equal(updated.trips[0].refunded, 200)
      assert.equal(updated.trips[0].pendingMail, undefined)
      assert.equal(mail.length, 1)
      clock += 61000
      await call('due', true)
      assert.equal(mail.length, 2)
      assert.deepEqual(mail[0], mail[1])
      assert.match(mail[0].text, /\$2\.00/)
      assert.deepEqual(mail[0].to, [t.email])
      const ledger = (await call('transactions')).entries[0]
      assert.equal(ledger.paid - ledger.refunded, 1480)
      assert.equal(ledger.refunds[0].reason, 'Fare correction')
      assert.equal(ledger.reference, undefined)
      assert.ok(
        (await call('transactions', false, { phone: args.phone })).error,
      )
      const customerLedger = await call('transactions', true, {
        phone: args.phone,
      })
      assert.equal(customerLedger.entries[0].reference, 'pi_1')
      assert.equal(customerLedger.entries[0].refundable, 1480)
      assert.equal(customerLedger.entries[0].refunds[0].reference, 're_1')
      const savedCustomer = (
        await call('saveContact', true, args)
      ).contacts.find((c) => c.phone === args.phone)
      assert.ok(savedCustomer)
      const newPhone = '8165550198'
      await call('saveContact', true, { ...savedCustomer, phone: newPhone })
      assert.equal(
        (await call('transactions', true, { phone: newPhone })).entries.length,
        1,
      )
      assert.equal(
        (await call('transactions', true, { phone: args.phone })).entries
          .length,
        0,
      )
      assert.ok((await call('refund', true, part)).error)
      assert.equal(refunds, 1)
      await call('cancel')
      await call('cancel')
      assert.equal(mail.length, 3)
      assert.match(mail[2].text, /canceled/)
      assert.match(mail[2].text, /\$14\.80/)
      assert.notEqual(mail[2].key, mail[0].key)
      assert.equal(refunds, 2)
      const canceled = (await call('transactions')).entries[0]
      assert.equal(canceled.refunds.length, 2)
      assert.equal(canceled.paid, canceled.refunded)
      assert.equal(canceled.tip, 280)
    }
  })
