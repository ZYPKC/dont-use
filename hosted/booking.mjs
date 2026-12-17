let mapKey,
  validUntil = 0
async function mapsKey(env) {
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
  return mapKey
}
async function suggest(env, b) {
  const q = clean(b.term, 160)
  guard(q.length >= 2)
  const token = await mapsKey(env)
  const r = await fetch(
    'https://maps-api.apple.com/v1/searchAutocomplete?' +
      new URLSearchParams({
        q,
        searchLocation: '39.0997,-94.5786',
        lang: 'en-US',
      }),
    { headers: { Authorization: 'Bearer ' + token }, redirect: 'manual' },
  )
  guard(r.ok, 'Address suggestions unavailable')
  const data = await r.json()
  return answer({
    choices: (data.results || [])
      .slice(0, 6)
      .map((x) => x.displayLines.join(', ')),
  })
}
// Navigation uses current traffic. Keep quote and mileage pricing independent.
async function trafficRoutes(env, b) {
  function point(pair) {
    guard(
      Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every(Number.isFinite) &&
        Math.abs(pair[0]) <= 90 &&
        Math.abs(pair[1]) <= 180,
      'Invalid location',
    )
    return pair.join(',')
  }
  const query = new URLSearchParams({
    origin: point(b.origin),
    destination: point(b.destination),
    transportType: 'Automobile',
    requestsAlternateRoutes: 'true',
    lang: 'en-US',
  })
  const token = await mapsKey(env)
  const r = await fetch('https://maps-api.apple.com/v1/directions?' + query, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'manual',
    signal: AbortSignal.timeout(9000),
    cache: 'no-store',
  })
  guard(r.ok, 'Traffic routes unavailable')
  const data = await r.json()
  const routes = (data.routes || [])
    .map((route) => {
      const steps = route.stepIndexes
        .map((i) => {
          const step = data.steps[i]
          return {
            instruction: step.instructions || '',
            seconds: step.durationSeconds || 0,
            points: (data.stepPaths[step.stepPathIndex] || []).map((p) => [
              p.latitude,
              p.longitude,
            ]),
          }
        })
        .filter((step) => step.points.length > 1)
      return { name: route.name || '', seconds: route.durationSeconds, steps }
    })
    .filter((route) => route.steps.length && route.seconds > 0)
    .sort((a, b) => a.seconds - b.seconds)
  guard(routes.length, 'No driving route available')
  return answer({ routes })
}
async function drive(env, origin, destination) {
  await mapsKey(env)
  const r = await fetch(
    'https://maps-api.apple.com/v1/directions?' +
      new URLSearchParams({ origin, destination }),
    { headers: { Authorization: 'Bearer ' + mapKey }, redirect: 'manual' },
  )
  const data = r.ok && (await r.json())
  const trip = data?.routes?.[0]
  guard(
    trip && trip.distanceMeters > 0,
    'Check the complete addresses including city and state.',
  )
  return {
    geometry: (trip.stepIndexes || [])
      .flatMap((i) => data.stepPaths?.[data.steps[i].stepPathIndex] || [])
      .map((p) => [p.latitude, p.longitude]),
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
// Only committed payments, cancellations and refunds trigger mail. Keep failed attempts
// with the ride and reuse the same Resend key during its deduplication window.
function queueNotice(env, before, trip) {
  if (
    !env.RESEND_API_KEY ||
    !env.RESEND_FROM ||
    !/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(trip.email || '')
  )
    return
  const canceled = trip.status === 'canceled' && before.status !== 'canceled'
  const amount = (trip.refunded || 0) - (before.refunded || 0)
  const receipt = trip.paid && !before.paid
  if (!receipt && !canceled && amount <= 0) return
  trip.pendingMail = (trip.pendingMail || []).filter(
    (event) =>
      event.attempts < 10 && event.created >= Date.now() - 23 * 3600000,
  )
  trip.pendingMail.push({
    key:
      'ride-' +
      trip.id +
      '-' +
      (canceled ? 'cancel' : receipt ? 'payment' : 'refund') +
      '-' +
      (trip.refunded || 0),
    created: Date.now(),
    pickup: trip.time,
    canceled,
    receipt: receipt
      ? {
          reference: trip.id.slice(0, 8).toUpperCase(),
          time: trip.capturedAt || trip.cashReceived || Date.now(),
          paid: trip.captured ?? trip.fare + trip.tip,
          fare: trip.receiptFare ?? trip.fare,
          tip: trip.tip,
          method: trip.cashReceived ? 'Cash' : trip.paymentLabel || 'Card',
        }
      : null,
    amount,
    status: trip.refundStatus,
    attempts: 0,
  })
}
async function deliverNotice(env, original) {
  const trip = JSON.parse(original)
  const event = trip.pendingMail?.[0]
  if (
    !event ||
    !env.RESEND_API_KEY ||
    !env.RESEND_FROM ||
    event.retryAt > Date.now()
  )
    return original
  if (event.created < Date.now() - 23 * 3600000 || event.attempts >= 10)
    return original
  const when = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'America/Chicago',
  }).format(new Date(event.pickup))
  const subject = event.canceled
    ? 'Your ZYPKC ride was canceled'
    : event.receipt
      ? 'Your ZYPKC payment receipt'
      : 'ZYPKC ride refund'
  const lines = [
    'ZYPKC · Driver Brent',
    '',
    event.canceled
      ? 'Your ride scheduled for ' + when + ' Central was canceled.'
      : 'Ride scheduled for ' + when + ' Central.',
  ]
  if (event.receipt) {
    const r = event.receipt,
      price = (c) => '$' + (c / 100).toFixed(2)
    const date = new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'America/Chicago',
    }).format(new Date(r.time))
    lines.push(
      '',
      'Payment receipt #' + r.reference,
      'Received ' + date + ' Central',
      'Ride: ' + price(r.fare),
      'Tip: ' + price(r.tip),
      'Total paid: ' + price(r.paid),
      'Payment method: ' + r.method,
    )
  }
  if (event.amount > 0) {
    const value = '$' + (event.amount / 100).toFixed(2)
    lines.push(
      event.status === 'pending'
        ? 'Your ' + value + ' refund is pending.'
        : event.status === 'succeeded'
          ? 'A ' + value + ' refund was issued to your original payment method.'
          : 'Refund recorded: ' + value + '.',
    )
  }
  lines.push(
    '',
    'Questions? Call Brent at 816-490-5539.',
    'View your rides at https://zypkc.com/',
  )
  const escapeHtml = (s) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const html =
    '<div style="max-width:520px;margin:auto;font:16px/1.55 Arial,sans-serif;color:#21182c"><div style="padding:20px;background:#1b1523;color:#fff;font-weight:bold;font-size:24px">ZYP<span style="color:#f7d372">KC</span></div><div style="padding:20px;background:#f9f6ee"><h2>' +
    escapeHtml(subject) +
    '</h2>' +
    lines
      .slice(2)
      .map(
        (l) =>
          '<div style="padding:4px 0;' +
          (l.startsWith('Total paid')
            ? 'font-size:22px;font-weight:bold;'
            : '') +
          '">' +
          escapeHtml(l) +
          '</div>',
      )
      .join('') +
    '</div></div>'
  try {
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': event.key,
      },
      body: JSON.stringify({
        from: 'ZYPKC <' + env.RESEND_FROM + '>',
        to: [trip.email],
        subject,
        text: lines.join('\n'),
        html,
      }),
    })
    if (!result.ok || !(await result.json()).id) throw Error('Not accepted')
    trip.pendingMail.shift()
    if (!trip.pendingMail.length) delete trip.pendingMail
  } catch {
    event.attempts++
    event.retryAt =
      Date.now() + Math.min(3600000, 60000 * 2 ** (event.attempts - 1))
  }
  const body = JSON.stringify(trip)
  const saved = await env.DB.prepare(
    'UPDATE trips SET body=? WHERE id=? AND body=?',
  )
    .bind(body, trip.id, original)
    .run()
  return saved.meta.changes ? body : original
}
async function retryNotices(env) {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM) return
  const rows = await env.DB.prepare(
    "SELECT body FROM trips WHERE json_extract(body,'$.pendingMail[0].created')>=? AND coalesce(json_extract(body,'$.pendingMail[0].retryAt'),0)<=? AND json_extract(body,'$.pendingMail[0].attempts')<10 LIMIT 2",
  )
    .bind(Date.now() - 23 * 3600000, Date.now())
    .all()
  for (const row of rows.results) await deliverNotice(env, row.body)
}
const bookingReply = (data, driver) =>
  answer({
    trips: data
      .filter((t) => t.status !== 'setup')
      .map(
        ({
          billing,
          driverDeletedAt,
          edits,
          receiptFare,
          lastReceiptRequest,
          pickupBackup,
          paymentURL,
          consent,
          smsConsent,
          contactId,
          refunds,
          pendingMail,
          paymentFailures,
          ...trip
        }) => ({
          ...trip,
          ...(driver
            ? { history: rideHistory({ ...trip, consent, edits }) }
            : {}),
          ...(driver && paymentFailures ? { paymentFailures } : {}),
          ...(driver && paymentURL ? { paymentURL: 'open' } : {}),
          messages: trip.messages
            .filter((m) => driver || !m.smsId)
            .map(({ smsId, ...m }) => m),
        }),
      ),
  })
