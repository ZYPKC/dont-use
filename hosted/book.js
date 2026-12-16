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
let displayed = []
function renderTrips(trips) {
  displayed = trips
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
          ) => `<article class="card"><small>${esc(t.status)} · ${t.cash ? (t.paid ? 'Cash logged' : 'Cash due') : t.paid ? 'Paid' : t.deferred ? 'Due on pickup day' : 'Unpaid'}</small><h3>${when(t.time)} CT</h3><p>${esc(t.name)} · ${t.count} passenger(s)<br>${[t.from, ...t.stops, t.to].map(esc).join(' → ')}</p><p>${usd(t.fare)} fare + ${usd(t.tip)} tip</p>${admin ? `<a href="tel:${t.phone}">${t.phone}</a>` : ''}
 <div class="row">${admin && t.status === 'pending' ? act(t.cash ? 'Approve cash' : t.series ? 'Approve series' : 'Approve and charge', t.id, 'approved') + act('Decline', t.id, 'declined') : ''}
 ${admin ? act('Standing fare', t.id, 'rate') : ''}
 ${admin && t.status === 'arrived' && t.cash && !t.paid ? act('Record cash', t.id, 'cash') : ''}
 ${!admin && ['pending', 'approved'].includes(t.status) ? act('Change pickup time', t.id, 'move') : ''}
 ${!admin && ['on the way', 'arrived', 'riding'].includes(t.status) ? act('Locate Brent', t.id, 'gps') : ''}
 ${admin && target[t.status] ? act(t.status === 'arrived' ? 'Start ride' : target[t.status], t.id, target[t.status]) : ''}
 ${admin && t.status === 'charging' ? act('Check charge', t.id, 'approved') : ''}
 ${admin && t.paid && !t.cashReceived && (t.captured ?? t.fare + t.tip) > (t.refunded || 0) ? act('Refund card', t.id, 'refund') : ''}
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
    const t = displayed.find((x) => x.id === trip)
    if (action === 'gps') {
      const { point } = await rideCall('gps', { trip })
      if (!point) return alert('Waiting for a recent driver location.')
      location.assign(
        'https://maps.apple.com/?ll=' +
          point.lat +
          ',' +
          point.lon +
          '&q=Brent',
      )
      return
    }
    if (action === 'refund') {
      const base = t.refunded || 0
      const remaining = (t.captured ?? t.fare + t.tip) - base
      const dollars = t.refundRequest
        ? String(t.refundRequest.cents / 100)
        : prompt(
            'Refund amount in dollars · ' + usd(remaining) + ' available',
            (remaining / 100).toFixed(2),
          )
      if (dollars === null) return
      const cents = Math.round(Number(dollars) * 100)
      if (!/^\d+(\.\d{1,2})?$/.test(dollars) || cents < 1 || cents > remaining)
        return alert('Check the refund amount.')
      if (
        confirm(
          'Refund ' +
            usd(cents) +
            ' to the original card for ' +
            t.name +
            '? This keeps the ride on your schedule.',
        )
      )
        await rideCall('refund', { trip, cents, base })
      return
    }
    if (action === 'cash') {
      if (confirm('Record ' + usd(t.fare + t.tip) + ' received in cash?'))
        await rideCall('cash', { trip })
      return
    }
    if (action === 'rate') {
      const v = prompt(
        'Future two-way price for this rider and address pair in dollars. Enter 0 to reset.',
      )
      if (v && v.trim()) {
        await rideCall('rate', { trip, cents: Math.round(Number(v) * 100) })
        alert('Standing fare saved.')
      }
      return
    }
    if (action === 'move') {
      const clock = prompt('New pickup time in Central time, HH:MM (24-hour)')
      if (!clock) return
      const text = prompt('Reason for time change')
      if (!text) return
      const date = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/Chicago',
      }).format(t.time)
      await rideCall('move', { trip, text, time: central(date + 'T' + clock) })
      return
    }
    if (action === 'message') {
      const text = prompt('Message')
      if (text) await rideCall('message', { trip, text })
      return
    }
    if (
      action === 'cancel' &&
      !confirm(
        admin
          ? 'Cancel and refund any payment?'
          : 'Cancel this request? Within 24 hours of pickup the full approved fare is retained.',
      )
    )
      return
    if (
      action === 'approved' &&
      !confirm(
        t.cash
          ? 'Approve cash payment at pickup?'
          : t.series
            ? 'Approve this series and charge the first ride now? Remaining rides are charged on pickup day.'
            : 'Approve and charge ' + usd(t.fare + t.tip) + '?',
      )
    )
      return
    await rideCall(action === 'cancel' ? 'cancel' : 'status', {
      trip,
      status: action,
      received: action === 'riding',
    })
    if (action === 'completed' && s.service) await send('end')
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
let amount,
  revision = 0
const form = $('booking')
const centralInput = (n) =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(n)
    .replace(' ', 'T')
const nextSlot = () => Math.ceil((Date.now() + 1500000) / 300000) * 300000
form.elements.pickup.value = centralInput(nextSlot())
$('editTime').onclick = () => {
  form.elements.pickup.scrollIntoView({ block: 'center' })
  form.elements.pickup.focus()
}
$('useTime').onclick = () => {
  form.elements.pickup.value = centralInput(nextSlot())
  form.oninput()
  form.requestSubmit()
}
$('editRide').onclick = () => {
  if ($('submit').disabled) return
  form.oninput()
  sheet.scrollTop = 0
}
form.oninput = (e) => {
  if (e?.target?.closest('#consent')) return
  sheet.classList.remove('checkingOut')
  $('routePanel').hidden = true
  $('customLabel').hidden = form.elements.tip.value !== 'custom'
  $('checkoutError').textContent = ''
  setupAttempt = null
  $('walletButtons').hidden = true
  revision++
  $('timeHelp').hidden = true

  $('submit').hidden = false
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
    b.stops = new FormData(form).getAll('stop')
    b.extra = repeatDates(b)
    b.songs = b.play ? (riderProfile?.songs || []).map((s) => s.id) : []
    if (admin) {
      const q = await rideCall('estimate', b)
      const link =
        'https://zypkc.com/book#' +
        encodeURIComponent(
          JSON.stringify({
            from: b.from,
            to: b.to,
            stops: b.stops,
            pickup: b.pickup,
            count: b.count,
          }),
        )
      $('quote').textContent = 'Fare ' + usd(q.fare)
      prompt(
        'Copy this private route link for your rider to review and book.',
        link,
      )
      return
    }
    if (
      !b.name.trim().includes(' ') ||
      !/^1?\d{10}$/.test(b.phone.replace(/\D/g, ''))
    )
      throw Error('Enter your first and last name and 10-digit phone number.')
    if (amount === undefined) {
      submit.textContent = 'Checking route…'
      const captured = revision
      const q = await rideCall('estimate', b)
      if (captured !== revision) return
      amount = q.total
      $('quote').textContent = ''
      sheet.classList.toggle('checkingOut', !q.tooSoon)
      showRoute(q, captured)
      if (q.tooSoon) {
        amount = undefined
        $('timeHelp').hidden = false
        $('timeWarning').textContent =
          'You can see the fare now. Pickup must be at least 20 minutes away. The earliest time you can request is ' +
          when(q.earliest) +
          ' CT.'
        $('useTime').textContent = 'Check ' + when(nextSlot()) + ' CT'
        submit.hidden = true
        $('timeHelp').scrollIntoView({ block: 'center' })
        return
      }
      $('authorization').textContent =
        b.payment === 'cash'
          ? 'I authorize a saved backup card for late cancellation. I’ll pay cash at pickup.'
          : q.legs.length > 1
            ? 'Save my card and charge each ride as scheduled. The first charge is on approval, later charges at midnight Central on pickup day or on approval if later.'
            : 'Save my card and charge ' +
              usd(amount) +
              ' when Brent approves this ride.'
      $('consent').hidden = false
      sheet.scrollTop = 0
      submit.textContent = 'Request Ride'
      mountCard()
        .then(({ stripe }) => showWallet(stripe, b).catch(() => {}))
        .catch((e) => showProblem(e.message))
    } else {
      if (!$('authorize').checked) {
        showProblem('Check the authorization box to request this ride.')
        return
      }
      submit.textContent = 'Verifying card…'
      for (const el of form.querySelectorAll('input,select,textarea,button'))
        el.disabled = true
      try {
        await submitBooking(b)
      } catch (e) {
        showProblem(e.message)
      } finally {
        for (const el of form.querySelectorAll('input,select,textarea,button'))
          el.disabled = false
        submit.textContent = amount === undefined ? 'Get fare' : 'Request Ride'
      }
    }
  } catch (e) {
    sheet.classList.remove('checkingOut')
    $('quote').textContent = e.message
    $('quote').scrollIntoView({ block: 'center' })
    $('authorize').checked = false
    $('consent').hidden = true
    amount = undefined
    submit.textContent = 'Get fare'
  } finally {
    submit.disabled = false
  }
}
if (admin) {
  $('schedule').textContent = 'Prepare rider route'
  form.elements.weeks.closest('label').hidden = true
  sheet.querySelector('h2').textContent = 'Prepare rider route'
  sheet.querySelector('p').textContent =
    'Choose the route and copy a private booking link for your rider.'
  for (const name of [
    'name',
    'email',
    'phone',
    'payment',
    'weeks',
    'tip',
    'custom',
  ]) {
    const input = form.elements[name]
    input.required = false
    input.closest('label').hidden = true
  }
  $('addDate').hidden = true
  $('submit').textContent = 'Get fare and link'
  $('showTrips').textContent = 'Ride requests'
}
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    form.oninput()
  }
})
if (location.pathname === '/book') sheet.showModal()
const confirmation = new URLSearchParams(location.search).get('confirmed')
if (new URLSearchParams(location.search).has('canceled')) {
  rideCall('abandon', {
    trip: new URLSearchParams(location.search).get('canceled'),
  }).catch(() => {})
  $('error').textContent =
    'Card setup canceled. No ride was submitted or charged.'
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
const pickupReturn = new URLSearchParams(location.search).get('pickupPayment')
if (pickupReturn) {
  const message = document.createElement('p')
  message.className = 'card'
  message.textContent =
    pickupReturn === 'return'
      ? 'Thanks. Brent will verify your payment in the driver app.'
      : 'Card checkout closed. Check with Brent before trying again.'
  document.querySelector('main').prepend(message)
  history.replaceState(null, '', '/')
}
