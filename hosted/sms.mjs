const smsBase = 'https://zypkc.com/twilio/'
function smsEnabled(env) {
  return !!(
    env.TWILIO_ACCOUNT &&
    env.TWILIO_AUTH &&
    env.TWILIO_SERVICE &&
    env.TWILIO_CAMPAIGN &&
    env.TWILIO_FROM
  )
}
const smsHeaders = (env) => ({
  Authorization: 'Basic ' + btoa(env.TWILIO_ACCOUNT + ':' + env.TWILIO_AUTH),
})
async function smsStatus(env) {
  if (!smsEnabled(env)) return 'UNCONFIGURED'
  const r = await fetch(
    'https://messaging.twilio.com/v1/Services/' +
      env.TWILIO_SERVICE +
      '/Compliance/Usa2p',
    {
      headers: smsHeaders(env),
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    },
  )
  if (!r.ok) return 'UNAVAILABLE'
  const item = (await r.json()).compliance?.find(
    (x) =>
      x.sid === env.TWILIO_CAMPAIGN &&
      x.messaging_service_sid === env.TWILIO_SERVICE &&
      x.account_sid === env.TWILIO_ACCOUNT &&
      !x.mock,
  )
  return item?.campaign_status || 'UNAVAILABLE'
}
async function scheduledConsent(db, t) {
  if (!t.direct || t.walkUp || !t.email?.trim() || !t.phone) return null
  const rows = (
    await db
      .prepare(
        "SELECT id,body FROM profiles WHERE length(id)=64 AND id NOT GLOB '*[^0-9a-f]*' AND CASE WHEN json_valid(body) THEN substr(json_extract(body,'$.phone'),-10)=? ELSE 0 END LIMIT 2",
      )
      .bind(t.phone.slice(-10))
      .all()
  ).results
  if (rows.length !== 1) return null
  const profile = JSON.parse(rows[0].body)
  const choice = profile.smsConsent
  const normalize = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
  if (
    normalize(profile.name) !== normalize(t.name) ||
    normalize(profile.email) !== normalize(t.email) ||
    choice?.optedIn !== true ||
    choice.disclosure !== 'account-sms-v1' ||
    choice.number !== '+1' + t.phone.slice(-10)
  )
    return null
  return { ...choice, account: rows[0].id }
}
async function currentConsent(db, t) {
  if (!t.direct) return true
  const active = await scheduledConsent(db, t)
  return (
    !!active &&
    active.account === t.smsConsent?.account &&
    active.recordedAt === t.smsConsent.recordedAt
  )
}
const smsPhone = (t) =>
  t.smsConsent?.optedIn === true &&
  (!t.direct || !!t.smsConsent.account) &&
  /^\+1\d{10}$/.test(t.smsConsent.number) &&
  t.smsConsent.number === '+1' + t.phone.slice(-10)
    ? t.smsConsent.number
    : null
const smsTime = (ms) =>
  new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Chicago',
  }).format(ms) + ' CT'
