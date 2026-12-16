const express = require('express'),
  crypto = require('node:crypto'),
  fs = require('node:fs'),
  qr = require('qrcode')
const apple = require('./apple-services').createAppleServices()
const { DatabaseSync } = require('node:sqlite')
const {
  day,
  parse,
  minute,
  hour,
  check,
  defaults,
  fare,
  wait,
  stop,
  late,
  cancelFee,
  noShow,
  active,
  live,
  key,
  validateTime,
  due,
} = require('./rules')
const id = () => crypto.randomBytes(20).toString('hex')
const data = process.env.TEST_DATA || 'data'
fs.mkdirSync(data, { recursive: true })
const db = new DatabaseSync(data + '/rides.sqlite')
db.exec('CREATE TABLE IF NOT EXISTS app (id INTEGER PRIMARY KEY, body TEXT)')
let S = JSON.parse(
  db.prepare('SELECT body FROM app WHERE id=1').get()?.body || 'null',
) || {
  users: [],
  rides: [],
  sessions: {},
  rates: defaults,
  blocks: [],
  seq: 0,
  service: false,
  music: { epoch: id(), people: [], queue: [], list: [] },
}
const save = () =>
  db.prepare('INSERT OR REPLACE INTO app VALUES(1,?)').run(JSON.stringify(S))
const app = express(),
  pin =
    process.env.DRIVER_PIN || crypto.randomInt(10000000, 99999999).toString()
const hash = (pass, salt) => crypto.scryptSync(pass, salt, 32).toString('hex')
const rider = (uid) => S.users.find((u) => u.id === uid)
const all = (s) => S.rides.filter((r) => r.series === s)
const note = (u, msg) => {
  if (u) u.inbox.unshift({ at: Date.now(), msg })
}
function receipt(r) {
  return [
    'ZYPKC • ' + r.status,
    r.from + ' → ' + r.to,
    new Date(r.time).toLocaleString('en-US', { timeZone: 'America/Chicago' }),
    'Fare $' + (r.base / 100).toFixed(2),
    'Tip $' + (r.tip / 100).toFixed(2),
    'Pickup wait $' + ((r.pickupWait || 0) / 100).toFixed(2),
    'Extra stop wait $' + (r.extra / 100).toFixed(2),
    'Tolls $' + ((r.tolls || 0) / 100).toFixed(2),
    ...r.ledger.map((l) => l.type + ' $' + (l.cents / 100).toFixed(2)),
    'Total $' + (r.final / 100).toFixed(2),
  ].join('\n')
}
const number = (n, min = 0, max = 1000000) => {
  check(Number.isFinite(+n) && +n >= min && +n <= max, 'Invalid amount')
  return +n
}
const money = (n) => Math.round(number(n) * 100)
const clean = (v, max = 160) => {
  check(
    typeof v === 'string' && v.trim() && v.length <= max,
    'Missing or oversized field',
  )
  return v.trim()
}
const log = (r, type, cents) => r.ledger.push({ at: Date.now(), type, cents })
const total = (r) =>
  r.base + r.tip + (r.pickupWait || 0) + (r.extra || 0) + (r.tolls || 0)
