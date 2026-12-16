const test = require('node:test'),
  assert = require('node:assert/strict'),
  { spawn } = require('node:child_process')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
test('multi-passenger access and revocation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zytest'))
  const server = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      TEST_DATA: dir,
      PORT: 4371,
      DRIVER_PIN: '32102000',
      MUSIC_TOKEN: '',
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
      const res = await fetch('http://127.0.0.1:4371/api', {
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
  const base = await d('driver', { pin: '32102000' })
  await d('music', { epoch: base.music.epoch, op: 'service' })
  const first = await a('join'),
    second = await b('join'),
    epoch = first.music.epoch
  assert.equal(second.number, 2)
  assert.equal(second.rates, undefined)
  const track = await a('music', { epoch, op: 'add', song: 'demo1' })
  await assert.rejects(
    b('music', { epoch, op: 'pause', qid: track.music.now.qid }),
  )
  await b('music', { epoch, op: 'add', song: 'demo2' })
  const kicked = await d('music', { epoch, op: 'kick', person: second.owner })
  assert.equal(kicked.music.queue.length, 0)
  await assert.rejects(b('join'))
  await d('music', { epoch, op: 'end' })
  await assert.rejects(a('music', { epoch, op: 'add', song: 'demo2' }))
  assert.equal((await b('join')).number, 3)
})
