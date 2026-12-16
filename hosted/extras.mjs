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
  }
  const rows = await db
    .prepare(
      "SELECT body FROM driver_contacts ORDER BY json_extract(body,'$.name') COLLATE NOCASE",
    )
    .all()
  return answer({ contacts: rows.results.map((x) => JSON.parse(x.body)) })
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
    const rider = { hash: owner, num: s.number + 1 }
    const songs = (t.songs || []).map((x) => ({
      ...x,
      num: rider.num,
      qid: uid(),
      playlist: true,
    }))
    const next = {
      ...fresh(),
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
    await db
      .prepare('INSERT OR REPLACE INTO service VALUES (2,1,?)')
      .bind(
        JSON.stringify({
          trip: b.trip,
          lat: b.lat,
          lon: b.lon,
          at: Date.now(),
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
      point?.trip === b.trip && point.at > Date.now() - 60000 ? point : null,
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
    await env.DB.batch(stmts)
  } else await stmts[0].run()
}
async function runDue(env) {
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
  return answer({ done, failed })
}
