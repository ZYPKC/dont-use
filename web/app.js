const $ = (q) => document.querySelector(q),
  app = $('#app'),
  dialog = $('#modal'),
  panel = $('#panel')
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const cash = (n) => '$' + (n / 100).toFixed(2),
  date = (n) =>
    new Date(n).toLocaleString('en-US', {
      timeZone: 'America/Chicago',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
const btn = (text, act, arg = '', style = '') =>
  `<button type="button" class="${style}" data-act="${act}" data-id="${esc(arg)}">${esc(text)}</button>`
const input = (label, name, type = 'text', value = '', attrs = 'required') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`
const select = (label, name, items) =>
  `<label>${label}<select name="${name}">${items.map((x) => `<option value="${esc(x[0])}">${esc(x[1])}</option>`).join('')}</select></label>`
const checkbox = (label, name) =>
  `<label><input type="checkbox" name="${name}">${label}</label>`
const form = (title, op, body, submit) =>
  `<h2>${title}</h2><form data-op="${op}">${body}<button>${submit}</button></form>`
let state = {},
  page = 'Home',
  chosen = '',
  list = '',
  adding = false,
  quote,
  toastTimer,
  last = '',
  busy = false
function notify(text) {
  const el = dialog.open ? $('#error') : $('#toast')
  if (!el) return
  el.textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.textContent = ''), 5500)
}
function modal(html) {
  panel.innerHTML = html + '<p class="error" id="error" role="alert"></p>'
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
async function api(action = 'state', args = {}) {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...args, action }),
  })
  if (!res.headers.get('content-type')?.includes('json'))
    throw Error('Server busy. Try again shortly.')
  const json = await res.json()
  if (!res.ok) throw Error(json.error)
  state = json
  play()
  return json
}
const ride = () => state.rides.find((x) => x.id === chosen),
  user = () => state.users.find((x) => x.id === chosen)
const doRide = (op, args = {}) => api('ride', { op, id: chosen, ...args })
const music = (op, args = {}) =>
  api('music', { epoch: state.music.epoch, op, ...args })
const art = `<svg viewBox="0 0 520 330" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><pattern id="streets" width="118" height="82" patternTransform="rotate(-24)" patternUnits="userSpaceOnUse"><path fill="none" stroke="#295748" stroke-width="4" d="M0 0H118V82H0ZM50 0V82M0 40H118"/></pattern></defs><rect width="100%" height="100%" fill="url(#streets)"/><path d="M455 -20Q245 70 400 195T288 380" stroke="#276757" fill="none" stroke-width="32"/><path d="M111 253L211 208Q228 199 218 179L190 117Q182 100 207 90L339 31" stroke="#d6fa76" stroke-width="6" fill="none" stroke-linecap="round"/><circle cx="111" cy="253" r="13" fill="#123e34" stroke="white" stroke-width="6"/><circle cx="339" cy="31" r="13" fill="#d6fa76" stroke="#124736" stroke-width="5"/><g transform="translate(235 170) rotate(-24)"><rect x="-44" y="-26" width="42" height="77" rx="12" fill="#102c26"/><rect x="-48" y="-31" width="39" height="75" rx="12" fill="#fff"/><path d="M-44 -10H-13L-17 0H-40ZM-40 19H-17L-14 29H-43Z" fill="#183d31"/></g></svg>`
function home() {
  const u = state.me
  return `<section class="hero">${art}<small>ZYPKC &nbsp; / &nbsp; Private rides</small><h1>${u ? 'Hi, ' + esc(u.name.split(' ')[0]) + '.' : 'Your ride.'}<br>Your soundtrack.</h1><p>Plan your next trip or pick a song from the back seat.</p><div class="row">${btn('Book a ride  →', u ? 'book' : 'register', '', 'lime')}${btn('In the car? Join', 'join', '', 'quiet')}</div></section>
 <div class="grid"><section class="card"><small>On the calendar</small><h2>${u ? 'Your next pickup' : 'Plan ahead'}</h2>${
   state.rides
     .filter(
       (r) => r.time > Date.now() && ['pending', 'approved'].includes(r.status),
     )
     .sort((a, b) => a.time - b.time)
     .slice(0, 1)
     .map(rideCard)
     .join('') ||
   '<p>Book one way, round trip or a recurring schedule up to 600 days ahead.</p>'
 }${btn(u ? 'All rides' : 'Sign in', u ? 'page' : 'login', 'Rides', 'quiet')}</section>
 <section class="card player"><small>Passenger music</small><h2>Take the aux.</h2><p>Join without an account. Queue your favorite tracks and control your own requests.</p>${btn('Open music', 'join', '', 'lime')} ${tip()}</section></div>
 ${
   u
     ? '<section class="card"><h3>Updates</h3>' +
       u.inbox
         .slice(0, 10)
         .map(
           (x) =>
             `<p>${esc(x.msg)}<br><span class="muted">${date(x.at)}</span></p>`,
         )
         .join('') +
       '</section>'
     : ''
 }`
}
function tip() {
  return state.tipURL
    ? `<a class="btn quiet" href="${esc(state.tipURL)}">Tip your driver</a>`
    : btn('Tip your driver', 'tip', '', 'quiet')
}
function dashboard() {
  const open = state.rides.filter((r) => r.status === 'pending').length
  return `<section class="hero">${art}<small>Driver &nbsp; / &nbsp; ${state.service ? 'Online' : 'Offline'}</small><h1>${state.service ? 'Service active' : 'Ready to drive?'}</h1><p>${open} pending requests · ${state.music.people.length} passengers connected</p><div class="row">${btn(state.service ? 'End service' : 'Start service', 'service', '', 'lime')}${btn('New ride', 'book', '', 'quiet')}${state.service ? btn('End ride', 'endMusic', '', 'danger') : ''}</div></section>
 <div class="grid"><div>${player()}<section class="card"><h3>Passenger access</h3><img src="/qr.png" alt="Join this test server"><p class="muted">Local test only. For another browser here, open /#join. For phone testing use the Wi-Fi launcher. Do not print this preview code.</p>${state.music.people.map((p) => `<div class="row spread">Passenger ${p.num} ${btn('Disconnect', 'kick', p.id, 'danger')}</div>`).join('')}</section></div><div><div class="row spread"><h2>Dispatch</h2>${btn('View schedule', 'page', 'Rides', 'quiet')}</div>${cards(true)}</div></div>`
}
function player() {
  const m = state.music,
    t = m?.now,
    d = state.driver,
    can = d || !m?.disabled
  return `<section class="card player"><small>${d ? 'Driver controls' : state.joined ? 'Passenger ' + state.number : 'Passenger music'} &nbsp; / &nbsp; ${state.apple ? 'Apple Music' : 'Demo audio'}</small>
 <h2>${esc(t?.title || 'Nothing playing')}</h2><p>${esc(t?.artist || 'Choose a track to get started.')}</p>
 <div class="row">${t && can && (d || state.owner === t.owner) ? btn(m.paused ? 'Play' : 'Pause', 'pause', t.qid, 'lime') + btn('Skip', 'skip', t.qid, 'quiet') : ''}
 ${d ? btn(m.disabled ? 'Enable controls' : 'Disable controls', 'disable', '', 'quiet') : tip()}</div>
 ${m?.disabled ? '<p>Passenger controls paused</p>' : ''}
 ${!m ? btn('Join this ride', 'join', '', 'lime') : can ? btn('Search songs', 'search', '', 'lime') : ''}</section>
 ${m ? `<section class="card"><h3>Up next · ${m.queue.length}</h3>${m.queue.map((x) => `<div class="track"><b>${esc(x.title)}<br><span class="muted">Passenger ${x.num}</span></b>${d ? btn('↑', 'up', x.qid, 'quiet') : ''}${can && (d || x.owner === state.owner) ? btn('Remove', 'remove', x.qid, 'quiet') : ''}</div>`).join('') || '<p class="muted">The request queue is empty.</p>'}<p class="muted">${m.list} playlist songs remaining</p></section>` : ''}`
}
function rideCard(r) {
  return `<div class="card"><div class="row spread"><span class="pill">${esc(r.status)}${r.failed ? ' · Payment required' : ''}</span><b>${cash(r.final ?? r.base + r.tip)}</b></div><h3>${date(r.time)}</h3><p>${state.driver ? esc(r.name) + ' · ' : ''}${r.passengers} passenger(s) · ${r.method}</p><p>${esc(r.from)} → ${esc(r.to)}</p>${btn('Ride details', 'detail', r.id, 'quiet')} ${r.messages.length ? btn('Messages (' + r.messages.length + ')', 'chat', r.id, 'quiet') : ''}</div>`
}
function cards(short = false) {
  const rows = state.rides
    .filter(
      (r) =>
        !short ||
        ['riding', 'enroute', 'arrived', 'approved', 'pending'].includes(
          r.status,
        ),
    )
    .sort((a, b) => a.time - b.time)
  return (
    (short ? rows.slice(0, 6) : rows).map(rideCard).join('') ||
    '<p class="card">No rides here yet.</p>'
  )
}
function draw() {
  const d = state.driver,
    u = state.me
  const tabs = d
    ? ['Driver', 'Rides', 'Customers', 'Settings']
    : ['Home', 'Music', ...(u ? ['Rides', 'Account'] : [])]
  if (!tabs.includes(page)) page = tabs[0]
  $('#nav').innerHTML =
    tabs.map((t) => btn(t, 'page', t, t === page ? 'on' : '')).join('') +
    (!d && !u ? btn('Sign in', 'login') : '')
  app.innerHTML =
    page === 'Home'
      ? home()
      : page === 'Driver'
        ? dashboard()
        : page === 'Music'
          ? player() + (!u ? btn('Create an account', 'register') : '')
          : page === 'Rides'
            ? `<div class="row spread"><h2>Ride schedule</h2>${btn('New ride', 'book')}</div><div class="grid">${cards()}</div>`
            : page === 'Account'
              ? account()
              : page === 'Customers'
                ? `<div class="row spread"><h2>Customers</h2>${btn('New customer', 'create')}</div><div class="grid">${state.users.map((x) => `<div class="card"><h3>${esc(x.name)}</h3><p>${esc(x.phone)} ${x.blocked ? ' · Blocked' : ''}</p>${btn('Manage', 'customer', x.id)}</div>`).join('')}</div>`
                : settings()
  last = JSON.stringify([
    state.music,
    state.rides,
    state.service,
    state.users,
    state.me,
  ])
}
function account() {
  const u = state.me
  return `<h2>${esc(u.name)}</h2><p>${esc(u.email)} · ${esc(u.phone)}</p><div class="grid"><div class="card"><h3>Test payment methods</h3>${u.verified ? '' : btn('Finish account setup', 'upgrade')}<p>No real card information. Choose a simulation.</p>${u.cards.map((x, i) => `<p>${x} ${i ? btn('Make default', 'card', x, 'quiet') : ' · Default'}</p>`).join('')}<div class="row">${btn('Add approved card', 'card', 'Approved • 4242')}${btn('Add declined card', 'card', 'Declined • 0002', 'quiet')}</div></div><div class="card"><h3>Saved places</h3>${u.addresses.map((x) => `<p>${esc(x)}</p>`).join('')}${btn('Save address', 'address')}</div><div class="card"><h3>Playlists</h3>${Object.keys(
    u.lists,
  )
    .map(
      (l) =>
        `<p>${btn(l + (l === u.favorite ? ' ★' : ''), 'list', l, 'quiet')}</p>`,
    )
    .join(
      '',
    )}${btn('New playlist', 'newList')}</div></div>${btn('Sign out', 'logout', '', 'quiet')}`
}
function settings() {
  return `<div class="grid"><div class="card">${form('Mileage rates', 'rates', state.rates.map((n, i) => input(['0–10', '11–15', '16–20', '21–30', '31–40', '41–50', '51+'][i] + ' miles', 'rate' + i, 'number', (n / 100).toFixed(2), 'min="0" step=".01" required')).join(''), 'Save rates')}</div><div class="card">${form('Block time', 'blockTime', input('From', 'from', 'datetime-local') + input('Until', 'to', 'datetime-local'), 'Block period')}${state.blocks.map((b) => `<p>${date(b.from)} – ${date(b.to)} ${btn('Remove', 'unblockTime', b.id, 'quiet')}</p>`).join('')}<hr><h3>Recorded net payments</h3><p class="price">${cash(state.rides.flatMap((r) => r.ledger).reduce((n, x) => n + x.cents, 0))}</p><p>Includes test payments and cash entries.</p>${btn('Sign out', 'logout', '', 'quiet')}</div></div>`
}
function book() {
  quote = null
  const u = state.me,
    d = state.driver
  if (!d && !u.cards.length) {
    page = 'Account'
    draw()
    return notify('Add a test card first.')
  }
  modal(
    form(
      'Plan a ride',
      'quote',
      `<p>Central time · Requests need driver approval.</p>
 ${
   d
     ? select(
         'Customer',
         'uid',
         state.users.map((x) => [x.id, x.name]),
       )
     : ''
 }
 <datalist id="places">${u?.addresses.map((a) => `<option value="${esc(a)}">`).join('') || ''}</datalist>
 ${input('Pickup', 'from', 'text', '', 'list="places" required') + input('Destination', 'to', 'text', '', 'list="places" required')}
 <label>Stops, one per line<textarea name="stops"></textarea></label>
 ${state.maps ? '' : input('Test route miles · Apple Maps offline', 'miles', 'number', 8, 'min=".1" step=".01" required')}
 ${select(
   'Passengers',
   'passengers',
   [1, 2, 3, 4].map((x) => [x, x]),
 )}
 ${input('First pickup', 'first', 'datetime-local')}
 <details><summary>Repeat or add dates</summary>
 ${input('Repeat through', 'until', 'date', '', '')}
 <div class="days">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((x, i) => checkbox(x, 'd' + i)).join('')}</div>
 ${input('Repeat every N weeks', 'every', 'number', 1, 'min="1"')}
 <label>Additional pickups, one per line<textarea name="more" placeholder="2027-04-09 10:00"></textarea></label>
 ${input('Skip dates, comma-separated', 'skip', 'text', '', 'placeholder="2027-04-13"')}</details>
 ${input('Optional same-day return', 'returnTime', 'time', '', '')}
 ${select('Payment', 'method', [
   ['card', 'Card'],
   ['cash', 'Cash · single nonstop ride only'],
 ])}
 ${
   u
     ? select(
         'Card on file',
         'card',
         u.cards.map((c) => [c, c]),
       ) +
       select('Playlist', 'list', [
         ['', 'Use favorite'],
         ...Object.keys(u.lists).map((x) => [x, x]),
       ])
     : ''
 }
 ${select('Tip per leg', 'tip', [
   ['0', 'No tip'],
   ['15', '15%'],
   ['20', '20%'],
   ['25', '25%'],
   ['custom', 'Custom'],
 ])}
 ${input('Custom tip ($)', 'custom', 'number', 0, 'step=".01" min="0"')}
 ${d ? checkbox('Override schedule conflicts', 'override') : ''}
 <div id="estimate" class="info"></div>`,
      'Get estimate',
    ),
  )
}
function dates(b) {
  const [first, clock] = b.first.split('T'),
    out = [b.first],
    start = Date.parse(first)
  if (b.until)
    for (let i = 1; i <= 600; i++) {
      const dt = new Date(start + i * 86400000),
        day = dt.toISOString().slice(0, 10)
      if (day > b.until) break
      if (b['d' + dt.getUTCDay()] && Math.floor(i / 7) % Number(b.every) === 0)
        out.push(day + 'T' + clock)
    }
  return out
    .concat(
      b.more
        .split('\n')
        .map((x) => x.trim().replace(' ', 'T'))
        .filter(Boolean),
    )
    .filter(
      (x) =>
        !b.skip
          .split(',')
          .map((x) => x.trim())
          .includes(x.slice(0, 10)),
    )
}
