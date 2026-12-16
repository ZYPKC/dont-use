const uid = () => crypto.randomUUID()
const digest = async (v) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)),
    ),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('')
const answer = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const guard = (ok, msg = 'Access denied') => {
  if (!ok) throw new Error(msg)
}
const fresh = () => ({
  epoch: uid(),
  service: false,
  people: [],
  queue: [],
  now: null,
  paused: false,
  disabled: false,
  number: 0,
})
async function apple(env, path) {
  const r = await fetch('https://api.music.apple.com/v1/catalog/us/' + path, {
    headers: { Authorization: 'Bearer ' + env.APPLE_AUTH },
    redirect: 'manual',
  })
  guard(r.ok, 'Music search unavailable. Try again.')
  const data = await r.json()
  return (data.data || data.results?.songs?.data || []).map((t) => ({
    id: t.id,
    title: t.attributes.name,
    artist: t.attributes.artistName,
  }))
}
async function serve(req, env) {
  const url = new URL(req.url),
    path = url.pathname
  if (path != '/api') {
    if (
      url.hostname !== 'zypkc.com' &&
      ['/', '/scan', '/book', '/driver'].includes(path)
    )
      return Response.redirect('https://zypkc.com' + path + url.search, 302)
    const asset =
      files[
        path === '/book' ||
        path === '/' ||
        path === '/scan' ||
        path === '/driver'
          ? '/index.html'
          : path
      ]
    if (!asset) return new Response('Not found', { status: 404 })
    return new Response(
      asset[0] === 'image/png'
        ? Uint8Array.from(atob(asset[1]), (c) => c.charCodeAt(0))
        : asset[1],
      {
        headers: {
          'Content-Type': asset[0],
          'Cache-Control':
            asset[0] === 'image/png' ? 'public,max-age=3600' : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
        },
      },
    )
  }
  guard(
    req.method === 'POST' &&
      req.headers.get('Content-Type')?.startsWith('application/json'),
  )
  guard(!req.headers.get('Origin') || req.headers.get('Origin') === url.origin)
  const raw = await req.text()
  guard(raw.length < 9000)
  const b = JSON.parse(raw),
    op = b.op || 'state',
    db = env.DB
  const key = req.headers.get('X-Driver-Key'),
    driver = !!key && (await digest(key)) === env.DRIVER_DIGEST
  if (key && !driver) return answer({ error: 'Check driver code' }, 401)
  const sid = req.headers.get('X-Rider')
  guard(driver || /^[a-f0-9-]{36}$/.test(sid || ''))
  const me = driver ? 'driver' : await digest(sid)
  if (op === 'paymentHealth') {
    guard(driver)
    const check = await stripe(env, 'balance')
    return answer({ connected: check.livemode === true })
  }
  if (op === 'suggest') return suggest(env, b)
  if (op === 'due') {
    guard(driver)
    return runDue(env)
  }
  if (op === 'gps') return gps(db, driver, me, b)
  if (op === 'profile' || op === 'saveProfile') {
    guard(!driver)
    return profile(db, me, { ...b, env })
  }
  if (op === 'catalog') {
    const term = clean(b.term, 90)
    return answer({
      songs: await apple(
        env,
        'search?types=songs&limit=16&term=' + encodeURIComponent(term),
      ),
    })
  }
  if (
    [
      'rate',
      'move',
      'cash',
      'trips',
      'request',
      'estimate',
      'message',
      'cancel',
      'status',
      'confirm',
    ].includes(op)
  )
    return bookings(env, me, driver, b)
  let songs
  for (let retry = 0; retry < 5; retry++) {
    const row = await db
      .prepare('SELECT revision,body FROM service WHERE id=1')
      .first()
    const s = row ? JSON.parse(row.body) : fresh(),
      orig = JSON.stringify(s)
    let p = s.people.find((x) => x.hash === me)
    const next = () => {
      s.now = s.queue.shift() || null
      s.paused = false
    }
    if (op === 'join') {
      guard(s.service, 'Brent has not started music service yet.')
      guard(!p?.blocked, 'Disconnected for this ride.')
      if (!p) {
        p = { hash: me, num: ++s.number }
        s.people.push(p)
      }
    } else if (op !== 'state') {
      guard(driver || (s.service && p && !p.blocked && !s.disabled))
      guard(
        s.epoch === b.epoch,
        'Ride has ended. Scan again for your next ride.',
      )
      if (op === 'search') {
        const term = String(b.term || '')
          .trim()
          .slice(0, 90)
        guard(term, 'Enter a song or artist.')
        songs = await apple(
          env,
          'search?types=songs&limit=16&term=' + encodeURIComponent(term),
        )
      } else if (op === 'add') {
        guard(/^\d+$/.test(b.id))
        const [t] = await apple(env, 'songs/' + b.id)
        guard(t, 'Track unavailable')
        const i = s.queue.findIndex((x) => x.playlist)
        s.queue.splice(i < 0 ? s.queue.length : i, 0, {
          ...t,
          qid: uid(),
          num: driver ? 0 : p.num,
        })
        if (!s.now) next()
      } else if (['pause', 'skip', 'finished'].includes(op)) {
        guard(s.now && s.now.qid === b.qid && (driver || s.now.num === p.num))
        if (op === 'pause') s.paused = !s.paused
        else next()
      } else if (op === 'remove' || op === 'up') {
        const i = s.queue.findIndex((t) => t.qid === b.qid)
        guard(
          i >= 0 && (driver || (op === 'remove' && s.queue[i].num === p.num)),
        )
        const [item] = s.queue.splice(i, 1)
        if (op === 'up') s.queue.splice(Math.max(0, i - 1), 0, item)
      } else {
        guard(driver)
        if (op === 'service' || op === 'end')
          Object.assign(s, fresh(), {
            number: s.number,
            service: op === 'end' ? s.service : !s.service,
          })
        else if (op === 'disable') s.disabled = !s.disabled
        else if (op === 'kick') {
          const who = s.people.find((x) => x.num === b.num)
          guard(who)
          who.blocked = true
          s.queue = s.queue.filter((x) => x.num !== b.num)
          if (s.now?.num === b.num) next()
        } else throw Error('Unknown action')
      }
    }
    if (!row || JSON.stringify(s) !== orig) {
      const q = row
        ? db
            .prepare(
              'UPDATE service SET revision=revision+1,body=? WHERE id=1 AND revision=?',
            )
            .bind(JSON.stringify(s), row.revision)
        : db
            .prepare('INSERT OR IGNORE INTO service VALUES (1,1,?)')
            .bind(JSON.stringify(s))
      if (!(await q.run()).meta.changes) continue
    }
    const joined = !!p && !p.blocked
    return answer({
      service: s.service,
      driver,
      joined,
      num: p?.num,
      songs,
      ...(driver || joined
        ? {
            epoch: s.epoch,
            now: s.now,
            queue: s.queue,
            disabled: s.disabled,
            paused: s.paused,
          }
        : {}),
      ...(driver
        ? { people: s.people.filter((p) => !p.blocked).map((p) => p.num) }
        : {}),
    })
  }
  return answer({ error: 'Try again' }, 409)
}
export default {
  async fetch(req, env) {
    try {
      return await serve(req, env)
    } catch (e) {
      return answer(
        { error: e.message?.startsWith('D1') ? 'Service busy' : e.message },
        400,
      )
    }
  },
}