function charge(r) {
  if (r.paid) return
  const u = rider(r.uid)
  r.failed = !u.cards.includes(r.card) || r.card === 'Declined • 0002'
  if (r.failed) {
    note(u, 'Payment failed. Update your test card before departure.')
    return
  }
  log(r, 'Test card', total(r))
  r.paid = true
}
function close(r, status, amount, reason) {
  const net = r.ledger.reduce((a, x) => a + x.cents, 0)
  r.status = status
  r.final = amount
  r.reason = reason
  if (net > amount) log(r, 'Test refund', amount - net)
  if (amount > net) {
    if (rider(r.uid).cards.includes(r.card) && !r.card?.includes('0002'))
      log(r, 'Test card', amount - net)
    else r.failed = true
  }
  note(
    rider(r.uid),
    reason +
      ' · ' +
      status +
      ' · $' +
      (amount / 100).toFixed(2) +
      ' total · $' +
      (Math.max(0, net - amount) / 100).toFixed(2) +
      ' refunded',
  )
  if (status === 'completed') r.receipt = receipt(r)
}
function tick(now) {
  for (const r of S.rides) {
    if (r.status === 'pending' && r.time <= now)
      close(r, 'expired', 0, 'Request expired')
    if (due(r, now)) charge(r)
    if (r.status === 'arrived')
      for (const n of [5, 10, 15])
        if (now - r.clock >= n * minute && !r.alerts.includes(n)) {
          r.alerts.push(n)
          note(
            rider(r.uid),
            n +
              ' minutes at pickup. ' +
              (n === 15
                ? 'Maximum wait reached.'
                : n === 5
                  ? 'Free wait has ended.'
                  : 'Five minutes remaining.'),
          )
        }
  }
}
const samples = [
  'Night Drive',
  'Golden Hour',
  'City Lights',
  'Slow Motion',
  'Skyline',
  'After Midnight',
].map((title, i) => ({
  title,
  artist: 'ZYPKC • demo instrumental',
  id: 'demo' + i,
}))
const catalog = new Map(samples.map((s) => [s.id, s]))
async function search(term) {
  if (!apple.music)
    return samples.filter((x) =>
      x.title.toLowerCase().includes(term.toLowerCase()),
    )
  const res = await fetch(
    'https://api.music.apple.com/v1/catalog/us/search?types=songs&limit=20&term=' +
      encodeURIComponent(term),
    {
      headers: { Authorization: 'Bearer ' + apple.musicToken() },
      signal: AbortSignal.timeout(8000),
    },
  )
  check(res.ok, 'Music search unavailable')
  return (
    (await res.json()).results.songs?.data.map(({ id, attributes: a }) => {
      const s = { id, title: a.name, artist: a.artistName }
      catalog.set(id, s)
      return s
    }) || []
  )
}
const segmentCache = new Map()
async function route(a, b, demo = 8) {
  if (a === b) return { miles: 0, mins: 0 }
  if (!apple.maps)
    return { miles: number(demo, 0.01, 9999), mins: Math.ceil(demo * 2) }
  const k = JSON.stringify([a, b])
  const cached = segmentCache.get(k)
  if (cached?.until > Date.now()) return cached.value
  const resp = await fetch(
    'https://maps-api.apple.com/v1/directions?' +
      new URLSearchParams({ origin: a, destination: b }),
    {
      headers: { Authorization: 'Bearer ' + (await apple.mapsToken()) },
      signal: AbortSignal.timeout(8000),
    },
  )
  check(
    resp.ok,
    'Apple Maps could not calculate this route. Check the addresses.',
  )
  const item = (await resp.json()).routes?.[0]
  check(item, 'No route')
  const value = {
    miles: item.distanceMeters / 1609.344,
    mins: Math.ceil(item.durationSeconds / 60),
  }
  if (segmentCache.size >= 256)
    segmentCache.delete(segmentCache.keys().next().value)
  segmentCache.set(k, { value, until: Date.now() + 5 * minute })
  return value
}
async function conflict(r, ignore = [], extra = []) {
  const end = r.time + r.duration * minute
  for (const b of S.blocks) if (b.from < end && b.to > r.time) return true
  for (const x of [...S.rides.filter(active), ...extra]) {
    if (x.id === r.id || ignore.includes(x.id)) continue
    const [first, last] = x.time < r.time ? [x, r] : [r, x]
    const gap = (last.time - first.time) / minute - first.duration - 10
    if (
      gap < 0 ||
      (gap < 1440 && gap < (await route(first.to, last.from, 10)).mins)
    )
      return true
  }
  return false
}
async function quote(u, b) {
  const from = clean(b.from),
    to = clean(b.to),
    stops = (b.stops || []).map((x) => clean(x))
  const pts = [from, ...stops, to]
  let miles = 0,
    mins = 0
  for (let i = 1; i < pts.length; i++) {
    const seg = await route(pts[i - 1], pts[i], +b.miles / (pts.length - 1))
    miles += seg.miles
    mins += seg.mins
  }
  miles = +miles.toFixed(6)
  const rate = u.fixed[key(from, to)] ?? fare(miles, S.rates)
  const base = rate + 500 * Math.max(0, stops.length - 1)
  const tip =
    b.tip === 'custom'
      ? money(b.custom)
      : Math.round((base * number(b.tip || 0, 0, 25)) / 100)
  return {
    from,
    to,
    stops,
    miles,
    duration: mins + stops.length * 5,
    base,
    tip,
  }
}
function reset() {
  S.music = { epoch: id(), people: [], queue: [], list: [], disabled: false }
}
function next(m) {
  m.now = m.queue.shift() || m.list.shift() || null
  m.paused = false
}
function remove(m, p) {
  m.queue = m.queue.filter((x) => x.owner !== p.id)
  m.list = m.list.filter((x) => x.owner !== p.id)
  if (m.now?.owner === p.id) next(m)
  p.blocked = true
}
function person(m, s, uid) {
  let p = m.people.find((x) => x.sid === s || (uid && x.uid === uid))
  if (!p) {
    p = { id: id(), sid: s, uid, num: ++S.seq }
    m.people.push(p)
  }
  return p
}
function addUser(b) {
  const phone = clean(b.phone)
      .replace(/\D/g, '')
      .replace(/^1(?=\d{10}$)/, ''),
    email = b.email?.trim().toLowerCase() || ''
  check(/^\d{10}$/.test(phone), 'Enter a ten-digit phone')
  check(
    !S.users.some((x) => x.phone === phone || (email && email === x.email)),
    'Account already exists',
  )
  const u = {
    id: id(),
    name: clean(b.name),
    phone,
    email,
    lists: {},
    fixed: {},
    addresses: [],
    cards: [],
    inbox: [],
    notes: '',
  }
  S.users.push(u)
  return u
}
function visible(u, driver) {
  if (!u) return null
  const {
    password,
    notes,
    fixed,
    code,
    emailCode,
    invite,
    inviteUntil,
    expires,
    ...safe
  } = u
  return driver ? { ...safe, notes, fixed } : safe
}
const sessions = () => S.sessions
function view(sid) {
  const s = sessions()[sid] || {},
    d = s.driver,
    u = rider(s.uid),
    m = S.music
  const p = m.people.find((x) => x.sid === sid || (s.uid && x.uid === s.uid))
  const joined = !!(p && !p.blocked)
  return {
    driver: d,
    me: visible(u),
    service: S.service,
    number: p?.num,
    blocked: p?.blocked,
    joined,
    owner: p?.id,
    music:
      joined || d
        ? {
            epoch: m.epoch,
            now: m.now,
            paused: m.paused,
            queue: m.queue,
            list: m.list.length,
            disabled: m.disabled,
            people: d
              ? m.people
                  .filter((x) => !x.blocked)
                  .map(({ id, num }) => ({ id, num }))
              : [],
          }
        : null,
    rides: S.rides
      .filter((r) => d || (u && r.uid === u.id))
      .map((r) => {
        const { rates, location, locTime, override, ...rest } = r
        return d
          ? r
          : {
              ...rest,
              ...(['enroute', 'arrived', 'riding'].includes(r.status)
                ? { location, locTime }
                : {}),
            }
      }),
    ...(d
      ? {
          users: S.users.map((u) => visible(u, true)),
          blocks: S.blocks,
          rates: S.rates,
          service: S.service,
        }
      : {}),
    maps: apple.maps,
    apple: apple.music,
    tipURL: process.env.TIP_URL || '',
    now: Date.now(),
  }
}
async function handle(req, res) {
  const b = req.body,
    a = b.action,
    now = Date.now()
  let sid = req.headers.cookie?.match(/(?:^|; )zy=([a-f0-9]{40})/)?.[1]
  if (!sessions()[sid] || sessions()[sid].expires < now) sid = id()
  let s = (sessions()[sid] ??= { expires: now + 7 * 24 * hour })
  const login = (details) => {
    delete sessions()[sid]
    sid = id()
    s = sessions()[sid] = { expires: now + 7 * 24 * hour, ...details }
  }
  const d = s.driver,
    u = rider(s.uid),
    m = S.music
  let out = {}
  tick(now)
  if (a === 'driver') {
    check(String(b.pin) === pin, 'Incorrect driver PIN')
    login({ driver: true })
  } else if (a === 'logout') {
    login({})
  } else if (a === 'register' || a === 'otp') {
    let user
    if (a === 'register') {
      check(
        /\S+@\S+\.\S+/.test(b.email) &&
          clean(b.name).includes(' ') &&
          clean(b.password).length >= 8,
        'First and last name, email and 8+ character password required',
      )
      user = addUser(b)
      user.password = hash(b.password, user.id)
    } else {
      user = S.users.find((x) => x.phone === b.phone && x.verified)
      check(user, 'Account not verified')
    }
    user.code = String(crypto.randomInt(100000, 999999))
    user.expires = now + 10 * minute
    if (!user.verified)
      user.emailCode = String(crypto.randomInt(100000, 999999))
    out = { demoCode: user.code, demoEmail: user.emailCode, uid: user.id }
  } else if (a === 'verify') {
    const x = rider(b.uid)
    check(
      x?.code &&
        x.expires > now &&
        b.code === x.code &&
        (x.verified || b.emailCode === x.emailCode),
      'Invalid or expired codes',
    )
    x.verified = true
    delete x.code
    delete x.emailCode
    login({ uid: x.id })
  } else if (a === 'login') {
    const x = S.users.find((x) => x.email === b.email.toLowerCase())
    check(
      x?.verified && hash(clean(b.password), x.id) === x.password,
      'Check sign-in details',
    )
    login({ uid: x.id })
  } else if (a === 'invite') {
    const x = S.users.find(
      (x) => x.invite && x.invite === b.token && x.inviteUntil > now,
    )
    check(x, 'Link expired')
    delete x.invite
    login({ uid: x.id, guest: true })
  } else if (a === 'upgrade') {
    check(
      s.guest &&
        u &&
        !u.verified &&
        clean(b.name).includes(' ') &&
        clean(b.password).length >= 8,
      'Enter full name and 8+ character password',
    )
    check(
      /\S+@\S+\.\S+/.test(b.email) &&
        !S.users.some((x) => x !== u && x.email === b.email.toLowerCase()),
      'Check email',
    )
    u.email = b.email.toLowerCase()
    u.name = b.name
    u.password = hash(b.password, u.id)
    u.code = String(crypto.randomInt(100000, 999999))
    u.emailCode = String(crypto.randomInt(100000, 999999))
    u.expires = now + 10 * minute
    out = { demoCode: u.code, demoEmail: u.emailCode, uid: u.id }
  } else if (a === 'profile') {
    check(u)
    if (b.address) u.addresses.push(clean(b.address))
    if (b.card) {
      check(['Approved • 4242', 'Declined • 0002'].includes(b.card))
      u.cards = [b.card, ...u.cards.filter((x) => x !== b.card)]
      for (const r of S.rides)
        if (r.uid === u.id && !r.card && live(r)) r.card = b.card
    }
    if (b.list) {
      const l = clean(b.list, 60)
      check(!Object.hasOwn(Object.prototype, l))
      u.lists[l] ??= []
      if (b.song) {
        check(catalog.has(b.song))
        u.lists[l].push(catalog.get(b.song))
      }
      if (b.index != null) u.lists[l].splice(b.index, 1)
      if (b.favorite) u.favorite = l
    }
  } else if (a === 'search') {
    check(u || d || m.people.some((p) => p.sid === sid && !p.blocked))
    out.songs = await search(
      b.term?.trim() ? clean(b.term, 100) : apple.music ? 'music' : '',
    )
  } else if (a === 'join') {
    check(S.service, 'Driver service is offline')
    check(!person(m, sid, u?.id).blocked, 'Disconnected for this ride')
  } else if (a === 'music') {
    check(b.epoch === m.epoch, 'Session ended')
    const p = m.people.find((x) => x.sid === sid || (u && x.uid === u.id))
    check(
      d || (S.service && p && !p.blocked && !m.disabled),
      'Controls unavailable',
    )
    const op = b.op
    if (op === 'add') {
      const song = catalog.get(b.song)
      check(song)
      const t = {
        ...song,
        qid: id(),
        owner: p?.id || 'driver',
        num: p?.num || 'Driver',
      }
      if (!m.now) m.now = t
      else m.queue.push(t)
    } else if (['pause', 'skip', 'finished'].includes(op)) {
      check(
        m.now && b.qid === m.now.qid && (d || p.id === m.now.owner),
        'Only your own songs',
      )
      if (op === 'pause') m.paused = !m.paused
      else next(m)
    } else if (op === 'remove' || op === 'up') {
      const i = m.queue.findIndex((t) => t.qid === b.qid)
      check(i >= 0 && (d || (op === 'remove' && p.id === m.queue[i].owner)))
      const [t] = m.queue.splice(i, 1)
      if (op === 'up') m.queue.splice(Math.max(0, i - 1), 0, t)
    } else {
      check(d)
      if (op === 'kick')
        remove(
          m,
          m.people.find((x) => x.id === b.person),
        )
      if (op === 'disable') m.disabled = !m.disabled
      if (op === 'end' || op === 'service') {
        check(
          !S.rides.some((r) => r.status === 'riding'),
          'Finish private ride first',
        )
        reset()
        if (op === 'service') S.service = !S.service
      }
    }
  } else if (a === 'admin') {
    check(d)
    if (b.op === 'create') {
      const x = addUser(b)
      x.invite = id()
      x.inviteUntil = now + 24 * hour
      out.link = '/#invite=' + x.invite
    }
    if (b.op === 'blockTime') {
      const from = parse(b.from),
        to = parse(b.to)
      check(to > from)
      S.blocks.push({ id: id(), from, to })
    }
    if (b.op === 'unblockTime') S.blocks = S.blocks.filter((x) => x.id !== b.id)
    if (b.op === 'rates') {
      check(b.rates.length === 7)
      S.rates = b.rates.map(money)
    }
    const x = rider(b.uid)
    if (b.op === 'note') x.notes = String(b.notes).slice(0, 3000)
    if (b.op === 'fixed')
      x.fixed[key(clean(b.from), clean(b.to))] = money(b.price)
    if (b.op === 'block') {
      x.blocked = !x.blocked
      if (x.blocked)
        for (const r of S.rides.filter(
          (r) => r.uid === x.id && live(r) && r.status !== 'riding',
        ))
          close(r, 'canceled', 0, 'Ride canceled by driver')
    }
  } else if (a === 'quote' || a === 'book') {
    const x = d ? rider(b.uid) : u
    check(x && !x.blocked && (d || x.verified), 'Select an eligible customer')
    const times = [...new Set(b.times.map(parse))].sort((a, b) => a - b)
    check(times.length && times.length <= 1202, 'Check dates')
    const q = await quote(x, b),
      series = id(),
      batch = []
    const back = b.returnTime
      ? await quote(x, {
          ...b,
          from: q.to,
          to: q.from,
          stops: [...q.stops].reverse(),
        })
      : null
    const cash = b.method === 'cash'
    check(
      !cash || (!back && times.length === 1 && !q.stops.length),
      'Card required',
    )
    const make = async (q, time) => {
      validateTime(time, now, d)
      const r = {
        ...q,
        time,
        series,
        id: id(),
        uid: x.id,
        name: x.name,
        passengers: number(b.passengers, 1, 4),
        method: cash ? 'cash' : 'card',
        card: b.card || x.cards[0],
        list: b.list || '',
        rates: S.rates,
        status: 'pending',
        messages: [],
        ledger: [],
        alerts: [],
        extra: 0,
        byDriver: !!d,
        override: !!(d && b.override),
      }
      check(Number.isInteger(r.passengers))
      if (await conflict(r, [], batch))
        check(
          d && b.override,
          'Conflict at ' + day(time) + ' including travel and buffer',
        )
      batch.push(r)
    }
    for (const time of times) {
      await make(q, time)
      if (back) {
        const ret = parse(day(time) + 'T' + b.returnTime)
        check(ret > time, 'Return pickup must follow outbound pickup')
        await make(back, ret)
      }
    }
    batch.sort((a, b) => a.time - b.time)
    out.quote = batch.map(({ time, base, tip }) => ({ time, base, tip }))
    if (a === 'book') {
      check(
        d || x.cards.includes(batch[0].card),
        'Add a card, including for cash reservations',
      )
      check(d || b.agree, 'Accept booking terms')
      check(
        JSON.stringify(b.quoted) === JSON.stringify(out.quote),
        'Get a fresh estimate',
      )
      for (const z of batch) z.agreedAt = b.agree ? now : null
      S.rides.push(...batch)
      note(x, 'Request received. Awaiting driver approval.')
    }
  } else if (a === 'ride') {
    const r = S.rides.find((x) => x.id === b.id)
    check(r && (d || r.uid === u?.id), 'Ride unavailable')
    const x = rider(r.uid),
      op = b.op
    const group = (b.series ? all(r.series) : [r]).filter(
      (z) => live(z) && z.status !== 'riding',
    )
    const message = (msg) => r.messages.push({ at: now, driver: !!d, msg })
    if (op === 'message') {
      message(clean(b.msg, 1000))
      if (d) note(x, b.msg)
    } else if (op === 'cancel') {
      check(group.length)
      for (const z of group) {
        const net = z.ledger.reduce((a, l) => a + l.cents, 0)
        const amount = d
          ? net - (b.full ? net : Math.min(net, money(b.refund || 0)))
          : z.status === 'pending' || (!z.arrived && now > z.time + 5 * minute)
            ? 0
            : cancelFee(z, now)
        close(z, 'canceled', amount, d ? clean(b.reason) : 'Canceled by rider')
      }
    } else if (op === 'move') {
      const reason = clean(b.reason, 500)
      let changed = 0,
        skipped = 0
      for (const z of group) {
        const time = parse(
          (b.date && !b.series ? b.date : day(z.time)) + 'T' + b.time,
        )
        const different = day(time) !== day(z.time)
        if (
          !['approved', 'pending'].includes(z.status) ||
          time < now + 20 * minute ||
          (different && z.time - now < 24 * hour) ||
          (await conflict({ ...z, time }))
        ) {
          skipped++
          continue
        }
        validateTime(time, now, d)
        if (different) z.status = 'pending'
        if (z.atStart && day(z.time) !== day(time)) z.atStart = false
        z.time = time
        z.messages.push({
          at: now,
          msg: 'Time change • ' + reason,
          driver: !!d,
        })
        changed++
      }
      out.notice = changed + ' updated, ' + skipped + ' unchanged'
    } else if (op === 'retry') {
      check(!r.paid && live(r) && x.cards.includes(b.card))
      r.card = b.card
      if (r.failed) charge(r)
    } else if (op === 'destination' || op === 'preview') {
      check(r.status === 'riding' && r.location, 'Waiting for driver location')
      const seg = await route(r.location, clean(b.to), b.miles)
      const base =
        fare((r.traveled || 0) + seg.miles, r.rates) +
        500 * Math.max(0, r.stops.length - 1)
      const change = {
        to: b.to,
        base,
        conflict: await conflict({
          ...r,
          to: b.to,
          time: now,
          duration: seg.mins,
        }),
      }
      if (op === 'destination') {
        check(b.base === base, 'Refresh revised fare')
        r.change = change
      }
      out.change = change
    } else {
      check(d, 'Driver only')
      if (op === 'accept' || op === 'decline') {
        const list = group
          .filter((z) => z.status === 'pending')
          .sort((a, b) => a.time - b.time)
        check(list.length, 'No pending requests')
        if (op === 'accept')
          check(
            list.every((z) => x.cards.includes(z.card)),
            'Customer must first select a test card via their guest link or account',
          )
        for (const [i, z] of list.entries()) {
          if (op === 'decline') {
            close(z, 'declined', 0, 'Request declined')
            continue
          }
          check(
            !(await conflict(z)) || b.override || z.override,
            'Schedule conflict. Use override to approve.',
          )
          z.status = 'approved'
          z.atStart = i > 0 && day(z.time) === day(now)
          if (i === 0 && z.method === 'card') charge(z)
          note(
            x,
            'Approved for ' +
              new Date(z.time).toLocaleString('en-US', {
                timeZone: 'America/Chicago',
              }),
          )
        }
        if (op === 'accept')
          for (const z of S.rides.filter((y) => y.status === 'pending'))
            if (await conflict(z)) close(z, 'declined', 0, 'Time unavailable')
      } else if (op === 'price' && r.status === 'pending') {
        r.base = money(b.price)
        note(x, 'Revised fare $' + (r.base / 100).toFixed(2))
      } else if (op === 'go' && r.status === 'approved') {
        check(
          !S.rides.some((z) =>
            ['enroute', 'arrived', 'riding'].includes(z.status),
          ),
          'Finish active ride first',
        )
        r.status = 'enroute'
        note(x, 'Your driver is on the way.')
      } else if (
        op === 'gps' &&
        ['enroute', 'arrived', 'riding'].includes(r.status)
      ) {
        const loc = [number(b.lat, -90, 90), number(b.lng, -180, 180)]
        if (r.status === 'riding' && r.location) {
          const [a, c] = r.location.split(',').map(Number)
          const dist =
            Math.hypot(
              loc[0] - a,
              (loc[1] - c) * Math.cos((a * Math.PI) / 180),
            ) * 69
          if (dist > 0.012 && dist < 3) r.traveled = (r.traveled || 0) + dist
        }
        r.location = loc.join(',')
        r.locTime = now
        if (apple.maps && (!r.etaChecked || now - r.etaChecked > 60000)) {
          const target =
            r.status === 'riding' ? r.stops[r.visits || 0] || r.to : r.from
          try {
            r.eta = now + (await route(r.location, target)).mins * minute
            r.etaChecked = now
          } catch {
            delete r.eta
          }
        }
      } else if (op === 'arrive' && r.status === 'enroute') {
        r.status = 'arrived'
        r.arrived = now
        r.clock = Math.max(now, r.time)
        note(x, 'Your driver has arrived.')
      } else if (op === 'noShow' && r.status === 'arrived') {
        check(now >= r.clock + 15 * minute, 'Wait 15 minutes')
        close(r, 'no-show', noShow(r), 'No-show')
      } else if (op === 'start' && r.status === 'arrived') {
        if (r.method === 'cash') {
          check(b.cash, 'Record cash before departure')
          log(r, 'Cash', r.base + (b.cashTip ? r.tip : 0))
          r.paid = true
        } else charge(r)
        if (r.paid) {
          r.status = 'riding'
          r.started = now
          r.pickupWait = wait(now - r.clock)
          S.service = true
          reset()
          const p = person(S.music, null, x.id)
          S.music.list = (x.lists[r.list || x.favorite] || []).map((t) => ({
            ...t,
            qid: id(),
            owner: p.id,
            num: p.num,
          }))
          next(S.music)
          S.music.privateId = r.id
        } else out.notice = 'Payment failed. Ride cannot start.'
      } else if (op === 'stop' && r.status === 'riding') {
        if (!r.stopped) {
          check((r.visits || 0) < r.stops.length, 'No remaining stops')
          r.stopped = now
        } else {
          r.extra += stop(now - r.stopped)
          r.visits = (r.visits || 0) + 1
          delete r.stopped
        }
      } else if (op === 'revision' && r.change && r.status === 'riding') {
        if (b.accept) {
          r.to = r.change.to
          r.base = r.change.base
        }
        delete r.change
        note(x, b.accept ? 'Destination approved' : 'Destination declined')
      } else if (op === 'end' && r.status === 'riding') {
        check(!r.stopped, 'Resume first')
        r.tolls = money(b.tolls || 0)
        if (b.cash && r.method === 'cash') log(r, 'Cash tolls', r.tolls)
        close(r, 'completed', total(r), 'Ride complete')
        reset()
      } else if (op === 'refund') {
        const amount = money(b.amount)
        check(
          amount <= r.ledger.reduce((n, e) => n + e.cents, 0),
          'Above collected amount',
        )
        log(r, 'Manual refund', -amount)
        if (r.final != null) r.final -= amount
        if (r.receipt) r.receipt = receipt(r)
        note(x, 'Refund recorded $' + (amount / 100).toFixed(2))
      } else throw Error('This action is no longer available')
    }
  } else check(a === 'state')
  res.cookie('zy', sid, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: 7 * 24 * hour,
  })
  return { ...view(sid), ...out }
}
app.use(
  require('helmet')({
    contentSecurityPolicy: {
      directives: { 'upgrade-insecure-requests': null },
    },
    strictTransportSecurity: false,
  }),
  express.json({ limit: '128kb' }),
)
app.use(express.static('web'))
const lan = process.env.TEST_LAN === 'yes'
const localIP = Object.values(require('os').networkInterfaces())
  .flat()
  .find(
    (x) =>
      x.family === 'IPv4' &&
      !x.internal &&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address),
  )?.address
