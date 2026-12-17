const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createHmac } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
test('automatic SMS approval, opt-in, reminders, signed replies, opt-out and duplicate protection', async () => {
  const db = new DatabaseSync(':memory:')
  for (const f of fs.readdirSync('hosted/drizzle'))
    db.exec(fs.readFileSync('hosted/drizzle/' + f, 'utf8'))
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql)
      let data = []
      return {
        bind(...args) {
          data = args
          return this
        },
        run() {
          return { meta: stmt.run(...data) }
        },
        all() {
          return { results: stmt.all(...data) }
        },
        first() {
          return stmt.get(...data)
        },
      }
    },
  }
  const env = {
    DB,
    TWILIO_ACCOUNT: 'test',
    TWILIO_AUTH: 'test-secret',
    TWILIO_SERVICE: 'test-service',
    TWILIO_CAMPAIGN: 'test-campaign',
    TWILIO_FROM: '+18165550100',
  }
  let status = 'IN_PROGRESS'
  const sent = []
  const calls = []
  const mock = async (url, o) => {
    if (url.endsWith('/Calls.json')) {
      calls.push(Object.fromEntries(o.body))
      return Response.json({ sid: 'CA' + 'a'.repeat(32) })
    }
    if (url.endsWith('/Compliance/Usa2p'))
      return Response.json({
        compliance: [
          {
            campaign_status: status,
            sid: env.TWILIO_CAMPAIGN,
            account_sid: env.TWILIO_ACCOUNT,
            messaging_service_sid: env.TWILIO_SERVICE,
          },
        ],
      })
    if (!url.endsWith('/Messages.json')) throw Error('unexpected endpoint')
    sent.push(Object.fromEntries(o.body))
    return Response.json({ sid: 'SM' + String(sent.length).padStart(32, '0') })
  }
  const code = ['sms', 'payments', 'extras', 'booking', 'worker']
    .map((f) => fs.readFileSync('hosted/' + f + '.mjs', 'utf8'))
    .join('\n')
    .replace(
      'export default {',
      'return {scheduledConsent,smsQueue,smsTick,bookingReply,',
    )
  const worker = Function('fetch', code)(mock)
  const from = '+18165550120'
  let t = {
    id: 'demo',
    status: 'pending',
    phone: from.slice(-10),
    smsConsent: { number: from, optedIn: true },
    time: Date.now() + 25 * 60000,
    messages: [],
  }
  const save = () =>
    db
      .prepare('INSERT OR REPLACE INTO trips VALUES(?,?,?,?)')
      .run(t.id, 'owner', t.time, JSON.stringify(t))
  save()
  await worker.smsQueue(env, t, { ...t, status: 'setup' })
  assert.equal(sent.length, 0)
  assert.equal(
    db.prepare('select state from sms_events').get().state,
    'unregistered',
  )
  status = 'VERIFIED'
  await worker.smsQueue(
    env,
    { ...t, smsConsent: { ...t.smsConsent, optedIn: false } },
    { ...t, status: 'setup' },
  )
  await worker.smsQueue(env, { ...t, direct: true }, { ...t, status: 'setup' })
  assert.equal(sent.length, 0)
  const prior = t
  t = { ...t, status: 'approved', paid: true, captured: 2199 }
  save()
  await Promise.all([
    worker.smsQueue(env, t, prior),
    worker.smsQueue(env, t, prior),
  ])
  assert.equal(sent.length, 1)
  assert.match(sent[0].Body, /confirmed.*\$21\.99.*STOP/)
  assert.equal(sent[0].To, from)
  assert.equal(sent[0].From, env.TWILIO_FROM)
  await worker.smsTick(env)
  await worker.smsTick(env)
  assert.equal(sent.length, 2)
  assert.match(sent[1].Body, /Reminder/)
  const hook = async (fields, route = 'inbound', bad = false) => {
    const url = 'https://zypkc.com/twilio/' + route
    const values = {
      AccountSid: env.TWILIO_ACCOUNT,
      MessageSid: 'SM' + 'a'.repeat(32),
      From: from,
      To: env.TWILIO_FROM,
      ...fields,
    }
    const payload =
      url +
      Object.keys(values)
        .sort()
        .map((k) => k + values[k])
        .join('')
    const signature = createHmac('sha1', bad ? 'wrong' : env.TWILIO_AUTH)
      .update(payload)
      .digest('base64')
    return worker.fetch(
      new Request(url, {
        method: 'POST',
        headers: { 'X-Twilio-Signature': signature },
        body: new URLSearchParams(values),
      }),
      env,
    )
  }
  assert.equal((await hook({ Body: 'Forged' }, 'inbound', true)).status, 403)
  for (let i = 0; i < 2; i++)
    assert.equal((await hook({ Body: 'Outside & ready!' })).status, 200)
  t = JSON.parse(db.prepare('select body from trips').get().body)
  assert.equal(t.messages.length, 1)
  assert.equal(
    (await worker.bookingReply([t], true).json()).trips[0].messages[0].text,
    'Outside & ready!',
  )
  assert.equal(
    (await worker.bookingReply([t], false).json()).trips[0].messages.length,
    0,
  )
  const result = await worker.fetch(
    new Request('https://zypkc.com/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Driver-Key': 'driver' },
      body: JSON.stringify({ op: 'message', trip: t.id, text: 'On my way!' }),
    }),
    {
      ...env,
      DRIVER_DIGEST: require('node:crypto')
        .createHash('sha256')
        .update('driver')
        .digest('hex'),
    },
  )
  assert.equal(result.status, 200)
  assert.match(sent[2].Body, /Brent: On my way!/)
  const sid = 'SM' + String(3).padStart(32, '0')
  await hook({ MessageSid: sid, MessageStatus: 'delivered' }, 'status')
  assert.equal(
    db.prepare('select state from sms_events where sid=?').get(sid).state,
    'delivered',
  )
  await hook({ Body: 'STOP', MessageSid: 'SM' + 'b'.repeat(32) })
  await worker.smsQueue(env, { ...t, status: 'arrived' }, t)
  assert.equal(sent.length, 3)
  await hook({ Body: 'START', MessageSid: 'SM' + 'c'.repeat(32) })
  await worker.smsQueue(env, { ...t, status: 'canceled' }, t)
  assert.equal(sent.length, 4)
  assert.match(sent[3].Body, /canceled/)
  const direct = {
    ...t,
    id: 'dispatch',
    direct: true,
    name: 'Test Rider',
    email: 'test@example.com',
  }
  const profile = {
    name: direct.name,
    email: direct.email,
    phone: t.phone,
    smsConsent: {
      ...t.smsConsent,
      recordedAt: 42,
      disclosure: 'account-sms-v1',
    },
  }
  const put = db.prepare('INSERT OR REPLACE INTO profiles VALUES (?,?)')
  put.run('a'.repeat(64), JSON.stringify(profile))
  assert.equal(
    await worker.scheduledConsent(DB, {
      ...direct,
      email: 'other@example.com',
    }),
    null,
  )
  assert.equal(
    await worker.scheduledConsent(DB, { ...direct, walkUp: true }),
    null,
  )
  direct.smsConsent = await worker.scheduledConsent(DB, direct)
  t = direct
  save()
  await worker.smsQueue(env, t, { ...t, status: 'created' })
  assert.equal(sent.length, 5)
  assert.match(sent[4].Body, /Ride confirmed/)
  put.run('b'.repeat(64), JSON.stringify(profile))
  assert.equal(await worker.scheduledConsent(DB, t), null)
  db.prepare('DELETE FROM profiles WHERE id=?').run('b'.repeat(64))
  profile.smsConsent.optedIn = false
  put.run('a'.repeat(64), JSON.stringify(profile))
  const before = t
  t = { ...t, status: 'arrived' }
  save()
  await worker.smsQueue(env, t, before)
  assert.equal(sent.length, 5)
  env.DRIVER_DIGEST = require('node:crypto')
    .createHash('sha256')
    .update('driver')
    .digest('hex')
  const contact = async (op, extra = {}, driver = true) =>
    worker.fetch(
      new Request('https://zypkc.com/api', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(driver
            ? { 'X-Driver-Key': 'driver' }
            : { 'X-Rider': crypto.randomUUID() }),
        },
        body: JSON.stringify({ op, trip: t.id, number: from, ...extra }),
      }),
      env,
    )
  assert.equal((await contact('driverText', { text: 'Hi' })).status, 400)
  assert.equal(
    (await contact('enableRideTexts', { confirmed: true }, false)).status,
    400,
  )
  assert.equal(
    (await contact('enableRideTexts', { confirmed: true })).status,
    200,
  )
  assert.match(sent[5].Body, /arrived/)
  assert.equal(
    (await contact('enableRideTexts', { confirmed: true })).status,
    200,
  )
  assert.equal(sent.length, 6)
  assert.equal(
    (await (await contact('driverText', { text: 'At the curb' })).json()).state,
    'accepted',
  )
  assert.match(sent[6].Body, /At the curb/)
  await hook({ Body: 'STOP', MessageSid: 'SM' + 'f'.repeat(32) })
  assert.equal((await contact('driverText', { text: 'No' })).status, 400)
  assert.equal(sent.length, 7)
  assert.equal((await contact('callRider', {}, false)).status, 400)
  assert.equal((await contact('callRider')).status, 200)
  assert.equal(calls[0].From, env.TWILIO_FROM)
  assert.equal(calls[0].To, '+18164905539')
  const digits = {
    CallSid: 'CA' + 'a'.repeat(32),
    From: env.TWILIO_FROM,
    To: calls[0].To,
    Digits: '1',
  }
  assert.equal((await hook(digits, 'voice', true)).status, 403)
  const bridge = await hook(digits, 'voice')
  assert.equal(bridge.status, 200)
  assert.ok((await bridge.text()).includes('<Number>' + from + '</Number>'))
  assert.equal((await hook(digits, 'voice')).status, 403)
  db.close()
})
