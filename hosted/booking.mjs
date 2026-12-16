let mapKey,
  validUntil = 0
async function drive(env, origin, destination) {
  if (!mapKey || validUntil < Date.now()) {
    const auth = await fetch('https://maps-api.apple.com/v1/token', {
      headers: { Authorization: 'Bearer ' + env.APPLE_AUTH },
      redirect: 'manual',
    })
    if (!auth.ok) throw Error('Apple Maps is temporarily unavailable')
    const data = await auth.json()
    mapKey = data.accessToken
    validUntil = Date.now() + (data.expiresInSeconds - 60) * 1000
  }
  const r = await fetch(
    'https://maps-api.apple.com/v1/directions?' +
      new URLSearchParams({ origin, destination }),
    { headers: { Authorization: 'Bearer ' + mapKey }, redirect: 'manual' },
  )
  const trip = r.ok && (await r.json()).routes?.[0]
  guard(
    trip && trip.distanceMeters > 0,
    'Check the complete addresses including city and state.',
  )
  return {
    meters: trip.distanceMeters,
    minutes: Math.ceil(trip.durationSeconds / 60),
  }
}
const clean = (s, n = 160) => {
  guard(
    typeof s === 'string' && s.trim().length && s.length <= n,
    'Check all fields',
  )
  return s.trim()
}
const price = (meters) => {
  const m = Math.ceil(meters / 1609.344)
  return (
    m *
    [175, 163, 148, 140, 135, 120, 105][
      [10, 15, 20, 30, 40, 50, Infinity].findIndex((x) => m <= x)
    ]
  )
}
const jsonReply = (data) =>
  answer({
    trips: data
      .filter((t) => t.status !== 'setup')
      .map(({ billing, consent, ...trip }) => trip),
  })
