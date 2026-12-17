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
let applePushToken
async function pushBearer(env) {
  const now = Math.floor(Date.now() / 1000)
  if (applePushToken && now - applePushToken.time < 2700)
    return applePushToken.jwt
  const encode = (bytes) =>
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  const json = (obj) => encode(new TextEncoder().encode(JSON.stringify(obj)))
  const data =
    json({ alg: 'ES256', kid: '7B8C4SKP98' }) +
    '.' +
    json({ iss: '7GV3WPH5JN', iat: now })
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(env.APNS_SIGNING), (c) => c.charCodeAt(0)),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(data),
  )
  const jwt = data + '.' + encode(new Uint8Array(signature))
  applePushToken = { jwt, time: now }
  return jwt
}
async function driverPush(env, body, short = false) {
  if (!env.APNS_SIGNING) return
  const deliver = async () => {
    const device = await env.DB.prepare(
      'SELECT token FROM driver_push WHERE id=1',
    ).first()
    if (!device) return
    const response = await fetch(
      'https://api.push.apple.com/3/device/' + device.token,
      {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: {
          authorization: 'bearer ' + (await pushBearer(env)),
          'apns-topic': 'com.zypkcr-d.driver',
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': short
            ? '0'
            : String(Math.floor(Date.now() / 1000) + 3600),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          aps: { alert: { title: 'ZYPKC Driver', body }, sound: 'default' },
        }),
      },
    )
    if (response.status === 410)
      await env.DB.prepare('DELETE FROM driver_push WHERE token=?')
        .bind(device.token)
        .run()
    else
      await env.DB.prepare('UPDATE driver_push SET last_result=? WHERE token=?')
        .bind(String(response.status), device.token)
        .run()
  }
  const job = deliver().catch(() => console.warn('Driver push unavailable'))
  if (env.defer) env.defer(job)
  else await job
}
const climateChoices = [
  ['🔥', 'Turn the heat up', 'I’m cold'],
  ['❄️', 'Cool the car down', 'I’m hot'],
  ['🌀', 'Turn the fan up', 'More airflow'],
  ['🍃', 'Turn the fan down', 'Less airflow'],
]
async function saveFeedback(db, b, me, revision) {
  const field = (key, max) => {
    const value = b[key] ?? ''
    guard(typeof value === 'string' && value.length <= max)
    return value.trim()
  }
  const kind = b.kind
  guard(
    ['review', 'suggestion'].includes(kind) &&
      /^[a-f0-9-]{36}$/.test(b.request),
  )
  const name = field('name', 90),
    phone = field('phone', 32),
    email = field('email', 200),
    comments = field('comments', 1500)
  guard(
    !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    'Check the email address.',
  )
  const stars = kind === 'review' ? b.stars : 0
  guard(
    kind === 'review'
      ? Number.isInteger(stars) && stars >= 1 && stars <= 5
      : !!comments,
    'Choose a rating or enter a suggestion.',
  )
  const request = await digest(me + ':' + b.epoch + ':' + b.request)
  const result = await db
    .prepare(
      'INSERT OR IGNORE INTO rider_feedback(request,created,body) SELECT ?,?,? FROM service WHERE id=1 AND revision=?',
    )
    .bind(
      request,
      Date.now(),
      JSON.stringify({ kind, name, phone, email, comments, stars }),
      revision,
    )
    .run()
  return (
    result.meta.changes ||
    (await db
      .prepare('SELECT id FROM rider_feedback WHERE request=?')
      .bind(request)
      .first())
  )
}
const rideTypes = [
  [
    '😶',
    'The Awkward Ride',
    'You ignore this menu completely, then we sit in silence for the remainder of the ride.',
  ],
  [
    '😂',
    'The Funny Ride',
    'I tell you jokes or embarrassing stories from my life.',
  ],
  ['🤫', 'The Silent Ride', ''],
  [
    '👀',
    'The Creepy Ride',
    'I don’t say anything, but I keep staring at you in the rearview mirror.',
  ],
  [
    '🎤',
    'The Karaoke Ride',
    'We rock out to hits from the ’80s, early 2000s, or literally whatever you want.',
  ],
  [
    '🌦️',
    'The Small Talk Ride',
    'We talk about how crazy the weather’s been lately, and I ask if you caught the game last night.',
  ],
  [
    '🛋️',
    'The Therapy Ride',
    'You vent to me about your problems and I listen.',
  ],
  [
    '🤮',
    'The Drunk Ride',
    'You throw up in my car, you pay a $250 cleaning fee.',
  ],
  ['🙄', 'The Cliché Ride', 'You ask me how long I’ve been driving for Lyft.'],
]
async function manageRiders(db, b) {
  if (b.op === 'riderAccounts') {
    const rows = await db
      .prepare(
        "SELECT id,body FROM profiles WHERE length(id)=64 AND id NOT GLOB '*[^0-9a-f]*' AND id>? ORDER BY id LIMIT 100",
      )
      .bind(b.after || '')
      .all()
    return answer({
      accounts: await Promise.all(
        rows.results.map(async (row) => {
          const { name, email, phone } = JSON.parse(row.body)
          return {
            id: row.id,
            name,
            email,
            phone,
            revision: await digest(row.body),
          }
        }),
      ),
    })
  }
  const owner = b.account
  guard(typeof owner === 'string' && /^[a-f0-9]{64}$/.test(owner))
  const row = await db
    .prepare('SELECT body FROM profiles WHERE id=?')
    .bind(owner)
    .first()
  guard(
    row && b.revision === (await digest(row.body)),
    'Account changed. Refresh the list first.',
  )
  // Every mutation is conditional on this exact deletion winning the race.
  const marker = 'removed:' + owner,
    archive = 'archive:' + uid()
  const won = 'EXISTS (SELECT 1 FROM profiles WHERE id=? AND body=?)'
  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO profiles(id,body)
      SELECT ?,? FROM profiles WHERE id=? AND body=?
      AND NOT EXISTS (SELECT 1 FROM trips WHERE owner=? AND (
        (json_extract(body,'$.status') NOT IN ('completed','declined','canceled','expired')
        AND NOT (json_extract(body,'$.status')='setup' AND coalesce(json_extract(body,'$.consent'),0)<?))
        OR json_extract(body,'$.refundRequest') IS NOT NULL
        OR coalesce(json_extract(body,'$.refundStatus'),'')='pending'))
      AND NOT EXISTS (SELECT 1 FROM service, json_each(service.body,'$.people') AS p
        WHERE json_extract(p.value,'$.hash')=? AND coalesce(json_extract(p.value,'$.blocked'),0)=0)`,
      )
      .bind(
        marker,
        archive,
        owner,
        row.body,
        owner,
        Date.now() - 86400000,
        owner,
      ),
    db
      .prepare('UPDATE trips SET owner=? WHERE owner=? AND ' + won)
      .bind(archive, owner, marker, archive),
    db
      .prepare('DELETE FROM profiles WHERE id IN (?,?,?) AND ' + won)
      .bind(owner, 'cards:' + owner, 'billing:' + owner, marker, archive),
  ])
  guard(
    results[0].meta.changes === 1,
    'Check for an active passenger, open booking, checkout or refund. Resolve it first, then refresh.',
  )
  return answer({ ok: true })
}
async function serve(req, env) {
  const url = new URL(req.url),
    path = url.pathname
  if (path === '/stripe/webhook') {
    try {
      return await stripeHook(req, env)
    } catch {
      return new Response(null, { status: 503 })
    }
  }
  if (
    path === '/twilio/inbound' ||
    path === '/twilio/status' ||
    path === '/twilio/voice'
  ) {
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
  if (
    [
      'contactStatus',
      'callRider',
      'enableRideTexts',
      'driverText',
      'emailReceipt',
    ].includes(op)
  ) {
    guard(driver)
    return contactRide(env, b)
  }
  if (op === 'riderAccounts' || op === 'deleteAccount') {
    guard(driver)
    return manageRiders(db, b)
  }
  if (
    !driver &&
    [
      'profile',
      'saveProfile',
      'request',
      'addCard',
      'saveCard',
      'saveMusic',
    ].includes(op)
  ) {
    const removed = await db
      .prepare('SELECT id FROM profiles WHERE id=?')
      .bind('removed:' + me)
      .first()
    if (removed)
      return answer({ removed: true, error: 'This account was deleted.' }, 410)
  }
  if (op === 'registerPush' || op === 'removePush') {
    guard(
      driver &&
        typeof b.token === 'string' &&
        /^[a-f0-9]{32,512}$/.test(b.token),
    )
    if (op === 'registerPush')
      await db
        .prepare(
          'INSERT INTO driver_push(id,token) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET token=excluded.token',
        )
        .bind(b.token)
        .run()
    else
      await db
        .prepare('DELETE FROM driver_push WHERE token=?')
        .bind(b.token)
        .run()
    return answer({ ok: true })
  }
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
  if (
    [
      'driverCards',
      'driverAddCard',
      'driverSaveCard',
      'driverRemoveCard',
    ].includes(op)
  ) {
    guard(driver)
    return driverWallet(env, b)
  }
  if (
    [
      'stripeBrowse',
      'stripeLink',
      'stripeLinked',
      'stripeRefresh',
      'stripeReturn',
    ].includes(op)
  ) {
    guard(driver)
    return outsideStripe(env, b)
  }
  if (op === 'transactions') return transactions(env, me, driver, b)
  if (op === 'deleteContact') {
    guard(driver)
    return removeCustomer(db, b)
  }
  if (op === 'contacts' || op === 'saveContact') {
    guard(driver)
    return contacts(db, b)
  }
  if (op === 'publicConfig')
    return answer({ maps: env.MAPS_WEB, pk: env.STRIPE_PUBLIC })
  if (op === 'paymentHealth') {
    guard(driver)
    const check = await stripe(env, 'balance')
    const account = await stripeAccount(env)
    return answer({
      connected: check.livemode === true,
      account: account.id,
      enabled:
        account.charges_enabled &&
        account.capabilities?.card_payments === 'active',
    })
  }
  if (op === 'trafficRoutes') {
    guard(driver)
    return trafficRoutes(env, b)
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
  if (op === 'saveMusic') {
    guard(!driver)
    const songs = await playlist(b.songs, env)
    const saved = await db
      .prepare(
        "UPDATE profiles SET body=json_set(body,'$.songs',json(?)) WHERE id=? AND coalesce(json_extract(body,'$.blocked'),0)=0",
      )
      .bind(JSON.stringify(songs), me)
      .run()
    guard(saved.meta.changes, 'Sign in to save music.')
    return answer({ songs })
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
      'deleteRide',
      'rideRoute',
      'shareRoute',
      'viewRoute',
      'changeRoute',
      'editPrice',
      'refund',
      'driverCard',
      'rideWallets',
      'chargeSaved',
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
  if (op === 'feedbackInbox' || op === 'deleteFeedback') {
    guard(driver)
    if (op === 'deleteFeedback') {
      guard(
        Array.isArray(b.ids) &&
          b.ids.length &&
          b.ids.every(Number.isSafeInteger),
      )
      await db
        .prepare(
          'DELETE FROM rider_feedback WHERE id IN (SELECT value FROM json_each(?))',
        )
        .bind(JSON.stringify(b.ids))
        .run()
      return answer({ ok: true })
    }
    const rows = await db
      .prepare(
        'SELECT id,created,body FROM rider_feedback WHERE id<? ORDER BY id DESC LIMIT 100',
      )
      .bind(b.before ?? Number.MAX_SAFE_INTEGER)
      .all()
    return answer({
      items: rows.results.map(({ id, created, body }) => ({
        id,
        created,
        ...JSON.parse(body),
      })),
    })
  }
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
    if (op === 'feedback' || op === 'climate') {
      guard(
        !driver &&
          s.service &&
          s.epoch === b.epoch &&
          p?.menuDone &&
          !p.blocked,
        'This ride has ended.',
      )
      if (op === 'feedback') {
        if (await saveFeedback(db, b, me, row.revision))
          return answer({ ok: true })
        continue
      }
      guard(Number.isInteger(b.level) && climateChoices[b.level])
      guard(!p.climate, 'Brent already has a climate request from you.')
      p.climate = { level: b.level, id: uid() }
    } else if (op === 'join' || op === 'scan') {
      guard(s.service, 'Brent has not started music service yet.')
      guard(
        !driver &&
          b.intent === (op === 'scan' ? 'savedMusic' : 'joinMusic') &&
          b.epoch === s.epoch,
        'Scan the headrest code again and tap Play Music.',
      )
      guard(!p?.blocked, 'Disconnected for this ride.')
      const saved =
        op === 'scan'
          ? JSON.parse(
              (
                await db
                  .prepare('SELECT body FROM profiles WHERE id=?')
                  .bind(me)
                  .first()
              )?.body || 'null',
            )
          : null
      guard(!saved?.blocked, 'Account unavailable')
      if (!p && (op === 'join' || saved)) {
        if (!s.people.some((person) => !person.blocked)) s.disabled = false
        parkDriverMusic(s)
        p = { hash: me, num: ++s.number }
        s.people.push(p)
        if (saved && !s.disabled) {
          s.queue.push(
            ...allowedSongs(s, saved.songs || []).map((t) => ({
              ...t,
              num: p.num,
              qid: uid(),
              playlist: true,
            })),
          )
          if (!s.now) next()
        }
      }
      if (op === 'join' && b.choice != null && !p.menuDone) {
        guard(Number.isInteger(b.choice) && rideTypes[b.choice])
        p.choice = b.choice
      }
      if (op === 'join') p.menuDone = true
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
        if (op === 'acceptRideType') {
          const who = s.people.find((x) => x.num === b.num && !x.blocked)
          guard(who && !who.blocked)
          if (who.choice != null) {
            guard(!b.climateID)
            delete who.choice
          } else {
            guard(
              who.climate && (!b.climateID || b.climateID === who.climate.id),
            )
            delete who.climate
          }
        } else if (op === 'service' || op === 'end') {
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
      if (op === 'climate') {
        await driverPush(
          env,
          'Rider #' + p.num + ' · ' + climateChoices[b.level][1],
          true,
        )
        return answer({ ok: true })
      }
      if (op === 'join' && b.choice != null && p?.choice === b.choice)
        await driverPush(
          env,
          'Rider #' + p.num + ' chose ' + rideTypes[p.choice][1] + '.',
          true,
        )
    }
    const joined = !!p && !p.blocked && s.people.includes(p)
    return answer({
      service: s.service,
      joinEpoch: !driver && s.service && !p?.blocked ? s.epoch : undefined,
      driver,
      joined,
      num: p?.num,
      menuDone: p?.menuDone,
      climatePending: !!p?.climate,
      rideTypes: !driver && b.menu && !p?.menuDone ? rideTypes : undefined,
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
            rideRequests: s.people
              .filter((x) => !x.blocked && x.choice != null)
              .map((x) => {
                const [emoji, title, detail] = rideTypes[x.choice]
                return { num: x.num, emoji, title, detail }
              })
              .concat(
                s.people
                  .filter((x) => !x.blocked && x.climate)
                  .map((x) => {
                    const [emoji, title, detail] =
                      climateChoices[x.climate.level]
                    return {
                      num: x.num,
                      emoji,
                      title,
                      detail,
                      climateID: x.climate.id,
                    }
                  }),
              ),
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
