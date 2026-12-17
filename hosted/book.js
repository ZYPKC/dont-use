const sheet = $('book'),
  tripList = $('trips')
const usd = (c) =>
  (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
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
  if (res.status === 410 && j.removed && localStorage.riderId === id) {
    delete localStorage.riderId
    location.replace(isScan ? '/scan' : '/')
  }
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
          ) => `<article class="card"><small>${esc(t.status)} · ${t.refunded ? (t.refundStatus === 'pending' ? 'Refund pending' : t.refunded === (t.captured ?? t.fare + t.tip) ? 'Refunded' : 'Partial refund') : t.cashReceived ? 'Cash logged' : t.paid ? 'Paid' : t.cash ? 'Cash due' : t.deferred ? 'Due on pickup day' : 'Unpaid'}</small><h3>${when(t.time)} CT</h3><p>${esc(t.name)} · ${t.count} passenger(s)<br>${[t.from, ...t.stops, t.to].map(esc).join(' → ')}</p><p>${usd(t.fare)} fare + ${usd(t.tip)} tip</p>${admin ? `<a href="tel:${t.phone}">${esc(t.phone.replace(/^1?(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3'))}</a>` : ''}
 <div class="row">${admin && t.status === 'pending' ? act(t.cash ? 'Approve cash' : t.series ? 'Approve series' : 'Approve and charge', t.id, 'approved') + act('Decline', t.id, 'declined') : ''}
 ${admin && t.direct && !t.paid && ['approved', 'on the way', 'arrived'].includes(t.status) ? (t.paymentURL ? act('Check and close open checkout', t.id, 'closePayment') : act('Mark as Paid · ' + usd(t.fare + t.tip), t.id, 'markPaid')) : ''}
 ${admin && t.phone ? act('Standing fare', t.id, 'rate') : ''}
 ${admin && t.status === 'arrived' && t.cash && !t.paid ? act('Record cash', t.id, 'cash') : ''}
 ${['pending', 'approved', 'on the way', 'arrived', 'riding'].includes(t.status) ? act('Add stop or change drop-off', t.id, 'route') : ''}
 ${t.paid && t.captured != null && t.captured !== t.fare + t.tip ? '<p>Original payment ' + usd(t.captured) + ' · Fare adjustment ' + usd(t.fare + t.tip - t.captured) + '</p>' : ''}
 ${!admin && ['pending', 'approved'].includes(t.status) ? act('Change pickup time', t.id, 'move') : ''}
 ${!admin && ['on the way', 'arrived', 'riding'].includes(t.status) ? act('Locate Brent', t.id, 'gps') : ''}
 ${admin && target[t.status] && (t.status !== 'arrived' || t.paid) ? act(t.status === 'arrived' ? 'Start ride' : target[t.status], t.id, target[t.status]) : ''}
 ${admin && t.status === 'charging' ? act('Check charge', t.id, 'approved') : ''}
 ${act(admin ? 'Payments & refunds' : 'Payment history', t.id, 'history')}
 ${t.refunded ? '<p>Refund ' + usd(t.refunded) + ' · ' + esc(t.refundStatus) + '</p>' : ''}
 ${(['pending', 'approved'].includes(t.status) || (admin && t.direct && t.status === 'arrived')) && !t.externalPaid && !t.cashReceived ? act('Cancel', t.id, 'cancel') : ''}${act('Message', t.id, 'message')}</div>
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
    if (action === 'route') return await editTripRoute({ trip })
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
    if (action === 'history')
      return openLedger(
        admin ? t.phone : '',
        admin && !t.phone ? trip : undefined,
      )
    if (action === 'closePayment')
      return await rideCall('closePayment', { trip })
    if (action === 'markPaid') {
      const methods = [
        'Card',
        'Tap to Pay',
        'Apple Pay',
        'Venmo',
        'Cash App',
        'Other',
      ]
      if (t.status === 'arrived' && !t.stops.length) methods.unshift('Cash')
      const panel = document.createElement('dialog')
      panel.innerHTML =
        '<h2>Mark as Paid</h2><p>' +
        esc(t.name) +
        ' · ' +
        usd(t.fare + t.tip) +
        '</p><p>Only record payments already received. No charge will be made.</p><label>Paid by<select>' +
        methods.map((m) => '<option>' + m + '</option>').join('') +
        '</select></label><div class="row"><button>Confirm received</button><button class="quiet">Cancel</button></div><p role="alert"></p>'
      document.body.append(panel)
      panel.onclose = () => panel.remove()
      const [save, close] = panel.querySelectorAll('button')
      close.onclick = () => panel.close()
      save.onclick = async () => {
        save.disabled = true
        const method = panel.querySelector('select').value
        try {
          await rideCall(method === 'Cash' ? 'cash' : 'markPaid', {
            trip,
            method,
            amount: t.fare + t.tip,
            received: true,
          })
          panel.close()
        } catch (e) {
          panel.querySelector('[role=alert]').textContent = e.message
          save.disabled = false
        }
      }
      panel.showModal()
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
let walkUp = false,
  walkUpRef
let amount,
  revision = 0
const form = $('booking')
const smsBox = $('smsOptIn')
$('smsChoice').hidden = admin
function syncSmsOptions() {
  const saved = riderProfile?.smsConsent
  const phone = form.elements.phone.value.replace(/\D/g, '')
  const matches =
    !admin && saved?.optedIn && saved.number === '+1' + phone.slice(-10)
  $('savedSmsChoice').hidden = !matches
  $('smsChoice').hidden = admin || !!matches
  return !!matches
}
function resetSmsChoice() {
  smsBox.checked = false
  $('skipTexts').checked = false
}
resetSmsChoice()
form.elements.phone.addEventListener('input', () => {
  resetSmsChoice()
  syncSmsOptions()
})
sheet.addEventListener('toggle', () => {
  if (sheet.open) syncSmsOptions()
})
sheet.addEventListener('close', resetSmsChoice)
window.addEventListener('pageshow', resetSmsChoice)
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
  if (walkUp) walkUpRef = crypto.randomUUID()
}
form.onsubmit = async (e) => {
  e.preventDefault()
  const b = Object.fromEntries(new FormData(form))
  const savedTexts = syncSmsOptions()
  b.smsOptIn = !admin && !savedTexts && smsBox.checked
  b.useAccountTexts = savedTexts && !$('skipTexts').checked
  const submit = $('submit')
  submit.disabled = true
  try {
    b.time = walkUp ? Date.now() : central(b.pickup)
    b.stops = new FormData(form).getAll('stop')
    b.extra = repeatDates(b)
    b.songs = b.play ? (riderProfile?.songs || []).map((s) => s.id) : []
    if (admin && walkUp) {
      Object.assign(b, {
        walkUp: true,
        requestId: walkUpRef,
        tip: 0,
        payment: 'card',
        extra: [],
      })
      if (amount === undefined) {
        const version = revision
        const q = await rideCall('estimate', b)
        if (version !== revision) return
        amount = q.total
        showRoute(q, version)
        submit.textContent = 'Create walk-up ride'
        $('routePanel').scrollIntoView()
      } else {
        await rideCall('scheduleRide', { ...b, total: amount })
        sheet.close()
        form.reset()
        $('stops').replaceChildren()
        form.elements.pickup.value = centralInput(nextSlot())
        form.oninput()
        tripList
          .querySelector('[data-trip="' + b.requestId + '"]')
          ?.closest('article')
          ?.scrollIntoView()
      }
      return
    }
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
  const walkButton = document.createElement('button')
  walkButton.textContent = 'Walk-up Ride'
  walkButton.id = 'walkUp'
  $('schedule').before(walkButton)
  const routeMode = (now) => {
    walkUp = now
    form.oninput()
    for (const f of ['name', 'phone'])
      form.elements[f].closest('label').hidden = !now
    form.elements.pickup.closest('label').hidden = now
    form.elements.pickup.required = !now
    sheet.querySelector('h2').textContent = now
      ? 'Walk-up Ride'
      : 'Prepare rider route'
    sheet.querySelector('p').textContent = now
      ? 'Pickup now. Name and phone are optional.'
      : 'Prepare a private booking link.'
    $('submit').textContent = now ? 'Get fare' : 'Get fare and link'
    sheet.showModal()
    sheet.scrollTop = 0
  }
  walkButton.onclick = () => routeMode(true)
  $('schedule').onclick = () => routeMode(false)
  form.elements.payment.closest('label').nextElementSibling.hidden = true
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
let ledgerPhone,
  ledgerWalkUp,
  ledgerVersion = 0
$('myPayments').onclick = () => openLedger('')
$('ledgerClose').onclick = () => $('ledger').close()
function openLedger(phone, walkUpId) {
  ledgerWalkUp = walkUpId
  ledgerPhone = phone
  ledgerVersion++
  $('entries').replaceChildren()
  if (!$('ledger').open) $('ledger').showModal()
  $('ledger').scrollTop = 0
  loadLedger()
}
async function loadLedger(before) {
  const version = ledgerVersion,
    msg = $('ledgerMessage'),
    more = $('olderPayments')
  more.hidden = true
  msg.textContent = 'Loading payments…'
  try {
    const { entries, next } = await rideCall('transactions', {
      phone: ledgerPhone,
      walkUpId: ledgerWalkUp,
      before,
    })
    if (version !== ledgerVersion) return
    msg.textContent = entries.length ? '' : 'No payments or ride requests yet.'
    for (const t of entries) {
      const item = document.createElement('article')
      item.className = 'receipt'
      const line = (label, value) =>
        '<div><span>' +
        esc(label) +
        '</span><strong>' +
        esc(value) +
        '</strong></div>'
      const status =
        t.failedAt && !t.paid
          ? 'Payment failed'
          : t.paid
            ? t.pending
              ? 'Refund pending'
              : t.paid === t.refunded
                ? 'Refunded'
                : t.refunded
                  ? 'Partially refunded'
                  : 'Paid'
            : 'No payment'
      item.innerHTML =
        '<small>' +
        esc(status) +
        ' · ' +
        esc(t.status) +
        '</small><h3>' +
        esc(t.name) +
        '</h3><p>' +
        when(t.time) +
        ' CT<br>' +
        [t.from, ...t.stops, t.to].map(esc).join(' → ') +
        '</p>' +
        line('Fare', usd(t.fare)) +
        line('Tip', usd(t.tip)) +
        line(t.method, usd(t.paid)) +
        (t.paidAt ? '<p>Received ' + when(t.paidAt) + ' CT</p>' : '') +
        (t.failedAt
          ? '<p>Payment failed ' + when(t.failedAt) + ' CT</p>'
          : '') +
        (t.reference ? '<code>' + esc(t.reference) + '</code>' : '') +
        t.refunds
          .map(
            (r) =>
              line('Refund · ' + r.status, usd(r.cents)) +
              '<p>' +
              esc(r.reason || 'Refund') +
              (r.time ? ' · ' + when(r.time) + ' CT' : '') +
              '</p>' +
              (r.reference ? '<code>' + esc(r.reference) + '</code>' : ''),
          )
          .join('') +
        line('Net paid', usd(t.paid - t.refunded + t.pending)) +
        '<code>Ride ' +
        esc(t.id) +
        '</code>'
      if (admin && t.refundable) {
        const panel = document.createElement('details')
        const cash = t.method === 'Cash'
        panel.innerHTML =
          '<summary>' +
          (cash || t.externalPaid ? 'Log money returned' : 'Issue refund') +
          ' · ' +
          usd(t.refundable) +
          ' available</summary><label>Refund amount ($)<input inputmode="decimal" value="' +
          ((t.resume || t.refundable) / 100).toFixed(2) +
          '"></label><label>Reason visible to rider<input maxlength="160" placeholder="Optional"></label><button>Review refund</button><p role="alert"></p>'
        const [amount, reason] = panel.querySelectorAll('input')
        const button = panel.querySelector('button'),
          error = panel.querySelector('p')
        if (t.resume) amount.disabled = reason.disabled = true
        button.onclick = async () => {
          const cents = Math.round(Number(amount.value) * 100)
          if (
            !/^\d+(\.\d{1,2})?$/.test(amount.value) ||
            cents < 1 ||
            cents > t.refundable
          ) {
            error.textContent =
              'Enter an amount up to ' + usd(t.refundable) + '.'
            return
          }
          if (
            !confirm(
              cash || t.externalPaid
                ? 'Confirm you already gave ' +
                    usd(cents) +
                    ' back to ' +
                    t.name +
                    ' via ' +
                    t.method +
                    '. This only records it.'
                : 'Return ' +
                    usd(cents) +
                    ' to the original payment method for ' +
                    t.name +
                    '? This keeps the ride on your schedule.',
            )
          )
            return
          button.disabled = true
          try {
            await rideCall('refund', {
              trip: t.id,
              cents,
              base: t.refunded,
              reason: reason.value,
              cashReturned: cash,
              externalReturned: t.externalPaid === true,
            })
            if (version === ledgerVersion) openLedger(ledgerPhone, ledgerWalkUp)
          } catch (e) {
            error.textContent = e.message
            button.disabled = false
          }
        }
        item.append(panel)
      }
      $('entries').append(item)
    }
    more.hidden = !next
    more.onclick = () => loadLedger(next)
  } catch (e) {
    msg.textContent = e.message
  }
}

async function editTripRoute(access) {
  const route = await rideCall('viewRoute', access)
  const dialog = document.createElement('dialog')
  dialog.innerHTML =
    '<form><h2>Update your route</h2><p class="current"></p><label>Add a stop before drop-off<input name="stop" placeholder="Optional address" maxlength="160"></label><label>Drop-off<input name="destination" required maxlength="160"></label><p class="fare"></p><p role="status"></p><button>Save route</button><button type="button" class="quiet">Close</button></form>'
  document.body.append(dialog)
  const editor = dialog.querySelector('form')
  const destination = editor.elements.destination,
    stop = editor.elements.stop
  const result = dialog.querySelector('[role=status]')
  const submit = dialog.querySelector('button')
  destination.value = route.to
  dialog.querySelector('.current').textContent = route.stops
    .map((x, i) => 'Stop ' + (i + 1) + ' · ' + x)
    .join('\n')
  dialog.querySelector('.fare').textContent =
    usd(route.fare) +
    (route.override
      ? ' · Driver-set fare stays in place.'
      : ' · Fare recalculates when you save.')
  if (route.stops.length >= 8) stop.parentElement.hidden = true
  addressInput(destination)
  addressInput(stop)
  dialog.onclose = () => dialog.remove()
  dialog.querySelector('.quiet').onclick = () => dialog.close()
  editor.onsubmit = async (e) => {
    e.preventDefault()
    submit.disabled = true
    result.textContent = 'Updating route…'
    try {
      const updated = await rideCall('changeRoute', {
        ...access,
        revision: route.revision,
        previous: route.fare,
        to: destination.value,
        stop: stop.value.trim(),
      })
      dialog.querySelector('.fare').textContent =
        'Updated fare · ' + usd(updated.fare)
      dialog.querySelector('.current').textContent = [
        ...updated.stops,
        updated.to,
      ].join(' → ')
      destination.parentElement.hidden =
        stop.parentElement.hidden =
        submit.hidden =
          true
      result.textContent = 'Route saved. No further approval is needed.'
      if (!access.token) await rideCall('trips').catch(() => {})
    } catch (err) {
      result.textContent = err.message
      submit.disabled = false
    }
  }
  dialog.showModal()
}
if (location.hash.startsWith('#route=')) {
  const [trip, expires, token] = location.hash.slice(7).split('.')
  history.replaceState(null, '', location.pathname)
  window.addEventListener('DOMContentLoaded', () =>
    editTripRoute({ trip, expires: Number(expires), token }).catch((err) =>
      alert(err.message),
    ),
  )
}
