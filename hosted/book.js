const sheet = $('book'),
  tripList = $('trips')
const usd = (c) => '$' + (c / 100).toFixed(2)
const when = (m) =>
  new Date(m).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
function central(raw) {
  const dt = Date.parse(raw + 'Z')
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  })
  for (const offset of [5, 6]) {
    const n = dt + offset * 3600000
    if (f.format(n) === raw.slice(11)) return n
  }
  throw Error('Choose a valid Central time.')
}
async function rideCall(op, data = {}) {
  const res = await fetch('/api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Rider': id,
      ...(key ? { 'X-Driver-Key': key } : {}),
    },
    body: JSON.stringify({ ...data, op }),
  })
  const j = await res.json()
  if (!res.ok) throw Error(j.error)
  if (j.trips) renderTrips(j.trips)
  return j
}
function renderTrips(trips) {
  const target = {
    approved: 'on the way',
    'on the way': 'arrived',
    arrived: 'riding',
    riding: 'completed',
  }
  tripList.innerHTML = trips.length
    ? trips
        .map(
          (
            t,
          ) => `<article class="card"><small>${esc(t.status)} · ${t.paid ? 'Paid' : 'Unpaid'}</small><h3>${when(t.time)} CT</h3><p>${esc(t.name)} · ${t.count} passenger(s)<br>${[t.from, ...t.stops, t.to].map(esc).join(' → ')}</p><p>${usd(t.fare)} fare + ${usd(t.tip)} tip</p>${admin ? `<a href="tel:${t.phone}">${t.phone}</a>` : ''}
 <div class="row">${admin && t.status === 'pending' ? act('Approve', t.id, 'approved') + act('Decline', t.id, 'declined') : ''}
 ${admin && target[t.status] ? act(t.status === 'arrived' ? 'Start ride' : target[t.status], t.id, target[t.status]) : ''}
 ${admin && t.status === 'charging' ? act('Check charge', t.id, 'approved') : ''}
 ${t.refunded ? '<p>Refund ' + usd(t.refunded) + ' · ' + esc(t.refundStatus) + '</p>' : ''}
 ${['pending', 'approved'].includes(t.status) ? act('Cancel', t.id, 'cancel') : ''}${act('Message', t.id, 'message')}</div>
 ${t.messages.map((m) => `<p>${m.driver ? 'Brent' : 'Rider'} · ${esc(m.text)}</p>`).join('')}</article>`,
        )
        .join('')
    : '<p>No requests yet on this device.</p>'
}
function act(label, trip, action) {
  return `<button data-trip="${trip}" data-action="${action}">${label}</button>`
}
tripList.onclick = async (e) => {
  const { trip, action } = e.target.dataset
  if (!trip) return
  try {
    if (action === 'message') {
      const text = prompt('Message')
      if (text) await rideCall('message', { trip, text })
      return
    }
    if (action === 'cancel' && !confirm(admin ? 'Cancel and refund any payment?' : 'Cancel this request? Within 24 hours of pickup the full approved fare is retained.')) return
    if (
      action === 'approved' &&
      !confirm(
        'Approve this ride and charge the displayed fare and tip to the saved card?',
      )
    )
      return
    await rideCall(action === 'cancel' ? 'cancel' : 'status', {
      trip,
      status: action,
      received: action === 'riding',
    })
  } catch (e) {
    alert(e.message)
  }
}
$('schedule').onclick = () => {
  sheet.showModal()
  sheet.scrollTop = 0
}
$('close').onclick = () => sheet.close()
$('showTrips').onclick = async () => {
  try {
    await rideCall('trips')
    tripList.scrollIntoView()
  } catch (e) {
    alert(e.message)
  }
}
let amount
const form = $('booking')
form.oninput = (e) => {
  if (e?.target?.id === 'authorize') return
  $('consent').hidden = true
  $('authorize').checked = false
  $('submit').disabled = false
  amount = undefined
  $('quote').textContent = ''
  $('submit').textContent = 'Get fare'
}
form.onsubmit = async (e) => {
  e.preventDefault()
  const b = Object.fromEntries(new FormData(form))
  const submit = $('submit')
  submit.disabled = true
  try {
    b.time = central(b.pickup)
    b.stops = b.stops
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    if (amount === undefined) {
      submit.textContent = 'Checking route…'
      const q = await rideCall('estimate', b)
      amount = q.fare + q.tip
      $('quote').textContent =
        'Fare ' +
        usd(q.fare) +
        ' + tip ' +
        usd(q.tip) +
        ' = ' +
        usd(amount) +
        ' · ' +
        q.minutes +
        ' min estimated. Waiting and tolls extra.'
      $('consent').hidden = false
      submit.textContent = 'Continue to Stripe'
    } else {
      if (!$('authorize').checked) {
        alert('Review the authorization and check the box before continuing.')
        return
      }
      const response = await rideCall('request', {
        ...b,
        total: amount,
        authorize: true,
      })
      location.assign(response.url)
    }
  } catch (e) {
    $('quote').textContent = e.message
    amount = undefined
    submit.textContent = 'Get fare'
  } finally {
    submit.disabled = false
  }
}
if (admin) {
  $('schedule').hidden = true
  $('showTrips').textContent = 'Ride requests'
}
if (location.pathname === '/book') sheet.showModal()
const confirmation = new URLSearchParams(location.search).get('confirmed')
if (new URLSearchParams(location.search).has('canceled')) {
  $('error').textContent = 'Card setup canceled. No ride was submitted or charged.'
  history.replaceState(null, '', '/')
}
if (confirmation) {
  rideCall('confirm', { trip: confirmation })
    .then(() => {
      history.replaceState(null, '', '/')
      $('error').textContent =
        'Request received. Check My ride requests for approval and payment status.'
      tripList.scrollIntoView()
    })
    .catch((e) => {
      $('error').textContent = e.message
    })
}