async function bookings(env, me, driver, b) {
  const jsonReply = (data) => bookingReply(data, driver)
  const db = env.DB
  const list = async () => {
    const query = driver
      ? db.prepare(
          "SELECT body FROM trips WHERE json_extract(body,'$.driverDeletedAt') IS NULL AND json_extract(body,'$.status')<>'setup' ORDER BY pickup DESC LIMIT 500",
        )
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
      for (const ride of rides
        .filter(
          (r) =>
            r.status === 'setup' &&
            r.time > Date.now() &&
            r.consent > Date.now() - 86400000,
        )
        .slice(0, 12)) {
        const original = JSON.stringify(ride)
        try {
          await finalizeSetup(env, ride, me, original)
        } catch {
          continue
        }
      }
      return jsonReply(await list())
    }
    return jsonReply(rides)
  }
  if (b.op === 'scheduleRide' || b.op === 'estimate' || b.op === 'request') {
    const direct = b.op === 'scheduleRide'
    guard(
      b.ridePrice === undefined ||
        (driver &&
          direct &&
          Number.isSafeInteger(b.ridePrice) &&
          b.ridePrice > 0 &&
          b.ridePrice <= 1000000),
      'Invalid ride price.',
    )
    const walkUp = b.walkUp === true
    if (direct || walkUp) guard(driver && (direct || b.op === 'estimate'))
    if (walkUp)
      guard(/^[a-f0-9-]{36}$/i.test(b.requestId), 'Missing walk-up reference')
    const phoneKey = String(b.phone || '')
      .replace(/\D/g, '')
      .slice(-10)
    const customerKey = driver
      ? await digest(
          phoneKey ? 'dispatch:' + phoneKey : 'walkup:' + b.requestId,
        )
      : me
    if (direct) {
      guard(/^[a-f0-9-]{36}$/i.test(b.requestId), 'Missing booking reference')
      const prior = await db
        .prepare('SELECT owner FROM trips WHERE id=?')
        .bind(b.requestId)
        .first()
      if (prior) {
        guard(prior.owner === customerKey)
        return jsonReply(await list())
      }
    }
    const from = clean(b.from),
      to = clean(b.to),
      time = walkUp ? Date.now() : Number(b.time),
      count = Number(b.count)
    const early = !driver && time < Date.now() + 1200000
    guard(
      Number.isSafeInteger(time) && time <= Date.now() + 600 * 86400000,
      'Choose a pickup within 600 days.',
    )
    guard(
      !driver || time >= Date.now() - 60000,
      'Choose a current or future pickup.',
    )
    guard(
      !early || b.op === 'estimate',
      'Pickup must be at least 20 minutes away. Tap Get fare for an updated time.',
    )
    guard(
      Number.isInteger(count) && count >= 1 && count <= 4,
      'Choose 1–4 riders',
    )
    const stops = (b.stops || []).map((x) => clean(x))
    guard(stops.length <= 8, 'Up to eight stops per request')
    const pts = [from, ...stops, to]
    const geometry = []
    let meters = 0,
      minutes = stops.length * 5
    for (let i = 1; i < pts.length; i++) {
      const d = await drive(env, pts[i - 1], pts[i])
      geometry.push(d.geometry)
      meters += d.meters
      minutes += d.minutes
    }
    const rate = await db
      .prepare('SELECT cents FROM rates WHERE id=?')
      .bind(await rateKey(customerKey, from, to))
      .first()
    const fare =
      (rate?.cents || price(meters)) + Math.max(0, stops.length - 1) * 500
    const tip =
      b.tip === 'custom'
        ? Math.round(Number(b.custom) * 100)
        : Math.round((fare * Number(b.tip || 0)) / 100)
    guard(
      ['0', '15', '20', '25', 'custom'].includes(String(b.tip || 0)),
      'Check your tip selection.',
    )
    guard(
      Number.isSafeInteger(tip) && tip >= 0 && tip < 1000000,
      'Check tip amount',
    )
    const cash = b.payment === 'cash'
    const extra = b.extra || []
    guard(
      Array.isArray(extra) && extra.length <= 40,
      'Choose up to 40 additional pickups.',
    )
    guard(
      !cash || (!extra.length && !stops.length),
      'Cash requires a single ride without stops.',
    )
    const legs = [
      { time, from, to, stops, minutes, fare, tip, miles: meters / 1609.344 },
    ]
    let back
    for (const x of extra) {
      guard(
        Number.isSafeInteger(x.time) &&
          x.time > time &&
          x.time <= Date.now() + 600 * 86400000,
        'Choose additional dates after the first pickup and within 600 days.',
      )
      if (x.reverse && !back) {
        let distance = 0,
          duration = stops.length * 5
        for (let i = pts.length - 1; i > 0; i--) {
          const d = await drive(env, pts[i], pts[i - 1])
          distance += d.meters
          duration += d.minutes
        }
        const f =
          (rate?.cents || price(distance)) + Math.max(0, stops.length - 1) * 500
        back = {
          from: to,
          to: from,
          stops: [...stops].reverse(),
          minutes: duration,
          miles: distance / 1609.344,
          fare: f,
          tip:
            b.tip === 'custom'
              ? tip
              : Math.round((f * Number(b.tip || 0)) / 100),
        }
      }
      legs.push({ ...(x.reverse ? back : legs[0]), id: uid(), time: x.time })
    }
    legs.sort((a, b) => a.time - b.time)
    for (let i = 1; i < legs.length; i++) {
      const prev = legs[i - 1]
      guard(
        legs[i].time >= prev.time + (prev.minutes + 10) * 60000,
        'Your pickup times overlap.',
      )
    }
    const total = legs.reduce((v, l) => v + l.fare + l.tip, 0)
    if (early)
      return answer({
        fare,
        tip,
        minutes,
        legs,
        geometry,
        total,
        miles: meters / 1609.344,
        tooSoon: true,
        earliest: Math.ceil((Date.now() + 1200000) / 60000) * 60000,
      })
    const confirmed = (
      await db
        .prepare(
          "SELECT body FROM trips WHERE pickup BETWEEN ? AND ? AND json_extract(body,'$.status') IN ('approved','on the way','arrived','riding')",
        )
        .bind(time - 86400000, legs.at(-1).time + 86400000)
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
    for (const l of legs.slice(1))
      for (const item of confirmed) {
        const z = JSON.parse(item.body)
        guard(
          l.time >= z.time + (z.minutes + 10) * 60000 ||
            z.time >= l.time + (l.minutes + 10) * 60000,
          'An additional pickup is unavailable.',
        )
      }
    const miles = meters / 1609.344
    if (b.op === 'estimate')
      return answer({
        fare,
        tip,
        minutes,
        legs,
        geometry,
        total,
        miles,
        standing: !!rate?.cents,
      })
    if (direct) {
      guard(
        b.total === total && tip === 0 && !extra.length,
        'Review the updated ride price before scheduling.',
      )
      const phone =
        walkUp && !b.phone?.trim() ? '' : clean(b.phone, 32).replace(/\D/g, '')
      guard(
        (walkUp && !phone && !b.phone?.trim()) || /^1?\d{10}$/.test(phone),
        'Enter a valid US phone number.',
      )
      const trip = {
        id: b.requestId,
        scheduledAt: Date.now(),
        contactId: await contactFor(db, phoneKey),
        name:
          walkUp && !b.name?.trim()
            ? 'Walk-up ' + b.requestId.slice(0, 6).toUpperCase()
            : clean(b.name, 90),
        phone: phoneKey,
        email: String(b.email || '')
          .trim()
          .slice(0, 160),
        from,
        to,
        time,
        count,
        stops,
        minutes,
        miles,
        fare: b.ridePrice ?? fare,
        ...(b.ridePrice !== undefined ? { originalPrice: fare } : {}),
        tip: 0,
        total: b.ridePrice ?? total,
        paid: false,
        direct: true,
        messages: [],
        walkUp,
        ...(walkUp ? { arrival: time } : {}),
        status: walkUp ? 'arrived' : 'approved',
      }
      guard(
        !trip.email ||
          /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(trip.email),
        'Check the receipt email.',
      )
      if (b.rideTexts === true && b.textNumber === '+1' + phoneKey)
        trip.smsConsent = rideConsent(trip)
      else if (env.TWILIO_SERVICE && !walkUp)
        trip.smsConsent = await scheduledConsent(db, trip)
      const saved = await db
        .prepare(
          "INSERT OR IGNORE INTO trips SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM trips WHERE (pickup<? AND pickup+(json_extract(body,'$.minutes')+10)*60000>? AND json_extract(body,'$.status') IN ('charging','approved','on the way','arrived','riding')) OR (?=1 AND json_extract(body,'$.status') IN ('on the way','arrived','riding')))",
        )
        .bind(
          trip.id,
          customerKey,
          time,
          JSON.stringify(trip),
          time + (minutes + 10) * 60000,
          time,
          walkUp ? 1 : 0,
        )
        .run()
      guard(saved.meta.changes, 'Schedule changed. Refresh and try again.')
      if (trip.smsConsent)
        await smsQueue(env, trip, { ...trip, status: 'created' }).catch(
          () => {},
        )
      return jsonReply(await list())
    }
    guard(
      !driver && b.authorize === true,
      'Please authorize the quoted fare before continuing.',
    )
    guard(b.total === total, 'Fare changed. Review your estimate again.')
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
    let savedTexts
    if (b.useAccountTexts === true) {
      const record = await db
        .prepare('SELECT body FROM profiles WHERE id=?')
        .bind(me)
        .first()
      const choice = JSON.parse(record?.body || '{}').smsConsent
      if (choice?.optedIn && choice.number === '+1' + phone.slice(-10))
        savedTexts = choice
    }
    const trip = {
      id: uid(),
      contactId: await contactFor(db, phone),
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
      scheduledAt: Date.now(),
      miles,
      consent: Date.now(),
      smsConsent: savedTexts || {
        optedIn: b.smsOptIn === true,
        number: '+1' + phone.slice(-10),
        recordedAt: Date.now(),
        source: 'https://zypkc.com/book',
        disclosure: 'ride-sms-v1',
      },
      paid: false,
      messages: [],
    }
    trip.cash = cash
    trip.total = total
    trip.songs = await playlist(b.songs || [], env)
    if (extra.length) {
      trip.extra = legs.slice(1)
      trip.series = trip.id
      trip.legCount = legs.length
    }
    if (b.card) trip.billing = await cardAccount(env, me, b)
    const result = b.card
      ? { trip: trip.id, verified: true }
      : await checkout(env, trip, me)
    await db
      .prepare('INSERT INTO trips VALUES (?,?,?,?)')
      .bind(trip.id, me, time, JSON.stringify(trip))
      .run()
    return answer(result)
  }
  const row = await db
    .prepare('SELECT owner,body FROM trips WHERE id=?')
    .bind(clean(b.trip))
    .first()
  guard(row)
  const t = JSON.parse(row.body)
  if (['shareRoute', 'viewRoute', 'changeRoute'].includes(b.op))
    return routeEdit(env, driver, me, b, row, t)
  guard(driver || me === row.owner)
  if (b.op === 'deleteRide') {
    guard(driver)
    guard(
      ['completed', 'canceled', 'declined', 'expired'].includes(t.status),
      'Finish, decline or cancel this ride before deleting it.',
    )
    guard(
      !t.refundRequest && t.refundStatus !== 'pending',
      'A refund is still pending.',
    )
    // Keep the original for receipts, payment reconciliation and rider history.
    if (!t.driverDeletedAt) {
      const result = await db
        .prepare(
          "UPDATE trips SET body=json_set(body,'$.driverDeletedAt',?) WHERE id=? AND body=?",
        )
        .bind(Date.now(), b.trip, row.body)
        .run()
      guard(result.meta.changes === 1, 'Ride changed. Refresh and retry.')
    }
    return jsonReply(await list())
  }
  if (b.op === 'rideRoute') {
    guard(driver)
    const points = [t.from, ...t.stops, t.to],
      geometry = []
    for (let i = 1; i < points.length; i++) {
      const leg = await drive(env, points[i - 1], points[i])
      guard(leg.geometry.length > 1, 'Route unavailable. Try again.')
      geometry.push(leg.geometry)
    }
    return answer({ geometry })
  }
  let original = row.body
  async function write() {
    const before = JSON.parse(original)
    queueNotice(env, before, t)
    const body = JSON.stringify(t)
    if (
      ['approved', 'charging'].includes(t.status) &&
      original !== body &&
      JSON.parse(original).status === 'pending'
    ) {
      const lock = await db
        .prepare(
          "UPDATE trips SET body=? WHERE id=? AND body=? AND NOT EXISTS (SELECT 1 FROM trips WHERE id<>? AND pickup<? AND pickup+(json_extract(body,'$.minutes')+10)*60000>? AND json_extract(body,'$.status') IN ('approved','charging','on the way','arrived','riding'))",
        )
        .bind(
          body,
          t.id,
          original,
          t.id,
          t.time + (t.minutes + 10) * 60000,
          t.time,
        )
        .run()
      guard(
        lock.meta.changes,
        'Schedule conflict or ride changed. Refresh and try again.',
      )
      original = body
      if (env.TWILIO_SERVICE) await smsQueue(env, t, before).catch(() => {})
      return
    }
    const starting =
      before.status !== t.status && ['on the way', 'riding'].includes(t.status)
    const saved = await db
      .prepare(
        'UPDATE trips SET body=? WHERE id=? AND body=?' +
          (starting
            ? " AND NOT EXISTS (SELECT 1 FROM trips other WHERE other.id<>trips.id AND json_extract(other.body,'$.status') IN ('on the way','arrived','riding'))"
            : ''),
      )
      .bind(body, t.id, original)
      .run()
    guard(saved.meta.changes, 'Ride changed. Refresh and try again.')
    original = body
    if (env.TWILIO_SERVICE) await smsQueue(env, t, before).catch(() => {})
    if (!driver && env.APNS_SIGNING) {
      if (t.messages.length > before.messages.length)
        await driverPush(env, 'New rider message.')
      else if (t.status !== before.status && t.status === 'canceled')
        await driverPush(env, 'A rider canceled a ride.')
    }
    if (t.pendingMail?.length) {
      original = await deliverNotice(env, body).catch(() => body)
      t.pendingMail = JSON.parse(original).pendingMail
    }
  }
  if (b.op === 'settleIntent') {
    guard(driver && b.hook)
    const event = b.hook,
      intent = t.billing?.intent
    if (t.paid || !intent || intent !== event.data.object.id) return
    const p = await stripe(
      env,
      'payment_intents/' +
        encodeURIComponent(intent) +
        '?expand[]=latest_charge',
    )
    guard(
      p.id === intent &&
        p.metadata?.ride === t.id &&
        p.customer === t.billing.customer &&
        p.amount === t.fare + t.tip &&
        p.currency === 'usd',
      'Payment mismatch.',
    )
    if (
      p.status === 'requires_payment_method' &&
      event.type === 'payment_intent.payment_failed'
    ) {
      const failure = p.last_payment_error
      if (!failure || t.paymentFailures?.some((x) => x.id === event.id)) return
      const reasons = {
        insufficient_funds: 'Insufficient funds',
        expired_card: 'Expired card',
        incorrect_cvc: 'Incorrect security code',
        incorrect_zip: 'Incorrect ZIP code',
        authentication_required: 'Verification required',
        card_declined: 'Card declined',
      }
      const reason =
        reasons[failure.decline_code] ||
        reasons[failure.code] ||
        'Payment failed'
      const time = event.created * 1000
      t.failedAt = Math.max(t.failedAt || 0, time)
      t.paymentFailures = [
        { id: event.id, time, reason, amount: p.amount },
        ...(t.paymentFailures || []),
      ]
        .sort((a, b) => b.time - a.time)
        .slice(0, 50)
      if (t.status === 'charging') t.status = 'payment required'
      await write()
      return
    }
    if (p.status === 'requires_capture') {
      if (
        event.type !== 'payment_intent.amount_capturable_updated' ||
        !t.consent ||
        !['charging', 'cancel charge'].includes(t.status) ||
        p.payment_method !== t.billing.method ||
        !t.billing.method ||
        Date.now() / 1000 - event.created > 3600
      )
        return
      // The normal charge and webhook recovery use the same capture idempotency key.
      await captureAuthorized(env, t, p)
    } else if (p.status === 'succeeded') {
      guard(p.amount_received === t.fare + t.tip, 'Payment incomplete.')
      recordCapture(t, p)
    } else return
    if (t.status === 'charging') {
      t.status = 'approved'
      t.deferred = false
    } else if (t.status === 'cancel charge') t.status = 'canceled'
    t.cash = false
    delete t.paymentURL
    delete t.pickupBackup
    await write()
    return
  }
  if (b.op === 'editPrice') {
    guard(
      driver &&
        t.direct &&
        !t.paid &&
        !t.billing &&
        !t.paymentURL &&
        ['approved', 'on the way', 'arrived'].includes(t.status) &&
        t.fare === b.previous &&
        Number.isSafeInteger(b.cents) &&
        b.cents > 0 &&
        b.cents <= 1000000,
      'Only unpaid driver rides without an open checkout can be changed. Refresh and check the price.',
    )
    t.originalPrice ??= t.fare
    recordEdit(
      t,
      true,
      'Fare $' +
        (t.fare / 100).toFixed(2) +
        ' → $' +
        (b.cents / 100).toFixed(2),
    )
    t.overrideFare = true
    t.fare = t.total = b.cents
    await write()
    return jsonReply(await list())
  }
  if (b.op === 'refund') {
    guard(driver && t.status !== 'refunding', 'Driver access required.')
    const reason = b.reason?.trim() ? clean(b.reason, 160) : ''
    if (t.cashReceived || t.externalPaid) {
      guard(
        t.paid &&
          (t.cashReceived
            ? b.cashReturned === true
            : b.externalReturned === true) &&
          b.base === (t.refunded || 0) &&
          Number.isSafeInteger(b.cents) &&
          b.cents > 0 &&
          b.cents + b.base <= (t.captured ?? t.fare + t.tip),
        'Confirm the amount already returned to the rider.',
      )
      t.refunded = b.base + b.cents
      t.refundStatus = t.externalPaid
        ? 'returned via ' + t.paymentLabel
        : 'returned in cash'
      ;(t.refunds ??= []).push({
        id: uid(),
        time: Date.now(),
        cents: b.cents,
        status: t.refundStatus,
        reason: reason || (t.externalPaid ? 'External refund' : 'Cash refund'),
      })
    } else {
      guard(!b.cashReturned && !b.externalReturned)
      await refundCard(env, t, b.cents, b.base, write, reason)
    }
    await write()
    return jsonReply(await list())
  }
  guard(
    !t.refundRequest || (t.status === 'refunding' && b.op === 'cancel'),
    'Finish the pending refund first.',
  )
  if (b.op === 'abandon') {
    guard(!driver && t.status === 'setup')
    const session = t.billing.setup
      ? await stripe(
          env,
          'setup_intents/' + encodeURIComponent(t.billing.setup) + '/cancel',
          {},
          t.id + '-abandon',
        )
      : await stripe(
          env,
          'checkout/sessions/' +
            encodeURIComponent(t.billing.session) +
            '/expire',
          {},
          t.id + '-abandon',
        )
    guard(
      ['expired', 'canceled'].includes(session.status),
      'Refresh your ride requests to check card setup.',
    )
    await db
      .prepare('DELETE FROM trips WHERE id=? AND owner=? AND body=?')
      .bind(t.id, me, original)
      .run()
    return answer({ closed: true })
  }
  if (b.op === 'confirm') {
    guard(!driver)
    if (t.status === 'setup') {
      guard(t.time > Date.now(), 'Pickup time has passed.')
      await finalizeSetup(env, t, me, original)
    }
    return jsonReply(await list())
  }
  if (b.op === 'rate') {
    guard(
      driver &&
        Number.isSafeInteger(b.cents) &&
        b.cents >= 0 &&
        b.cents <= 1000000,
      'Invalid price',
    )
    const id = await rateKey(row.owner, t.from, t.to)
    await db
      .prepare('INSERT OR REPLACE INTO rates VALUES (?,?)')
      .bind(id, b.cents)
      .run()
    return jsonReply(await list())
  }
  if (b.op === 'move') {
    guard(
      !driver &&
        ['pending', 'approved'].includes(t.status) &&
        t.time > Date.now() &&
        day(t.time) === day(b.time) &&
        b.time >= Date.now() + 1200000,
      'Choose a future time on the same pickup date.',
    )
    const conflict = await db
      .prepare(
        "SELECT id FROM trips WHERE id<>? AND json_extract(body,'$.status') IN ('approved','charging','on the way','arrived','riding') AND pickup<? AND pickup+(json_extract(body,'$.minutes')+10)*60000>? LIMIT 1",
      )
      .bind(t.id, b.time + (t.minutes + 10) * 60000, b.time)
      .first()
    guard(!conflict, 'Time unavailable.')
    t.messages.push({
      driver: false,
      text: 'Pickup time changed. ' + clean(b.text, 500),
      time: Date.now(),
    })
    recordEdit(
      t,
      false,
      'Pickup changed from ' + smsTime(t.time) + ' to ' + smsTime(b.time),
    )
    t.time = b.time
    guard(
      (
        await db
          .prepare('UPDATE trips SET pickup=?,body=? WHERE id=? AND body=?')
          .bind(b.time, JSON.stringify(t), t.id, original)
          .run()
      ).meta.changes,
      'Refresh and retry.',
    )
    return jsonReply(await list())
  }
  if (b.op === 'rideWallets') {
    guard(driver)
    return answer({ accounts: await rideWallets(db, t, row.owner) })
  }
  if (b.op === 'chargeSaved') {
    guard(
      driver &&
        (t.direct || t.cash) &&
        !t.deferred &&
        !t.paid &&
        ['approved', 'on the way', 'arrived'].includes(t.status),
    )
    const accounts = await rideWallets(db, t, row.owner)
    guard(
      accounts.some((a) => a.id === b.account) &&
        b.amount === t.fare + t.tip &&
        !t.paymentURL &&
        !t.billing?.intent &&
        !t.billing?.session,
      'Refresh this ride before charging.',
    )
    const saved = await cardAccount(
      env,
      b.account,
      { op: 'request', card: b.card },
      true,
    )
    await createPickupPayment(env, t, row.owner, { ...saved, id: b.card })
    t.billing.savedCard = b.card
    // Reserve the ride with a versioned write before confirming any charge.
    await write()
    const intent = t.billing.intent
    await stripe(
      env,
      'payment_intents/' + encodeURIComponent(intent) + '/confirm',
      {
        payment_method: saved.method,
        off_session: 'true',
      },
      'saved-' + intent,
    )
    await reconcilePickup(env, t)
    await write()
    guard(t.paid, 'Check payment before retrying.')
    return jsonReply(await list())
  }
  if (b.op === 'driverCard') {
    guard(
      driver &&
        (t.direct || t.cash) &&
        !t.paid &&
        !t.deferred &&
        ['approved', 'on the way', 'arrived'].includes(t.status) &&
        b.amount === t.fare + t.tip &&
        !t.billing?.session,
      'Refresh the ride and confirm the unpaid total.',
    )
    guard(
      env.STRIPE_PUBLIC?.startsWith('pk_live_'),
      'Live card entry unavailable.',
    )
    if (t.billing?.intent) {
      guard(
        t.paymentURL && !t.billing.savedCard,
        'Resolve the existing payment first.',
      )
      await reconcilePickup(env, t)
    }
    if (!t.paid && !t.billing?.intent)
      await createPickupPayment(env, t, row.owner)
    await write()
    return answer({
      paid: t.paid,
      pk: env.STRIPE_PUBLIC,
      secret: t.paid
        ? undefined
        : decodeURIComponent(t.paymentURL.split('#')[1]),
    })
  }
  if (b.op === 'closePayment') {
    guard(
      driver &&
        (t.direct || (t.cash && t.paymentURL)) &&
        !t.paid &&
        ['approved', 'on the way', 'arrived'].includes(t.status) &&
        t.billing?.intent,
    )
    await reconcilePickup(env, t, true)
    await write()
    return jsonReply(await list())
  }
  if (b.op === 'checkPayment' && driver && t.paid)
    return jsonReply(await list())
  if (b.op === 'pickupCheckout' || b.op === 'checkPayment') {
    guard(
      driver &&
        (t.direct || (t.cash && t.paymentURL && b.op === 'checkPayment')) &&
        !t.paid &&
        ['approved', 'on the way', 'arrived'].includes(t.status),
    )
    if (t.billing?.session || t.billing?.intent) await reconcilePickup(env, t)
    if (
      b.op === 'pickupCheckout' &&
      !t.paid &&
      !(t.billing?.session || t.billing?.intent)
    ) {
      await createPickupPayment(env, t, row.owner)
    }
    await write()
    return jsonReply(await list())
  }
  if (b.op === 'markPaid') {
    guard(
      driver &&
        t.direct &&
        !t.paid &&
        ['approved', 'on the way', 'arrived'].includes(t.status) &&
        !t.billing?.intent &&
        !t.billing?.session &&
        !t.paymentURL,
      'Refresh the ride. Only an unpaid ride without an open checkout can be marked paid.',
    )
    guard(
      [
        'Card',
        'Tap to Pay',
        'Apple Pay',
        'Venmo',
        'Cash App',
        'Other',
      ].includes(b.method) &&
        b.amount === t.fare + t.tip &&
        b.received === true,
      'Confirm the payment method and full amount received.',
    )
    t.externalPaid = true
    t.paymentLabel = b.method
    t.capturedAt = Date.now()
    t.captured = b.amount
    t.paid = true
  } else if (b.op === 'cash') {
    guard(
      driver &&
        !t.paymentURL &&
        (t.cash ||
          (t.direct &&
            !t.stops.length &&
            !(t.billing?.session || t.billing?.intent))) &&
        !t.paid &&
        t.status === 'arrived',
      'Cash can only be logged once at pickup.',
    )
    t.cash = true
    t.cashReceived = Date.now()
    t.paid = true
  } else if (b.op === 'message') {
    guard(!['setup', 'charging', 'refunding'].includes(t.status))
    t.messages.push({ driver, text: clean(b.text, 600), time: Date.now() })
  } else if (b.op === 'cancel') {
    if (
      (t.direct || t.paymentURL) &&
      !t.paid &&
      (t.billing?.session || t.billing?.intent)
    ) {
      await reconcilePickup(env, t, true)
    }
    guard(
      [
        'pending',
        'approved',
        'on the way',
        'arrived',
        'payment required',
        'refunding',
        'cancel charge',
      ].includes(t.status) &&
        !t.cashReceived &&
        !t.externalPaid,
    )
    const late =
      t.time - Date.now() < 86400000 &&
      (t.arrival || Date.now()) <= t.time + 300000
    if (
      t.status === 'cancel charge' ||
      (!driver &&
        !t.paid &&
        t.status !== 'pending' &&
        t.status !== 'payment required' &&
        late)
    ) {
      if (t.status !== 'cancel charge') {
        t.status = 'cancel charge'
        t.tip = 0
        await write()
      }
      await collect(env, t, write)
      t.status = 'canceled'
      await write()
      return jsonReply(await list())
    }
    if (t.paid) {
      if (t.status !== 'refunding') {
        t.status = 'refunding'
        t.cancelFree = driver || !late
        await write()
      }
      await refundRide(env, t, t.cancelFree, write)
    }
    t.status = 'canceled'
    t.tip = 0
  } else {
    guard(driver)
    const targets = {
      pending: ['approved', 'declined'],
      charging: ['approved'],
      approved: b.due && t.deferred ? ['approved'] : ['on the way'],
      'on the way': ['arrived'],
      arrived: ['riding'],
      riding: ['completed'],
    }
    const early =
      b.early === true &&
      b.status === 'riding' &&
      ['approved', 'on the way', 'arrived'].includes(t.status)
    guard(early || targets[t.status]?.includes(b.status), 'Refresh this ride')
    if (early) {
      guard(t.paid && !t.deferred, 'Collect payment before starting the ride.')
      guard(
        !(await list()).some((x) => x.id !== t.id && underway(x)),
        'Complete the current ride first.',
      )
      t.arrival ??= Date.now()
      t.startedAt = Date.now()
    }
    if (b.status === 'approved') {
      guard(t.billing?.method && t.consent, 'Card setup required')
      guard(b.due || t.time > Date.now(), 'Pickup has passed')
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
      if (t.series && !b.group && !t.deferred && t.status === 'pending') {
        const group = (await list())
          .filter((x) => x.series === t.series && x.status === 'pending')
          .sort((a, b) => a.time - b.time)
        guard(group[0]?.id === t.id, 'Approve the earliest pickup first.')
        for (const leg of group) {
          if (leg.time <= Date.now()) continue
          try {
            await bookings(env, me, true, {
              op: 'status',
              trip: leg.id,
              status: 'approved',
              group: true,
            })
          } catch (err) {
            if (err.message !== 'Schedule conflict' || leg.id === t.id)
              throw err
            await bookings(env, me, true, {
              op: 'status',
              trip: leg.id,
              status: 'declined',
            })
          }
        }
        return jsonReply(await list())
      }
      if (t.cash || (t.series && t.series !== t.id && !b.due)) {
        t.deferred = !t.cash
        t.status = 'approved'
        await write()
        return jsonReply(await list())
      }
      if (t.deferred)
        guard(
          b.due && day(t.time) === day(Date.now()),
          'Payment is due on pickup day.',
        )
      if (t.status !== 'charging') {
        t.status = 'charging'
        await write()
      }
      try {
        await collect(env, t, write)
        t.deferred = false
      } catch (e) {
        if (
          e.message.startsWith('Payment failed') ||
          e.message.startsWith('Card authorization')
        ) {
          t.failedAt = Date.now()
          t.status = 'payment required'
          await write()
        }
        throw e
      }
    }
    if (b.status === 'on the way')
      guard(
        !(await list()).some((x) => x.id !== t.id && underway(x)),
        'Complete the current ride first.',
      )
    if (b.status === 'on the way')
      guard(t.paid || t.cash || t.direct, 'Collect payment before leaving.')
    if (b.status === 'on the way') t.enrouteAt = Date.now()
    if (b.status === 'arrived') t.arrival = Date.now()
    if (b.status === 'riding') {
      guard(t.paid === true, 'Payment required before departure')
      t.startedAt = Date.now()
      if (t.arrival)
        t.waitSeconds = Math.max(
          0,
          Math.round((t.startedAt - t.arrival) / 1000),
        )
    }
    if (b.status === 'completed') {
      t.endedAt = Date.now()
      if (t.startedAt)
        t.travelSeconds = Math.max(
          0,
          Math.round((t.endedAt - t.startedAt) / 1000),
        )
      const point = JSON.parse(
        (await db.prepare('SELECT body FROM service WHERE id=2').first())
          ?.body || 'null',
      )
      if (point?.trip === t.id && point.meters > 0)
        t.gpsMiles = point.meters / 1609.344
    }
    t.status = b.status
  }
  await write()
  if (b.op === 'status' && t.status === 'riding')
    await rideMusic(db, row.owner, t)
  if (b.op === 'status' && t.status === 'completed')
    await db.prepare('DELETE FROM service WHERE id=2').run()
  return jsonReply(await list())
}

