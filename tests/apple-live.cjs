const { spawn } = require('node:child_process')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const assert = require('node:assert/strict')
const port = 4383
const pin = require('node:crypto').randomBytes(16).toString('hex')
const srv = spawn(process.execPath, ['server.js'], {
  env: {
    ...process.env,
    TEST_LAN: 'no',
    APPLE_SERVICES: 'on',
    TEST_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'zy-apple-')),
    PORT: port,
    DRIVER_PIN: pin,
  },
})
let cookie = ''
async function call(action, payload = {}) {
  const res = await fetch('http://127.0.0.1:' + port + '/api', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...payload }),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error)
  cookie = res.headers.get('set-cookie').split(';')[0]
  return data
}
async function run() {
  await new Promise((ok, err) => {
    srv.stdout.once('data', ok)
    srv.once('exit', () => err(Error('Server unavailable')))
  })
  const state = await call('driver', { pin })
  assert.ok(state.maps && state.apple)
  const results = await call('search', { term: 'jazz' })
  assert.ok(results.songs.length && /^\d+$/.test(results.songs[0].id))
  const customer = await call('admin', {
    op: 'create',
    name: 'Test Rider',
    phone: '5551234567',
  })
  const res = await call('quote', {
    uid: customer.users[0].id,
    from: '39.0997,-94.5786',
    to: '39.0837,-94.5855',
    times: [new Date(Date.now() + 86400000).toISOString()],
    passengers: 1,
    tip: 0,
    method: 'card',
  })
  assert.ok(res.quote[0].base > 0)
  console.log(
    'Apple Music songs:',
    results.songs.length,
    'Apple Maps fare in cents:',
    res.quote[0].base,
  )
}
run()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  .finally(() => srv.kill())