app.get('/qr.png', async (req, res) =>
  res
    .type('png')
    .send(
      await qr.toBuffer(
        'http://' +
          (lan && localIP ? localIP + ':' + port : req.get('host')) +
          '/#join',
        { width: 400 },
      ),
    ),
)
let chain = Promise.resolve()
app.post(
  '/api',
  require('express-rate-limit').rateLimit({ windowMs: 60000, limit: 240 }),
  require('express-rate-limit').rateLimit({
    windowMs: 60000,
    limit: 10,
    skip: (req) =>
      !['login', 'driver', 'otp', 'verify'].includes(req.body?.action),
  }),
  (req, res) => {
    if (
      !req.is('application/json') ||
      (req.headers.origin &&
        req.headers.origin !== 'http://' + req.get('host') &&
        req.headers.origin !== 'https://' + req.get('host'))
    )
      return res.sendStatus(403)
    chain = chain.then(async () => {
      const snapshot = structuredClone(S)
      try {
        const result = await handle(req, res)
        if (
          req.body.action !== 'state' ||
          Object.keys(snapshot.sessions).length !==
            Object.keys(S.sessions).length
        )
          save()
        res.set('Cache-Control', 'no-store').json(result)
      } catch (e) {
        S = snapshot
        res.status(400).json({ error: e.message })
      }
    })
  },
)
setInterval(() => {
  chain = chain.then(() => {
    tick(Date.now())
    save()
  })
}, 15000).unref()
const port = process.env.PORT || 4317
app.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
  fs.writeFileSync(data + '/driver-pin.txt', pin)
  console.log(
    'Rider http://127.0.0.1:' +
      port +
      '   Driver http://127.0.0.1:' +
      port +
      '/#driver   PIN ' +
      pin,
  )
  if (lan)
    console.log(
      'Trusted Wi-Fi preview only: http://' + localIP + ':' + port + '/#join',
    )
})
