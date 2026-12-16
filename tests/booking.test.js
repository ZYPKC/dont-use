const test = require('node:test'),
  assert = require('node:assert/strict'),
  { spawn } = require('node:child_process')
const { local, minute, hour } = require('../rules')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
test('booking, hidden data, conflicting dates, refunds, cash and card failure', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zyrides'))
  const server = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      TEST_DATA: dir,
      PORT: 4372,
      DRIVER_PIN: '32102000',
      MAPS_ACCESS_TOKEN: '',
    },
  })
  t.after(() => server.kill())
  await new Promise((ok, err) => {
    server.stdout.once('data', ok)
    server.once('exit', () => err(Error('Test server stopped')))
  })
  function client() {
    let cookie = ''
    return async (action, args = {}) => {
      const res = await fetch('http://127.0.0.1:4372/api', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...args }),
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error)
      cookie = res.headers.get('set-cookie').split(';')[0]
      return data
    }
  }
  const d = client(),
    a = client(),
    b = client()
  await d('driver', { pin: '32102000' })
  const good = 'Approved • 4242',
    bad = 'Declined • 0002'
  async function register(c, n) {
    const reg = await c('register', {
      name: 'Demo ' + n,
      email: n + '@example.org',
      phone: '555000000' + n,
      password: 'fake-test-only',
    })
    await c('verify', {
      uid: reg.uid,
      code: reg.demoCode,
      emailCode: reg.demoEmail,
    })
    return (await c('profile', { card: good })).me.id
  }
  const uid = await register(a, 1)
  await register(b, 2)
  await d('admin', { op: 'note', uid, notes: 'internal' })
  await d('admin', { op: 'fixed', uid, from: 'A', to: 'B', price: 20 })
  const at = (n) => local(Date.now() + n * hour).toISO()
  const book = async (c, times, extra = {}) => {
    const args = {
      times,
      from: 'B',
      to: 'A',
      miles: 12.4,
      passengers: 2,
      tip: 20,
      agree: true,
      ...extra,
    }
    const { quote } = await c('quote', args)
    return (await c('book', { ...args, quoted: quote })).rides.at(-1)
  }
  const date = at(76)
  const r1 = await book(a, [date]),
    r2 = await book(b, [date, at(100)])
  assert.equal(r1.base, 2000)
  assert.equal(r2.base, 2119)
  assert.equal(r1.rates, undefined)
  assert.equal((await a('state')).me.notes, undefined)
  await assert.rejects(b('ride', { op: 'cancel', id: r1.id }))
  await d('ride', { op: 'accept', series: true, id: r1.id })
  assert.deepEqual(
    (await b('state')).rides.map((x) => x.status),
    ['declined', 'pending'],
  )
  const canceled = (await a('ride', { op: 'cancel', id: r1.id })).rides[0]
  assert.equal(canceled.final, 0)
  assert.equal(canceled.ledger.at(-1).cents, -2400)
  await assert.rejects(book(a, [at(3)], { method: 'cash', stops: ['C'] }))
  const cash = await book(a, [at(4)], { method: 'cash' })
  await d('ride', { op: 'accept', id: cash.id })
  const fee = (await a('ride', { op: 'cancel', id: cash.id })).rides.at(-1)
  assert.equal(fee.final, 2000)
  assert.equal(fee.ledger[0].cents, 2000)
  await a('profile', { card: bad })
  const fail = await book(a, [at(6)], { card: bad })
  const dispatch = (op) => d('ride', { op, id: fail.id })
  await dispatch('accept')
  await dispatch('go')
  await dispatch('arrive')
  assert.ok((await dispatch('start')).notice)
  await a('ride', { op: 'retry', id: fail.id, card: good })
  await dispatch('start')
  await dispatch('end')
  assert.match((await a('state')).rides.at(-1).receipt, /Total \$24.00/)
  const later = await book(a, [at(150)], { card: good })
  await d('ride', { op: 'accept', id: later.id })
  await d('admin', { op: 'block', uid })
  assert.equal((await a('state')).rides.at(-1).final, 0)
  await assert.rejects(book(a, [at(180)]))
})