function recordEdit(t, driver, detail) {
  ;(t.edits ??= []).push({
    at: Date.now(),
    by: driver ? 'Driver' : 'Rider',
    detail,
  })
}
function rideHistory(t) {
  const {
    scheduledAt,
    enrouteAt,
    arrival,
    startedAt,
    endedAt,
    edits,
    miles,
    gpsMiles,
    waitSeconds,
    travelSeconds,
  } = t
  return {
    scheduledAt: scheduledAt ?? t.consent,
    enrouteAt,
    arrival,
    startedAt,
    endedAt,
    edits,
    miles,
    gpsMiles,
    waitSeconds,
    travelSeconds,
  }
}
function routeSummary(t) {
  return {
    id: t.id,
    to: t.to,
    stops: t.stops,
    fare: t.fare,
    revision: t.routeVersion || 0,
    override: t.overrideFare ?? t.originalPrice != null,
  }
}
async function routeEdit(env, driver, me, b, row, t) {
  const owner = me === row.owner && !t.direct
  guard(
    ['pending', 'approved', 'on the way', 'arrived', 'riding'].includes(
      t.status,
    ),
    'This ride is closed.',
  )
  // A driver can share just this route for 30 minutes without exposing the rider's account.
  const proof = (expires) =>
    digest(JSON.stringify(['route', t.id, expires, env.DRIVER_DIGEST]))
  if (b.op === 'shareRoute') {
    guard(driver)
    const expires = Date.now() + 1800000
    return answer({
      link:
        'https://zypkc.com/#route=' +
        encodeURIComponent(t.id) +
        '.' +
        expires +
        '.' +
        (await proof(expires)),
    })
  }
  guard(
    driver ||
      owner ||
      (Number.isSafeInteger(b.expires) &&
        b.expires > Date.now() &&
        b.token === (await proof(b.expires))),
    'Use your booking or a current route link.',
  )
  const old = routeSummary(t)
  if (b.op === 'viewRoute') return answer(old)
  guard(
    b.revision === old.revision && b.previous === t.fare,
    'Ride changed. Reopen the route and try again.',
  )
  guard(
    !t.paymentURL && (t.paid || !t.billing?.intent),
    'Close the active checkout before changing this route.',
  )
  guard(
    driver || b.override === undefined,
    'Only the driver can override fares.',
  )
  const to = clean(b.to),
    stops = [...t.stops]
  if (b.stop) stops.push(clean(b.stop))
  guard(stops.length <= 8, 'Up to eight stops per ride.')
  const changed = to !== t.to || stops.length !== t.stops.length
  guard(
    changed || (driver && b.override !== undefined),
    'Add a stop or change the drop-off.',
  )
  const points = [t.from, ...stops, to]
  let meters = 0,
    minutes = stops.length * 5
  for (let i = 1; i < points.length; i++) {
    const leg = await drive(env, points[i - 1], points[i])
    meters += leg.meters
    minutes += leg.minutes
  }
  const rate = await env.DB.prepare('SELECT cents FROM rates WHERE id=?')
    .bind(await rateKey(row.owner, t.from, to))
    .first()
  const automatic =
    (rate?.cents || price(meters)) + Math.max(0, stops.length - 1) * 500
  const override =
    b.override === undefined ? (old.override ? t.fare : null) : b.override
  guard(
    override === null ||
      (Number.isSafeInteger(override) && override > 0 && override <= 1000000),
    'Check the fare override.',
  )
  const fare = override ?? automatic
  const money = (n) => '$' + (n / 100).toFixed(2)
  const details = []
  if (b.stop) details.push('Added stop ' + stops.at(-1))
  if (to !== t.to) details.push('Drop-off changed from ' + t.to + ' to ' + to)
  details.push(
    (override === null ? 'Fare' : 'Driver fare') +
      ' ' +
      money(t.fare) +
      ' → ' +
      money(fare),
  )
  recordEdit(t, driver, details.join('\n'))
  if (t.paid) {
    t.captured ??= t.fare + t.tip
    t.receiptFare ??= t.fare
  }
  Object.assign(t, {
    to,
    stops,
    miles: meters / 1609.344,
    minutes,
    fare,
    total: fare + t.tip,
    overrideFare: override !== null,
  })
  if (changed) t.routeVersion = old.revision + 1
  const saved = await env.DB.prepare(
    'UPDATE trips SET body=? WHERE id=? AND body=?',
  )
    .bind(JSON.stringify(t), t.id, row.body)
    .run()
  guard(saved.meta.changes, 'Ride changed. Refresh and try again.')
  if (!driver)
    await driverPush(
      env,
      'Your rider changed the route. Open the ride for updated directions.',
      underway(t),
    )
  return answer(routeSummary(t))
}
