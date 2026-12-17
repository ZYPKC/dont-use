async function removeCustomer(db, b) {
  const phone = String(b.phone || '')
  guard(/^\d{10}$/.test(phone), 'Check the customer phone number.')
  const contact = await db
    .prepare('SELECT id,body FROM driver_contacts WHERE phone=?')
    .bind(phone)
    .first()
  const id = contact?.id || ''
  if (contact) {
    guard(
      b.id === id &&
        !!b.revision &&
        JSON.parse(contact.body).revision === b.revision,
      'Customer changed. Refresh and retry.',
    )
  } else {
    const trip = await db
      .prepare('SELECT body FROM trips WHERE id=?')
      .bind(b.trip || '')
      .first()
    guard(
      trip && JSON.parse(trip.body).phone.slice(-10) === phone && !b.id,
      'Refresh Customers first.',
    )
  }
  // Only the matching snapshot can authorize the remaining statements in the batch.
  const key = 'hiddenCustomer:' + phone,
    marker = uid()
  const won = 'EXISTS(SELECT 1 FROM profiles WHERE id=? AND body=?)'
  // Unsubmitted checkouts are hidden from the driver and aren't booked rides.
  const blocker = `SELECT json_extract(body,'$.status') AS status,
    (json_extract(body,'$.refundRequest') IS NOT NULL OR coalesce(json_extract(body,'$.refundStatus'),'')='pending') AS refund
    FROM trips WHERE (substr(json_extract(body,'$.phone'),-10)=? OR nullif(json_extract(body,'$.contactId'),'')=?)
    AND (json_extract(body,'$.status') NOT IN ('setup','completed','declined','expired','canceled')
    OR json_extract(body,'$.refundRequest') IS NOT NULL OR json_extract(body,'$.refundStatus')='pending')`
  const result = await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO profiles(id,body)
      SELECT ?,? WHERE COALESCE((SELECT body FROM driver_contacts WHERE phone=?),'')=?
      AND NOT EXISTS(${blocker})`,
      )
      .bind(key, marker, phone, contact?.body || '', phone, id),
    db
      .prepare('DELETE FROM driver_contacts WHERE id=? AND ' + won)
      .bind(id, key, marker),
    db
      .prepare('DELETE FROM profiles WHERE id IN (?,?) AND ' + won)
      .bind('cards:contact:' + id, 'billing:contact:' + id, key, marker),
    db
      .prepare(
        'UPDATE linked_charges SET customer=? WHERE customer=? AND ' + won,
      )
      .bind('tel:' + phone, id, key, marker),
    db
      .prepare(
        "UPDATE trips SET body=json_remove(body,'$.contactId') WHERE json_extract(body,'$.contactId')=? AND " +
          won,
      )
      .bind(id, key, marker),
  ])
  if (result[0].meta.changes !== 1) {
    const reason = await db.prepare(blocker).bind(phone, id).first()
    guard(!reason?.refund, 'A refund is pending. Check Payments & refunds.')
    guard(!reason, `A ride is still ${reason?.status}. Check Ride history.`)
    guard(false, 'Customer changed. Refresh and retry.')
  }
  return answer({ ok: true })
}
async function contacts(db, b) {
  if (b.op === 'saveContact') {
    const phone = clean(b.phone, 32)
      .replace(/\D/g, '')
      .replace(/^1(?=\d{10}$)/, '')
    guard(/^\d{10}$/.test(phone), 'Enter a 10-digit US phone number.')
    const email = String(b.email || '').trim()
    guard(
      !email || (email.length <= 160 && /^\S+@\S+\.\S+$/.test(email)),
      'Check the email address.',
    )
    const optional = (v, n) => (v?.trim() ? clean(v, n) : '')
    const item = {
      id: b.id ? clean(b.id, 64) : uid(),
      name: clean(b.name, 90),
      phone,
      email,
      address: optional(b.address, 160),
      notes: optional(b.notes, 2000),
      revision: uid(),
    }
    const oldPhone = b.id
      ? (
          await db
            .prepare('SELECT phone FROM driver_contacts WHERE id=?')
            .bind(item.id)
            .first()
        )?.phone
      : null
    const saved = b.id
      ? await db
          .prepare(
            "UPDATE OR IGNORE driver_contacts SET phone=?,body=? WHERE id=? AND json_extract(body,'$.revision')=?",
          )
          .bind(phone, JSON.stringify(item), item.id, clean(b.revision, 64))
          .run()
      : await db
          .prepare('INSERT OR IGNORE INTO driver_contacts VALUES (?,?,?)')
          .bind(item.id, phone, JSON.stringify(item))
          .run()
    guard(
      saved.meta.changes,
      'Phone number already saved or contact changed. Refresh Customers and edit the existing contact.',
    )
    await db
      .prepare('UPDATE linked_charges SET customer=? WHERE customer IN (?,?)')
      .bind(item.id, 'tel:' + item.phone, 'tel:' + (oldPhone || item.phone))
      .run()
    await db
      .prepare('DELETE FROM profiles WHERE id=?')
      .bind('hiddenCustomer:' + phone)
      .run()
    // Preserve history when the driver edits the customer's phone number.
    await db
      .prepare(
        "UPDATE trips SET body=json_set(body,'$.contactId',?) WHERE json_extract(body,'$.contactId') IS NULL AND substr(json_extract(body,'$.phone'),-10) IN (?,?)",
      )
      .bind(item.id, item.phone, oldPhone || item.phone)
      .run()
  }
  const rows = await db
    .prepare(
      "SELECT body FROM driver_contacts ORDER BY json_extract(body,'$.name') COLLATE NOCASE",
    )
    .all()
  const hidden = await db
    .prepare(
      "SELECT substr(id,16) AS phone FROM profiles WHERE id LIKE 'hiddenCustomer:%'",
    )
    .all()
  return answer({
    contacts: rows.results.map((x) => JSON.parse(x.body)),
    hidden: hidden.results.map((r) => r.phone),
  })
}
const day = (n) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(n)
const underway = (x) => ['on the way', 'arrived', 'riding'].includes(x.status)
async function rateKey(owner, a, b) {
  return digest(
    JSON.stringify([
      owner,
      ...[a, b].map((s) => s.toLowerCase().trim().replace(/\s+/g, ' ')).sort(),
    ]),
  )
}
async function profile(db, me, b) {
  const current = JSON.parse(
    (await db.prepare('SELECT body FROM profiles WHERE id=?').bind(me).first())
      ?.body || 'null',
  )
  if (b.op === 'profile') return answer({ profile: current })
  guard(!current?.blocked, 'Account unavailable')
  const data = {
    name: clean(b.name, 90),
    phone: clean(b.phone, 24).replace(/\D/g, ''),
    email: clean(b.email),
    home: String(b.home || '')
      .trim()
      .slice(0, 160),
    work: String(b.work || '')
      .trim()
      .slice(0, 160),
    songs: current?.songs || [],
  }
  guard(
    /^1?\d{10}$/.test(data.phone) &&
      /^\S+@\S+\.\S+$/.test(data.email) &&
      data.name.includes(' '),
    'Enter a complete name, email and US phone number.',
  )
  const number = '+1' + data.phone.slice(-10)
  if (current?.smsConsent?.number === number)
    data.smsConsent = current.smsConsent
  if (
    typeof b.accountTexts === 'boolean' &&
    b.accountTexts !== data.smsConsent?.optedIn
  ) {
    data.smsConsent = {
      optedIn: b.accountTexts,
      number,
      recordedAt: Date.now(),
      source:
        'https://zypkc.com' +
        (['/scan', '/book'].includes(b.source) ? b.source : '/'),
      disclosure: 'account-sms-v1',
    }
  }
  if (b.songs) data.songs = await playlist(b.songs, b.env)
  await db
    .prepare(
      'INSERT INTO profiles VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
    )
    .bind(me, JSON.stringify(data))
    .run()
  return answer({ profile: data })
}
async function playlist(ids, env) {
  guard(
    Array.isArray(ids) &&
      ids.length <= 25 &&
      ids.every((i) => /^\d{1,16}$/.test(i)),
    'Choose up to 25 songs.',
  )
  if (!ids.length) return []
  const hits = await apple(env, 'songs?ids=' + ids.join(','))
  return ids.map((id) => hits.find((t) => t.id === id)).filter(Boolean)
}
async function rideMusic(db, owner, t) {
  for (let i = 0; i < 4; i++) {
    const r = await db
      .prepare('SELECT revision,body FROM service WHERE id=1')
      .first()
    if (!r) return
    const s = JSON.parse(r.body)
    if (!s.service || s.trip === t.id) return
    parkDriverMusic(s)
    const rider = { hash: owner, num: s.number + 1 }
    const songs = allowedSongs(s, t.songs || []).map((x) => ({
      ...x,
      num: rider.num,
      qid: uid(),
      playlist: true,
    }))
    const next = t.direct
      ? { ...s, trip: t.id }
      : {
          ...fresh(),
          personal: s.personal,
          blockedSongs: s.blockedSongs || [],
          trip: t.id,
          service: true,
          number: rider.num,
          people: [rider],
          now: songs.shift() || null,
          queue: songs,
        }
    if (
      (
        await db
          .prepare(
            'UPDATE service SET revision=revision+1,body=? WHERE id=1 AND revision=?',
          )
          .bind(JSON.stringify(next), r.revision)
          .run()
      ).meta.changes
    )
      return
  }
}
async function gps(db, driver, me, b) {
  const row = await db
    .prepare('SELECT owner,body FROM trips WHERE id=?')
    .bind(clean(b.trip))
    .first()
  guard(
    row && (driver || row.owner === me) && underway(JSON.parse(row.body)),
    'Location available only during this pickup or ride.',
  )
  if (driver) {
    guard(
      Number.isFinite(b.lat) &&
        Number.isFinite(b.lon) &&
        Math.abs(b.lat) <= 90 &&
        Math.abs(b.lon) <= 180,
    )
    const previous = JSON.parse(
      (await db.prepare('SELECT body FROM service WHERE id=2').first())?.body ||
        'null',
    )
    const riding = JSON.parse(row.body).status === 'riding'
    const now = Date.now()
    let meters = 0
    if (riding && previous?.riding && previous.trip === b.trip) {
      meters = previous.meters || 0
      const rad = Math.PI / 180
      const delta =
        6371000 *
        rad *
        Math.hypot(
          b.lat - previous.lat,
          (b.lon - previous.lon) * Math.cos(b.lat * rad),
        )
      const seconds = (now - previous.at) / 1000
      if (
        seconds > 0 &&
        seconds < 90 &&
        delta >= 5 &&
        delta < seconds * 65 + 10
      )
        meters += delta
    }
    await db
      .prepare('INSERT OR REPLACE INTO service VALUES (2,1,?)')
      .bind(
        JSON.stringify({
          trip: b.trip,
          lat: b.lat,
          lon: b.lon,
          at: now,
          meters,
          riding,
        }),
      )
      .run()
    return answer({ ok: true })
  }
  const point = JSON.parse(
    (await db.prepare('SELECT body FROM service WHERE id=2').first())?.body ||
      'null',
  )
  return answer({
    point:
      point?.trip === b.trip && point.at > Date.now() - 60000
        ? { trip: point.trip, lat: point.lat, lon: point.lon, at: point.at }
        : null,
  })
}
async function finalizeSetup(env, t, owner, old) {
  if (t.billing.saved) t.status = 'pending'
  else await confirmSetup(env, t)
  const extra = t.extra || []
  delete t.extra
  const stmts = [
    env.DB.prepare('UPDATE trips SET body=? WHERE id=? AND body=?').bind(
      JSON.stringify(t),
      t.id,
      old,
    ),
  ]
  if (extra.length) {
    const rows = extra.map((leg) => ({
      ...t,
      ...leg,
      series: t.id,
      paid: false,
      messages: [],
    }))
    stmts.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO trips SELECT json_extract(value,'$.id'),?,json_extract(value,'$.time'),value FROM json_each(?)",
      ).bind(owner, JSON.stringify(rows)),
    )
    const results = await env.DB.batch(stmts)
    if (results[0].meta.changes && env.APNS_SIGNING)
      await driverPush(env, 'New ride requests awaiting approval.')
  } else {
    const result = await stmts[0].run()
    if (result.meta.changes && env.APNS_SIGNING)
      await driverPush(env, 'New ride request awaiting approval.')
  }
  if (env.TWILIO_SERVICE)
    await smsQueue(env, t, JSON.parse(old)).catch(() => {})
}
async function runDue(env) {
  if (env.TWILIO_SERVICE) {
    const job = smsTick(env).catch(() => {})
    if (env.defer) env.defer(job)
    else await job
  }
  const pending = await env.DB.prepare(
    "SELECT body FROM trips WHERE pickup>=? AND pickup<=? AND json_extract(body,'$.deferred')=1 AND json_extract(body,'$.status') IN ('approved','charging') ORDER BY pickup LIMIT 20",
  )
    .bind(Date.now() - 3600000, Date.now() + 86400000)
    .all()
  let done = 0,
    failed = 0
  for (const row of pending.results) {
    const t = JSON.parse(row.body)
    if (day(t.time) !== day(Date.now())) continue
    try {
      await bookings(env, 'driver', true, {
        op: 'status',
        trip: t.id,
        status: 'approved',
        due: true,
      })
      done++
    } catch {
      failed++
    }
  }
  await retryNotices(env).catch(() => {})
  return answer({ done, failed })
}
async function contactFor(db, phone) {
  return (
    await db
      .prepare('SELECT id FROM driver_contacts WHERE phone=?')
      .bind(phone.slice(-10))
      .first()
  )?.id
}
async function transactions(env, owner, driver, b) {
  const db = env.DB
  let where = 'owner=?',
    params = [owner]
  if (driver && b.walkUpId) {
    where = "id=? AND json_extract(body,'$.walkUp')=1"
    params = [clean(b.walkUpId, 36)]
  } else if (driver) {
    const phone = clean(b.phone, 32).replace(/\D/g, '').slice(-10)
    guard(/^\d{10}$/.test(phone))
    const contact = await contactFor(db, phone)
    where =
      "(json_extract(body,'$.contactId')=? OR (json_extract(body,'$.contactId') IS NULL AND substr(json_extract(body,'$.phone'),-10)=?))"
    params = [contact || '', phone]
  } else guard(!b.phone && !b.contactId)
  const before = b.before ?? Number.MAX_SAFE_INTEGER
  guard(Number.isSafeInteger(before) && before > 0)
  const { results } = await db
    .prepare(
      'SELECT rowid AS cursor,body FROM trips WHERE ' +
        where +
        " AND rowid<? AND json_extract(body,'$.status')<>'setup' ORDER BY rowid DESC LIMIT 41",
    )
    .bind(...params, before)
    .all()
  const records = results
    .slice(0, 40)
    .map(({ body }) => ({ body, t: JSON.parse(body) }))
  for (const { t, body } of records) await refreshRefunds(env, t, body)
  const entries = records.map(({ t }) => {
    const paid = t.paid ? (t.captured ?? t.fare + t.tip) : 0
    const refunded = t.refunded || 0
    const refunds =
      t.refunds ||
      (refunded
        ? [
            {
              cents: refunded,
              status: t.refundStatus || 'recorded',
              reason: 'Ride cancellation',
            },
          ]
        : [])
    const pending = refunds
      .filter((r) => ['pending', 'requires_action'].includes(r.status))
      .reduce((sum, r) => sum + r.cents, 0)
    return {
      id: t.id,
      name: t.name,
      from: t.from,
      to: t.to,
      stops: t.stops,
      time: t.time,
      status: t.status,
      fare: t.fare,
      tip: paid ? Math.max(0, paid - (t.receiptFare ?? t.fare)) : t.tip,
      history: rideHistory(t),
      paid,
      refunded,
      pending,
      method: t.cashReceived
        ? 'Cash'
        : t.paymentLabel || (t.cash && !paid ? 'Cash due' : 'Card'),
      externalPaid: !!t.externalPaid,
      paidAt: t.cashReceived || t.capturedAt,
      failedAt: t.failedAt,
      paymentFailures: driver ? t.paymentFailures : undefined,
      reference: driver ? t.billing?.intent : undefined,
      refundable:
        driver &&
        t.paid &&
        (t.cashReceived || t.externalPaid || t.billing?.intent) &&
        t.status !== 'refunding'
          ? Math.max(0, paid - refunded)
          : 0,
      resume: driver ? t.refundRequest?.cents : undefined,
      refunds: refunds.map((r) => ({
        cents: r.cents,
        time: r.time,
        status: r.status,
        reason: r.reason,
        reference: driver ? r.id : undefined,
      })),
    }
  })
  return answer({
    entries,
    next: results.length > 40 ? results[39].cursor : null,
  })
}