async function bookings(env, me, driver, b) {
  const db = env.DB
  const list = async () => {
    const query = driver
      ? db.prepare('SELECT body FROM trips ORDER BY pickup DESC LIMIT 500')
      : db
          .prepare(
            'SELECT body FROM trips WHERE owner=? ORDER BY pickup DESC LIMIT 500',
          )
          .bind(me)
    return (await query.all()).results.map((x) => JSON.parse(x.body))
  }
  if (b.op === 'trips') {
    const rides = await list()
    // Recover completed checkouts if the browser closed before Stripe redirected.
    if (!driver) {
      for (const ride of rides.filter(r => r.status === 'setup' && r.time > Date.now() && r.consent > Date.now() - 86400000).slice(0, 12)) {
        const original = JSON.stringify(ride)
        try {
          await confirmSetup(env, ride)
        } catch { continue }
        await db.prepare('UPDATE trips SET body=? WHERE id=? AND body=?')
          .bind(JSON.stringify(ride), ride.id, original).run()
      }
      return jsonReply(await list())
    }
    return jsonReply(rides)
  }
  if (b.op === 'estimate' || b.op === 'request') {
    const from = clean(b.from),
      to = clean(b.to),
      time = Number(b.time),
      count = Number(b.count)
    guard(
      time >= Date.now() + 1200000 && time <= Date.now() + 600 * 86400000,
      'Book between 20 minutes and 600 days ahead.',
    )
    guard(
      Number.isInteger(count) && count >= 1 && count <= 4,
      'Choose 1–4 riders',
    )
    const stops = (b.stops || []).map((x) => clean(x))
    guard(stops.length <= 8, 'Up to eight stops per request')
    const pts = [from, ...stops, to]
    let meters = 0,
      minutes = stops.length * 5
    for (let i = 1; i < pts.length; i++) {
      const d = await drive(env, pts[i - 1], pts[i])
      meters += d.meters
      minutes += d.minutes
    }
    const fare = price(meters) + Math.max(0, stops.length - 1) * 500
    const tip =
      b.tip === 'custom'
        ? Math.round(Number(b.custom) * 100)
        : Math.round((fare * Number(b.tip || 0)) / 100)
    guard(
      Number.isSafeInteger(tip) && tip >= 0 && tip < 1000000,
      'Check tip amount',
    )
    const confirmed = (
      await db
        .prepare(
          "SELECT body FROM trips WHERE pickup BETWEEN ? AND ? AND json_extract(body,'$.status') IN ('approved','on the way','arrived','riding')",
        )
        .bind(time - 86400000, time + 86400000)
        .all()
    ).results
    for (const item of confirmed) {
      const z = JSON.parse(item.body),
        first = z.time < time
      const gap =
        Math.abs(z.time - time) / 60000 - (first ? z.minutes : minutes) - 10
      guard(gap >= 0, 'Time unavailable. Choose another pickup.')
      if (gap < 360) {
        const a = first ? z.to : to,
          c = first ? from : z.from
        if (a !== c)
          guard(
            gap >= (await drive(env, a, c)).minutes,
            'Time unavailable. Choose another pickup.',
          )
      }
    }
    if (b.op === 'estimate') return answer({ fare, tip, minutes })
    guard(
      !driver && b.authorize === true,
      'Please authorize the quoted fare before continuing.',
    )
    guard(b.total === fare + tip, 'Fare changed. Review your estimate again.')
    const phone = clean(b.phone, 24).replace(/\D/g, '')
    guard(/^1?\d{10}$/.test(phone), 'Enter a US phone number.')
    const name = clean(b.name, 90),
      email = clean(b.email, 160)
    guard(
      /\S+@\S+\.\S+/.test(email) && name.includes(' '),
      'Enter first and last name and email.',
    )
    guard(
      (await list()).filter(
        (t) =>
          t.status === 'pending' ||
          (t.status === 'setup' && t.consent > Date.now() - 3600000),
      ).length < 12,
      'Please wait for your existing requests to be reviewed.',
    )
    const trip = {
      id: uid(),
      from,
      to,
      time,
      count,
      name,
      email,
      phone,
      stops,
      minutes,
      fare,
      tip,
      status: 'setup',
      consent: Date.now(),
      paid: false,
      messages: [],
    }
    const url = await checkout(env, trip)
    await db
      .prepare('INSERT INTO trips VALUES (?,?,?,?)')
      .bind(trip.id, me, time, JSON.stringify(trip))
      .run()
    return answer({ url })
  }
  const row = await db
    .prepare('SELECT owner,body FROM trips WHERE id=?')
    .bind(clean(b.trip))
    .first()
  guard(row && (driver || me === row.owner))
  const t = JSON.parse(row.body)
  let original = row.body
  async function write() {
    const body = JSON.stringify(t)
    const saved = await db
      .prepare('UPDATE trips SET body=? WHERE id=? AND body=?')
      .bind(body, t.id, original)
      .run()
    guard(saved.meta.changes, 'Ride changed. Refresh and try again.')
    original = body
  }
  if (b.op === 'confirm') {
    guard(!driver)
    if (t.status === 'setup') {
      guard(t.time > Date.now(), 'Pickup time has passed.')
      await confirmSetup(env, t)
      await write()
    }
    return jsonReply(await list())
  }
  if (b.op === 'message') {
    guard(!['setup', 'charging', 'refunding'].includes(t.status))
    t.messages.push({ driver, text: clean(b.text, 600), time: Date.now() })
  } else if (b.op === 'cancel') {
    guard(['pending', 'approved', 'refunding'].includes(t.status))
    if (t.paid) {
      if (t.status !== 'refunding') {
        t.status = 'refunding'
        t.cancelFree = driver || t.time - Date.now() >= 86400000
        await write()
      }
      await refundRide(env, t, t.cancelFree)
    }
    t.status = 'canceled'
    t.tip = 0
  } else {
    guard(driver)
    const targets = {
      pending: ['approved', 'declined'],
      charging: ['approved'],
      approved: ['on the way'],
      'on the way': ['arrived'],
      arrived: ['riding'],
      riding: ['completed'],
    }
    guard(targets[t.status]?.includes(b.status), 'Refresh this ride')
    if (b.status === 'approved') {
      guard(t.billing?.method && t.consent, 'Card setup required')
      guard(t.time > Date.now(), 'Pickup has passed')
      const others = (await list()).filter(
        (o) =>
          o.id !== t.id &&
          ['approved', 'charging', 'on the way', 'arrived', 'riding'].includes(
            o.status,
          ),
      )
      guard(
        !others.some(
          (o) =>
            o.time < t.time + (t.minutes + 10) * 60000 &&
            t.time < o.time + (o.minutes + 10) * 60000,
        ),
        'Schedule conflict',
      )
      if (t.status !== 'charging') {
        t.status = 'charging'
        await write()
      }
      try {
        await collect(env, t, write)
      } catch (e) {
        if (
          e.message.startsWith('Payment failed') ||
          e.message.startsWith('Card authorization')
        ) {
          t.status = 'payment required'
          await write()
        }
        throw e
      }
    }
    if (b.status === 'riding') {
      guard(t.paid === true, 'Payment required before departure')
    }
    t.status = b.status
  }
  await write()
  return jsonReply(await list())
}
