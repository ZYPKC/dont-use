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
  trip: null,
  blockedSongs: [],
  personal: null,
})
function allowedSongs(s, tracks) {
  const blocked = new Set(s.blockedSongs || [])
  return tracks.filter((t) => !blocked.has(String(t.id)))
}
function parkDriverMusic(s) {
  if (s.personal) return
  s.personal = {
    now: s.now?.num === 0 ? s.now : null,
    paused: s.paused && s.now?.num === 0,
    queue: s.queue.filter((t) => t.num === 0),
  }
  s.queue = s.queue.filter((t) => t.num !== 0)
  if (s.now?.num === 0) {
    s.now = s.queue.shift() || null
    s.paused = false
  }
}
async function musicData(env, path) {
  const r = await fetch('https://api.music.apple.com/v1/catalog/us/' + path, {
    headers: { Authorization: 'Bearer ' + env.APPLE_AUTH },
    redirect: 'manual',
  })
  guard(r.ok, 'Music search unavailable. Try again.')
  return r.json()
}
function cover(a) {
  const u = a?.artwork?.url
  return /^https:\/\/[a-zA-Z0-9.-]+\.mzstatic\.com\//.test(u || '')
    ? u.replace('{w}', '320').replace('{h}', '320')
    : undefined
}
function songList(items = []) {
  return items
    .filter((t) => t.type === 'songs' && t.attributes?.name)
    .map((t) => ({
      id: t.id,
      title: t.attributes.name,
      artwork: cover(t.attributes),
      durationMs: t.attributes.durationInMillis,
      artist: t.attributes.artistName || 'Apple Music',
    }))
}
async function apple(env, path) {
  return songList((await musicData(env, path)).data)
}
async function catalog(env, term, kind) {
  const q = clean(term, 90)
  guard(q.length >= 2, 'Type at least two characters.')
  const data = await musicData(
    env,
    'search?types=' +
      ({ Song: 'songs', Artist: 'artists', Playlist: 'playlists' }[kind] ||
        'songs,playlists') +
      '&limit=16&term=' +
      encodeURIComponent(q),
  )
  return {
    songs: songList(data.results?.songs?.data),
    artists: (data.results?.artists?.data || []).map((t) => ({
      id: t.id,
      title: t.attributes.name,
      artist: (t.attributes.genreNames || [])[0] || 'Artist',
      artwork: cover(t.attributes),
    })),
    playlists: (data.results?.playlists?.data || [])
      .filter((p) => p.attributes?.name)
      .map((p) => ({
        id: p.id,
        title: p.attributes.name,
        artwork: cover(p.attributes),
        artist: p.attributes.curatorName || 'Apple Music',
      })),
  }
}
async function playlistTracks(env, id) {
  guard(/^pl\.[a-zA-Z0-9_-]{1,100}$/.test(id), 'Check the playlist.')
  const tracks = []
  let path = 'playlists/' + id + '/tracks?limit=100'
  for (let page = 0; path && page < 20; page++) {
    const data = await musicData(env, path)
    tracks.push(...songList(data.data))
    path = ''
    if (data.next) {
      const next = new URL(data.next, 'https://api.music.apple.com')
      guard(
        next.pathname === '/v1/catalog/us/playlists/' + id + '/tracks',
        'Unexpected playlist page',
      )
      path = 'playlists/' + id + '/tracks' + next.search
    }
  }
  guard(!path, 'This playlist is too large to load at once.')
  guard(tracks.length, 'No playable songs found.')
  return tracks
}
async function serve(req, env) {
  const url = new URL(req.url),
    path = url.pathname
  if (path === '/twilio/inbound' || path === '/twilio/status') {
    try {
      return await twilioHook(req, env, path.slice(8))
    } catch {
      return new Response('Temporarily unavailable', { status: 503 })
    }
  }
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
        path === '/pay' ||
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
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://js.stripe.com https://cdn.apple-mapkit.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.mzstatic.com https://*.apple.com https://*.apple-mapkit.com https://*.stripe.com; worker-src 'self' blob:; connect-src 'self' https://*.stripe.com https://*.stripe.network https://*.apple.com https://*.apple-mapkit.com blob:; frame-src https://*.stripe.com https://*.stripe.network https://hooks.stripe.com; font-src 'self' data: https://*.apple.com https://*.apple-mapkit.com; frame-ancestors 'none'; base-uri 'none'",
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
  if (op === 'messagingHealth') {
    guard(driver)
    const storage = await db
      .prepare('SELECT count(*) AS total FROM sms_events')
      .first()
    return answer({
      storage: !!storage,
      sms: await smsStatus(env),
      mail: !!(env.RESEND_API_KEY && env.RESEND_FROM),
    })
  }
  if (op === 'transactions') return transactions(env, me, driver, b)
  if (op === 'contacts' || op === 'saveContact') {
    guard(driver)
    return contacts(db, b)
  }
  if (op === 'publicConfig')
    return answer({ maps: env.MAPS_WEB, pk: env.STRIPE_PUBLIC })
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
  if (
    ['cards', 'addCard', 'saveCard', 'defaultCard', 'removeCard'].includes(op)
  ) {
    guard(!driver)
    return cardAccount(env, me, b)
  }
  if (op === 'profile' || op === 'saveProfile') {
    guard(!driver)
    return profile(db, me, { ...b, env })
  }
  if (op === 'catalog') return answer(await catalog(env, b.term, b.kind))
  if (op === 'artistSongs') {
    guard(/^\d{1,20}$/.test(b.id))
    return answer({
      songs: await apple(env, 'artists/' + b.id + '/view/top-songs?limit=25'),
    })
  }
  if (op === 'playlistTracks')
    return answer({ songs: await playlistTracks(env, b.id) })
  if (
    [
      'rate',
      'move',
      'cash',
      'trips',
      'request',
      'estimate',
      'scheduleRide',
      'rideRoute',
      'editPrice',
      'refund',
      'pickupCheckout',
      'closePayment',
      'markPaid',
      'checkPayment',
      'message',
      'cancel',
      'status',
      'confirm',
      'abandon',
    ].includes(op)
  )
    return bookings(env, me, driver, b)
  let songs, playlists, selected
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
      guard(
        !driver && b.intent === 'joinMusic' && b.epoch === s.epoch,
        'Scan the headrest code again and tap Join music.',
      )
      guard(!p?.blocked, 'Disconnected for this ride.')
      if (!p) {
        if (!s.people.some((person) => !person.blocked)) s.disabled = false
        parkDriverMusic(s)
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
        ;({ songs, playlists } = await catalog(env, b.term))
      } else if (op === 'add' || op === 'addPlaylist') {
        if (!selected) {
          if (op === 'addPlaylist') selected = await playlistTracks(env, b.id)
          else {
            guard(/^\d+$/.test(b.id))
            selected = await apple(env, 'songs/' + b.id)
            guard(selected.length, 'Track unavailable')
          }
        }
        const playable = allowedSongs(s, selected)
        guard(playable.length, 'Blocked by the driver.')
        const target = driver && s.personal ? s.personal : s
        const i = target.queue.findIndex((x) => x.playlist)
        target.queue.splice(
          i < 0 ? target.queue.length : i,
          0,
          ...playable.map((t) => ({
            ...t,
            qid: uid(),
            num: driver ? 0 : p.num,
            playlist: op === 'addPlaylist',
          })),
        )
        if (target === s && !s.now) next()
      } else if (op === 'clearQueue') {
        guard(driver)
        guard(
          (s.now?.qid || '') === b.qid &&
            (s.queue.at(-1)?.qid || '') === b.tail &&
            b.count === s.queue.length,
          'Queue changed. Check it and try again.',
        )
        s.queue = []
        if (b.stop === true) {
          s.now = null
          s.paused = false
        }
      } else if (op === 'blockSong') {
        guard(driver && s.now && s.now.qid === b.qid)
        s.blockedSongs = [
          ...new Set([...(s.blockedSongs || []), String(s.now.id)]),
        ]
        s.queue = allowedSongs(s, s.queue)
        if (s.personal) {
          s.personal.queue = allowedSongs(s, s.personal.queue)
          if (s.personal.now?.id === s.now.id) {
            s.personal.now = null
            s.personal.paused = false
          }
        }
        next()
      } else if (['pause', 'skip', 'finished'].includes(op)) {
        if (op === 'finished') guard(driver)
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
        if (op === 'service' || op === 'end') {
          const restore = op === 'end' && s.service ? s.personal : null
          Object.assign(s, fresh(), {
            number: s.number,
            blockedSongs: s.blockedSongs || [],
            service: op === 'end' ? s.service : !s.service,
          })
          if (restore) {
            s.queue = allowedSongs(s, restore.queue)
            s.now = restore.now || s.queue.shift() || null
            s.paused = !!restore.paused
          }
        } else if (op === 'disable') {
          guard(
            s.people.some((person) => !person.blocked),
            'No connected passengers.',
          )
          s.disabled = !s.disabled
        } else if (op === 'kick') {
          const who = s.people.find((x) => x.num === b.num)
          guard(who)
          who.blocked = true
          if (!s.people.some((person) => !person.blocked)) s.disabled = false
          s.queue = s.queue.filter((x) => x.num !== b.num)
          if (s.now?.num === b.num) next()
          if (!s.trip && !s.people.some((x) => !x.blocked) && s.personal) {
            Object.assign(s, s.personal)
            s.personal = null
            if (!s.now) next()
          }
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
    const joined = !!p && !p.blocked && s.people.includes(p)
    return answer({
      service: s.service,
      joinEpoch: !driver && s.service && !p?.blocked ? s.epoch : undefined,
      driver,
      joined,
      num: p?.num,
      songs,
      playlists,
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
        ? {
            parkedQid: s.personal?.now?.qid,
            people: s.people.filter((p) => !p.blocked).map((p) => p.num),
          }
        : {}),
    })
  }
  return answer({ error: 'Try again' }, 409)
}
export default {
  async fetch(req, env, ctx) {
    try {
      return await serve(
        req,
        ctx?.waitUntil ? { ...env, defer: (job) => ctx.waitUntil(job) } : env,
      )
    } catch (e) {
      return answer(
        { error: e.message?.startsWith('D1') ? 'Service busy' : e.message },
        400,
      )
    }
  },
}