function smsEvent(t, prior, reminder = false) {
  const when = smsTime(t.time),
    parts = []
  let kind = '',
    expiry = 3600000
  if (reminder)
    return {
      kind: 'remind-' + t.time,
      body: 'Reminder: your pickup is scheduled for ' + when + '.',
      expiry: Math.min(1200000, t.time - Date.now()),
    }
  if (t.status === 'pending' && prior.status === 'setup') {
    return {
      kind: 'request',
      body:
        'Ride request received for ' +
        when +
        '. You opted in to ride texts. Frequency varies. Msg & data rates may apply. Reply HELP for help.',
      expiry,
    }
  }
  if (t.status !== prior.status) {
    const update = {
      approved: 'Ride confirmed for ' + when + '.',
      declined: 'Your ride request for ' + when + ' was declined.',
      'on the way': 'Brent is on the way to your pickup for ' + when + '.',
      arrived:
        'Brent has arrived for your pickup. Your first 5 minutes of waiting are free.',
      canceled: 'Your ride for ' + when + ' was canceled.',
      'payment required':
        'Payment failed for ' +
        when +
        '. Please arrange payment with Brent before departure.',
    }[t.status]
    if (update) {
      parts.push(update)
      kind = t.status
    }
    if (['arrived', 'on the way'].includes(t.status)) expiry = 300000
  }
  if (t.time !== prior.time) {
    kind = 'move-' + t.time + '-' + t.messages.length
    parts.push('Pickup changed to ' + when + '.')
  }
  if (t.paid && !prior.paid) {
    kind += '-paid'
    parts.push(
      'Payment received: $' +
        ((t.captured ?? t.fare + t.tip) / 100).toFixed(2) +
        '.',
    )
  }
  const refund = (t.refunded || 0) - (prior.refunded || 0)
  if (refund > 0) {
    kind += '-refund-' + t.refunded
    parts.push(
      'Refund ' +
        (t.refundStatus === 'pending' ? 'pending' : 'issued') +
        ': $' +
        (refund / 100).toFixed(2) +
        '.',
    )
  }
  if (t.messages.length > prior.messages.length && t.messages.at(-1)?.driver) {
    kind = 'reply-' + t.messages.length
    parts.push('Brent: ' + t.messages.at(-1).text)
  }
  return kind ? { kind, body: parts.join(' '), expiry } : null
}
async function smsQueue(env, t, before, reminder = false) {
  if (!smsEnabled(env)) return
  const phone = smsPhone(t)
  if (!phone || phone === env.TWILIO_FROM || t.status === 'setup') return
  const event = smsEvent(t, before, reminder)
  if (!event) return
  const id = t.id + ':' + event.kind,
    now = Date.now(),
    db = env.DB
  const inserted = await db
    .prepare(
      "INSERT OR IGNORE INTO sms_events(id,trip,phone,created,expires,body,state) SELECT ?,?,?,?,?,?,'queued' WHERE NOT EXISTS(SELECT 1 FROM sms_preferences WHERE phone=? AND stopped=1)",
    )
    .bind(
      id,
      t.id,
      phone,
      now,
      now + event.expiry,
      'ZYPKC: ' + event.body + ' Reply STOP to opt out.',
      phone,
    )
    .run()
  if (inserted.meta.changes && !reminder) {
    const job = smsFlush(env, id).catch(() => {})
    if (env.defer) env.defer(job)
    else await job
  }
}
async function smsFlush(env, id = null) {
  const db = env.DB,
    now = Date.now()
  const events = (
    await db
      .prepare(
        "SELECT * FROM sms_events WHERE state='queued' AND expires>? AND retry<=? AND (? IS NULL OR id=?) ORDER BY created LIMIT 6",
      )
      .bind(now, now, id, id)
      .all()
  ).results
  if (!events.length) return
  const status = await smsStatus(env)
  if (status === 'UNAVAILABLE') return
  for (const e of events) {
    const row = await db
      .prepare('SELECT body FROM trips WHERE id=?')
      .bind(e.trip)
      .first()
    const ride = row && JSON.parse(row.body)
    const stale =
      !ride ||
      smsPhone(ride) !== e.phone ||
      !(await currentConsent(db, ride)) ||
      (e.id.includes(':remind-') &&
        (ride.status !== 'approved' || !e.id.endsWith('-' + ride.time))) ||
      (['on the way', 'arrived', 'request', 'approved'].some((x) =>
        e.id.endsWith(':' + x),
      ) &&
        !e.id.endsWith(
          ':' + (ride.status === 'pending' ? 'request' : ride.status),
        )) ||
      (['canceled', 'declined'].includes(ride.status) &&
        !/:(canceled|declined|reply-|-refund-)/.test(e.id))
    if (stale || status !== 'VERIFIED') {
      await db
        .prepare("UPDATE sms_events SET state=? WHERE id=? AND state='queued'")
        .bind(stale ? 'obsolete' : 'unregistered', e.id)
        .run()
      continue
    }
    const lock = await db
      .prepare(
        "UPDATE sms_events SET state='sending',attempts=attempts+1 WHERE id=? AND state='queued' AND expires>? AND NOT EXISTS(SELECT 1 FROM sms_preferences WHERE phone=? AND stopped=1)",
      )
      .bind(e.id, Date.now(), e.phone)
      .run()
    if (!lock.meta.changes) continue
    let result = 'unknown',
      sid = null,
      error = null
    try {
      const r = await fetch(
        'https://api.twilio.com/2010-04-01/Accounts/' +
          env.TWILIO_ACCOUNT +
          '/Messages.json',
        {
          method: 'POST',
          redirect: 'manual',
          headers: smsHeaders(env),
          signal: AbortSignal.timeout(6000),
          body: new URLSearchParams({
            MessagingServiceSid: env.TWILIO_SERVICE,
            From: env.TWILIO_FROM,
            To: e.phone,
            Body: e.body,
            StatusCallback: smsBase + 'status',
            ValidityPeriod: String(
              Math.max(5, Math.floor((e.expires - Date.now()) / 1000)),
            ),
          }),
        },
      )
      const msg = await r.json()
      if (r.ok && msg.sid) {
        sid = msg.sid
        result = 'accepted'
      } else if (!r.ok) {
        error = String(msg.code || r.status)
        result = r.status === 429 && e.attempts < 3 ? 'queued' : 'failed'
        if (error === '21610') await smsPreference(db, e.phone, true)
      }
    } catch {
      /* No automatic replay after an uncertain submission. */
    }
    await db
      .prepare(
        "UPDATE sms_events SET state=?,sid=?,error=?,retry=? WHERE id=? AND state='sending'",
      )
      .bind(result, sid, error, Date.now() + 60000, e.id)
      .run()
  }
}
async function smsTick(env) {
  if (!smsEnabled(env)) return
  const now = Date.now()
  const rows = await env.DB.prepare(
    "SELECT body FROM trips WHERE pickup>? AND pickup<=? AND json_extract(body,'$.status')='approved' AND json_extract(body,'$.smsConsent.optedIn')=1 LIMIT 10",
  )
    .bind(now + 5 * 60000, now + 30 * 60000)
    .all()
  for (const r of rows.results)
    await smsQueue(env, JSON.parse(r.body), null, true)
  await smsFlush(env)
}
async function smsPreference(db, phone, stop) {
  await db
    .prepare('INSERT OR REPLACE INTO sms_preferences VALUES (?,?,?)')
    .bind(phone, stop ? 1 : 0, Date.now())
    .run()
  if (stop)
    await db
      .prepare(
        "UPDATE sms_events SET state='stopped' WHERE phone=? AND state='queued'",
      )
      .bind(phone)
      .run()
}
async function twilioHook(req, env, path) {
  const deny = () => new Response('Forbidden', { status: 403 })
  if (
    !smsEnabled(env) ||
    req.method !== 'POST' ||
    !req.headers
      .get('content-type')
      ?.startsWith('application/x-www-form-urlencoded')
  )
    return deny()
  const raw = await req.text()
  if (raw.length > 32768) return deny()
  const params = new URLSearchParams(raw),
    data = Object.fromEntries(params)
  if (
    params.size !== Object.keys(data).length ||
    data.AccountSid !== env.TWILIO_ACCOUNT ||
    !/^SM[a-fA-F0-9]{32}$/.test(data.MessageSid)
  )
    return deny()
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(env.TWILIO_AUTH),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['verify'],
  )
  const payload =
    smsBase +
    path +
    Object.keys(data)
      .sort()
      .map((k) => k + data[k])
      .join('')
  let valid = false
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      key,
      Uint8Array.from(atob(req.headers.get('X-Twilio-Signature') || ''), (c) =>
        c.charCodeAt(0),
      ),
      enc.encode(payload),
    )
  } catch {}
  if (!valid) return deny()
  const db = env.DB
  if (path === 'status') {
    if (
      ['sent', 'delivered', 'undelivered', 'failed'].includes(
        data.MessageStatus,
      )
    ) {
      await db
        .prepare(
          "UPDATE sms_events SET state=?,error=? WHERE sid=? AND state IN ('accepted','sent')",
        )
        .bind(data.MessageStatus, data.ErrorCode || null, data.MessageSid)
        .run()
    }
    return new Response(null, { status: 204 })
  }
  if (data.To !== env.TWILIO_FROM || !/^\+1\d{10}$/.test(data.From))
    return deny()
  const phone = data.From,
    body = (data.Body || '').trim().slice(0, 1600)
  const keyword = (data.OptOutType || body).toUpperCase()
  const xml = () =>
    new Response('<Response/>', { headers: { 'Content-Type': 'text/xml' } })
  const stop = [
    'CANCEL',
    'QUIT',
    'STOP',
    'OPTOUT',
    'UNSUBSCRIBE',
    'STOPALL',
    'REVOKE',
    'END',
  ].includes(keyword)
  const start = ['START', 'YES', 'UNSTOP'].includes(keyword)
  if (stop || start || ['HELP', 'INFO'].includes(keyword)) {
    const inserted = await db
      .prepare('INSERT OR IGNORE INTO sms_received VALUES (?,?,?,NULL,NULL)')
      .bind(data.MessageSid, phone, Date.now())
      .run()
    if (inserted.meta.changes && (stop || start))
      await smsPreference(db, phone, stop)
    return xml()
  }
  if (!body) return xml()
  const link = await db
    .prepare(
      "SELECT trip FROM sms_events WHERE phone=? AND state IN ('accepted','sent','delivered') AND created>? ORDER BY created DESC LIMIT 1",
    )
    .bind(phone, Date.now() - 30 * 86400000)
    .first()
  const trip = link?.trip || null
  await db
    .prepare('INSERT OR IGNORE INTO sms_received VALUES (?,?,?,?,?)')
    .bind(data.MessageSid, phone, Date.now(), trip, body)
    .run()
  if (!trip) return xml()
  for (let i = 0; i < 3; i++) {
    const row = await db
      .prepare('SELECT body FROM trips WHERE id=?')
      .bind(trip)
      .first()
    if (!row) break
    const t = JSON.parse(row.body)
    if (
      smsPhone(t) !== phone ||
      !(await currentConsent(db, t)) ||
      t.messages.some((m) => m.smsId === data.MessageSid)
    )
      return xml()
    t.messages.push({
      driver: false,
      text: body,
      time: Date.now(),
      smsId: data.MessageSid,
    })
    const result = await db
      .prepare('UPDATE trips SET body=? WHERE id=? AND body=?')
      .bind(JSON.stringify(t), trip, row.body)
      .run()
    if (result.meta.changes) {
      if (env.APNS_SIGNING) await driverPush(env, 'New rider text message.')
      return xml()
    }
  }
  return new Response('Retry', { status: 503 })
}
