function detail() {
  const r = ride(),
    d = state.driver,
    status = r.status,
    live = ['approved', 'pending', 'enroute', 'arrived'].includes(status)
  const multiple = state.rides.filter((x) => x.series === r.series).length > 1
  const legs = state.rides
    .filter((x) => x.series === r.series)
    .sort((a, b) => a.time - b.time)
  const button = (name, op) => btn(name, 'ride', op)
  const wait = r.clock
    ? Math.max(0, Math.floor((Date.now() - r.clock) / 60000))
    : 0
  const target = status === 'riding' ? r.stops[r.visits || 0] || r.to : r.from
  modal(`<small>${esc(status)} · ${r.method}</small><h2>${date(r.time)}</h2>
 <p>${esc(r.name)} · ${r.passengers} passenger(s)</p><p>${[r.from, ...r.stops, r.to].map(esc).join(' → ')}</p>
 <p>Fare ${cash(r.base)} · Tip ${cash(r.tip)}<br>Pickup wait ${cash(r.pickupWait || 0)} · Stop wait ${cash(r.extra)} · Tolls ${cash(r.tolls || 0)}</p>
 <p class="price">${cash(r.final ?? r.base + r.tip + (r.pickupWait || 0) + r.extra)}</p>
 ${r.ledger.map((l) => `<p>${esc(l.type)} &nbsp; ${cash(l.cents)}</p>`).join('')}
 ${r.failed ? '<p class="error">Payment required before departure</p>' : ''}
 ${multiple ? '<details><summary>' + legs.length + ' linked pickups</summary>' + legs.map((z) => '<p>' + date(z.time) + ' · ' + cash(z.base + z.tip) + ' · ' + esc(z.status) + '</p>').join('') + '</details>' : ''}
 <p>${esc(r.reason || '')}</p>
 ${r.receipt ? btn('Save receipt', 'receipt', '', 'quiet') : ''}
 ${r.eta && ['enroute', 'riding'].includes(status) ? '<p>Estimated arrival ' + date(r.eta) + '</p>' : ''}
 ${r.location && ['enroute', 'riding', 'arrived'].includes(status) ? `<a href="https://maps.apple.com/?ll=${esc(r.location)}&q=Driver" target="_blank" rel="noopener">Driver location · ${date(r.locTime)}</a>` : ''}
 <div class="row">${btn('Messages', 'chat', r.id, 'quiet')}
 ${live ? btn('Change time', 'move', '', 'quiet') + btn('Cancel ride', 'cancel', '', 'danger') : ''}
 ${!d && !r.paid && live ? btn('Update card', 'retry') : ''}</div>
 ${
   d
     ? `<div class="row">
 ${status === 'pending' ? btn(multiple ? 'Approve series' : 'Approve', 'approve') + button('Decline', 'decline') + btn('Set fare', 'price', '', 'quiet') : ''}
 ${status === 'approved' ? button('Head to pickup', 'go') : ''}
 ${['enroute', 'arrived', 'riding'].includes(status) ? `<a class="btn quiet" target="_blank" rel="noopener" href="https://maps.apple.com/?dirflg=d&daddr=${encodeURIComponent(target)}">Navigate</a>` + btn('Share GPS', 'gps', '', 'quiet') : ''}
 ${status === 'enroute' ? button('Arrived', 'arrive') : ''}
 ${status === 'arrived' ? `<p>Waiting ${wait} min</p>` + btn('Start ride', 'start') + (wait >= 15 ? button('Mark no-show', 'noShow') : '') : ''}
 ${status === 'riding' ? (r.stops.length > (r.visits || 0) ? button(r.stopped ? 'Resume ride' : 'Start stop', 'stop') : '') + btn('End ride', 'finish', '', 'danger') : ''}
 ${r.ledger.length ? btn('Refund', 'refund', '', 'quiet') : ''}</div>`
     : ''
 }
 ${
   r.change
     ? `<div class="info">Requested destination · ${esc(r.change.to)} · Fare ${cash(r.change.base)} ${d && r.change.conflict ? ' · Schedule conflict' : ''}
 ${d ? btn('Approve change', 'revision', 'yes') + btn('Decline', 'revision', 'no', 'quiet') : ''}</div>`
     : ''
 }
 ${status === 'riding' ? btn('Change destination', 'destination') : ''}
 ${status === 'completed' ? tip() : ''}`)
}
function chat() {
  const r = ride()
  modal(
    form(
      'Ride messages',
      'message',
      '<div id="thread">' + thread(r) + '</div>' + input('New message', 'msg'),
      'Send',
    ),
  )
}
function thread(r) {
  return r.messages
    .map(
      (x) =>
        `<div class="info"><b>${x.driver ? 'Driver' : 'Rider'}</b> · ${date(x.at)}<br>${esc(x.msg)}</div>`,
    )
    .join('')
}
function customer() {
  const u = user()
  modal(`<h2>${esc(u.name)}</h2><p>${esc(u.email)} · ${esc(u.phone)}</p>
 ${form('Private driver notes', 'note', `<textarea name="notes">${esc(u.notes)}</textarea>`, 'Save notes')}
 <hr>${form('Permanent two-way fare', 'fixed', input('Address A', 'from') + input('Address B', 'to') + input('Price ($)', 'price', 'number', '', 'step=".01" required'), 'Save custom fare')}
 ${Object.entries(u.fixed)
   .map(([k, v]) => `<p>${esc(JSON.parse(k).join(' ↔ '))} · ${cash(v)}</p>`)
   .join('')}
 <hr>${btn(u.blocked ? 'Unblock' : 'Block & refund future bookings', 'block', '', 'danger')}`)
}
function playlist() {
  const songs = state.me.lists[list]
  modal(
    `<h2>${esc(list)}</h2><div class="row">${btn('Add songs', 'findList')}${btn('Use as favorite', 'favorite', '', 'quiet')}</div>${songs.map((s, i) => `<p>${esc(s.title)} ${btn('Remove', 'delSong', i, 'quiet')}</p>`).join('')}`,
  )
}
async function find(term = '') {
  const { songs } = await api('search', { term })
  modal(
    form(
      adding ? 'Add to ' + esc(list) : 'Choose a track',
      'find',
      input('Song or artist', 'term', 'text', term, ''),
      'Search',
    ) +
      songs
        .map(
          (s) =>
            `<div class="track"><div class="record"></div><b>${esc(s.title)}<br><span class="muted">${esc(s.artist)}</span></b>${btn(adding ? 'Add' : state.music?.now ? 'Queue' : 'Play', 'add', s.id)}</div>`,
        )
        .join('') +
      (songs.length ? '' : '<p>No matches.</p>'),
  )
}
const phone = input('Mobile number', 'phone', 'tel'),
  email = input('Email', 'email', 'email'),
  nameField = input('First and last name', 'name'),
  password = input('Password · 8+ characters', 'password', 'password')
const series = () =>
  state.rides.filter((x) => x.series === ride().series).length > 1
    ? checkbox('Apply to remaining rides in this series', 'series')
    : ''
async function click(a, v) {
  const d = state.driver
  if (a === 'close') {
    dialog.close()
    return
  }
  if (a === 'receipt') {
    const url = URL.createObjectURL(
      new Blob([ride().receipt], { type: 'text/plain;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = 'ZYPKC-receipt.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    return
  }
  if (a === 'page') {
    page = v
    return
  }
  if (a === 'driver')
    return modal(
      form(
        'Driver sign in',
        'driver',
        input('PIN from server window', 'pin', 'password'),
        'Open driver app',
      ),
    )
  if (a === 'login')
    return modal(
      form('Welcome back', 'login', email + password, 'Sign in') +
        '<hr>' +
        form('Use phone', 'otp', phone, 'Get test code') +
        btn('Create an account', 'register', '', 'quiet'),
    )
  if (a === 'upgrade')
    return modal(
      form(
        'Finish account setup',
        'upgrade',
        nameField + email + password,
        'Verify details',
      ),
    )
  if (a === 'register')
    return modal(
      form(
        'Create account',
        'register',
        '<p>Local preview. Use fictional details.</p>' +
          nameField +
          phone +
          email +
          password,
        'Verify phone and email',
      ),
    )
  if (a === 'join') {
    await api('join')
    page = 'Music'
    return
  }
  if (a === 'logout') {
    if (d && state.service) return notify('End service before signing out.')
    await api('logout')
    page = 'Home'
    return
  }
  if (a === 'book') return book()
  if (a === 'tip')
    return notify('External tipping link has not been configured.')
  if (a === 'service') {
    unlock()
    await music('service')
    return
  }
  if (a === 'endMusic') {
    const active = state.rides.find((x) => x.status === 'riding')
    if (active) {
      chosen = active.id
      return click('finish')
    }
    await music('end')
    return
  }
  if (['skip', 'pause', 'disable', 'kick', 'remove', 'up'].includes(a)) {
    await music(a, { qid: v, person: v })
    return
  }
  if (a === 'search' || a === 'findList') {
    adding = a === 'findList'
    return find()
  }
  if (a === 'add') {
    if (adding) {
      await api('profile', { list, song: v })
      return playlist()
    }
    await music('add', { song: v })
    dialog.close()
    return
  }
  if (a === 'card') {
    await api('profile', { card: v })
    return
  }
  if (a === 'address')
    return modal(
      form('Save a place', 'profile', input('Address', 'address'), 'Save'),
    )
  if (a === 'newList')
    return modal(
      form(
        'Create playlist',
        'profile',
        input('Playlist name', 'list'),
        'Create',
      ),
    )
  if (a === 'list') {
    list = v
    return playlist()
  }
  if (a === 'delSong' || a === 'favorite') {
    await api('profile', {
      list,
      ...(a === 'favorite' ? { favorite: true } : { index: v }),
    })
    return playlist()
  }
  if (a === 'create')
    return modal(
      form(
        'New customer',
        'create',
        nameField + phone + input('Email (optional)', 'email', 'email', '', ''),
        'Create & get guest link',
      ),
    )
  if (a === 'customer') {
    chosen = v
    return customer()
  }
  if (a === 'block') {
    if (
      confirm(
        'Change booking access? Blocking cancels and refunds all upcoming rides.',
      )
    ) {
      await api('admin', { op: a, uid: chosen })
      dialog.close()
    }
    return
  }
  if (a === 'unblockTime') {
    await api('admin', { op: a, id: v })
    return
  }
  if (a === 'chat' || a === 'detail') {
    chosen = v
    return a === 'chat' ? chat() : detail()
  }
  if (a === 'move')
    return modal(
      form(
        'Change pickup',
        'move',
        input('New pickup time', 'time', 'time') +
          input('Different date · requires approval', 'date', 'date', '', '') +
          input('Reason', 'reason') +
          series(),
        'Update available dates',
      ),
    )
  if (a === 'cancel')
    return modal(
      form(
        'Cancel booking',
        'cancel',
        (d
          ? `<input name="reason" required list="reasons" placeholder="Select or type a reason"><datalist id="reasons">${['Vehicle trouble', 'Illness', 'Emergency', 'Scheduling conflict', 'Weather', 'Unsafe roads', 'Rider request', 'Payment declined', 'Incorrect address', 'Too many passengers', 'Unsafe behavior', 'Duplicate booking'].map((x) => `<option>${x}</option>`).join('')}</datalist>` +
            checkbox('Refund in full', 'full') +
            input(
              'Otherwise refund per ride ($)',
              'refund',
              'number',
              0,
              'step=".01"',
            )
          : '<p>Under 24 hours, the entire fare applies unless the driver arrived more than five minutes late. Tips are refunded.</p>') +
          series(),
        'Confirm cancellation',
      ),
    )
  if (a === 'approve')
    return modal(
      form(
        'Approve booking',
        'accept',
        '<p>Approves all pending legs in this series. Conflicting requests will be declined.</p>' +
          state.rides
            .filter((z) => z.series === ride().series && z.status === 'pending')
            .map(
              (z) =>
                '<p>' +
                date(z.time) +
                ' · ' +
                esc(z.from) +
                ' → ' +
                esc(z.to) +
                ' · ' +
                cash(z.base + z.tip) +
                '</p>',
            )
            .join('') +
          checkbox('Override schedule conflict', 'override'),
        'Approve',
      ),
    )
  if (a === 'price' || a === 'refund')
    return modal(
      form(
        'Adjust payment',
        a,
        input(
          'Amount ($)',
          a === 'price' ? 'price' : 'amount',
          'number',
          '',
          'step=".01" min="0" required',
        ),
        'Confirm',
      ),
    )
  if (a === 'retry')
    return modal(
      form(
        'Select test card',
        'retry',
        select(
          'Card',
          'card',
          state.me.cards.map((x) => [x, x]),
        ),
        'Update',
      ),
    )
  if (a === 'start') {
    unlock()
    if (ride().method === 'cash')
      return modal(
        form(
          'Record cash',
          'start',
          checkbox('Cash fare received', 'cash') +
            checkbox('Tip received in cash', 'cashTip'),
          'Start ride',
        ),
      )
    v = 'start'
    a = 'ride'
  }
  if (a === 'finish')
    return modal(
      form(
        'Complete ride',
        'end',
        input('Actual tolls ($)', 'tolls', 'number', 0, 'min="0" step=".01"') +
          (ride().method === 'cash'
            ? checkbox('Tolls collected in cash', 'cash')
            : ''),
        'End ride & settle',
      ),
    )
  if (a === 'gps') {
    share(chosen)
    return
  }
  if (a === 'destination')
    return modal(
      form(
        'Update destination',
        'preview',
        input('New destination', 'to') +
          (state.maps
            ? ''
            : input('Test remaining miles', 'miles', 'number', 5, 'step=".1"')),
        'Review fare',
      ),
    )
  if (a === 'revision') {
    await doRide(a, { accept: v === 'yes' })
    return detail()
  }
  if (a === 'ride') {
    await doRide(v, { series: v === 'decline' })
    detail()
    if (state.notice) notify(state.notice)
  }
}
async function submit(f) {
  const op = f.dataset.op,
    b = Object.fromEntries(new FormData(f))
  if (op === 'find') return find(b.term)
  if (op === 'quote') {
    b.times = dates(b)
    b.stops = b.stops
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    const result = await api('quote', b)
    quote = result.quote
    $('#estimate').innerHTML =
      `<h3>${quote.length} leg(s) · ${cash(quote.reduce((n, r) => n + r.base + r.tip, 0))}</h3>${quote.map((r) => `<p>${date(r.time)}<br>Fare ${cash(r.base)} + tip ${cash(r.tip)}</p>`).join('')}<p>Waiting and actual tolls are extra. The first card fare is due on approval. Later legs follow the payment schedule.</p><a target="_blank" href="/policies.html">Read payment and cancellation terms</a>${checkbox('I agree to the terms and simulated charges', 'agree')}`
    f.dataset.op = 'book'
    f.querySelector('button').textContent = 'Request ride'
    $('#estimate').scrollIntoView()
    return
  }
  if (op === 'book') {
    b.times = dates(b)
    b.stops = b.stops
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    await api('book', { ...b, quoted: quote })
    page = 'Rides'
  } else if (['register', 'otp', 'upgrade'].includes(op)) {
    const r = await api(op, b)
    return modal(
      form(
        'Verify your details',
        'verify',
        `<p>Local test phone code <b>${r.demoCode}</b></p><input name="uid" type="hidden" value="${r.uid}">` +
          input('Phone code', 'code') +
          (r.demoEmail
            ? `<p>Local test email code <b>${r.demoEmail}</b></p>` +
              input('Email code', 'emailCode')
            : ''),
        'Verify',
      ),
    )
  } else if (['driver', 'verify', 'login', 'profile'].includes(op)) {
    if (op === 'driver') unlock()
    await api(op, b)
    if (op !== 'profile') page = state.driver ? 'Driver' : 'Home'
  } else if (['create', 'fixed', 'rates', 'note', 'blockTime'].includes(op)) {
    const r = await api('admin', {
      ...b,
      op,
      uid: chosen,
      rates:
        op === 'rates' ? state.rates.map((_, i) => b['rate' + i]) : undefined,
    })
    if (r.link)
      return modal(
        '<h2>One-time review link</h2><p>Expires in 24 hours. Test locally in another browser.</p><textarea readonly>' +
          esc(location.origin + r.link) +
          '</textarea>',
      )
  } else if (op === 'preview') {
    const { change } = await doRide(op, b)
    return modal(
      form(
        'Review destination',
        'destination',
        `<p>${esc(b.to)} · Revised fare ${cash(change.base)}</p><input type="hidden" name="base" value="${change.base}"><input type="hidden" name="to" value="${esc(b.to)}"><input type="hidden" name="miles" value="${esc(b.miles)}">`,
        'Request change',
      ),
    )
  } else {
    await doRide(op, { ...b, series: op === 'accept' || !!b.series })
    if (op === 'message') return chat()
  }
  dialog.close()
  notify(state.notice || 'Saved')
}
async function run(fn) {
  if (busy) return
  busy = true
  try {
    await fn()
    draw()
  } catch (e) {
    notify(e.message)
  } finally {
    busy = false
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]')
  if (b) run(() => click(b.dataset.act, b.dataset.id))
})
document.addEventListener('submit', (e) => {
  e.preventDefault()
  run(() => submit(e.target))
})
document.addEventListener('input', (e) => {
  const f = e.target.form
  if (f?.dataset.op === 'book' && e.target.name !== 'agree') {
    f.dataset.op = 'quote'
    $('#estimate').innerHTML = ''
    f.querySelector('button').textContent = 'Get estimate'
  }
})
let ctx, osc, beat, played, watch
function unlock() {
  if (!ctx && window.AudioContext) ctx = new AudioContext()
  ctx?.resume()
}
function play() {
  if (!state.driver) return
  const m = state.music,
    t = m.now
  const stamp = JSON.stringify([m.epoch, t?.qid, m.paused])
  if (played === stamp) return
  played = stamp
  clearInterval(beat)
  osc?.stop()
  osc = null
  if (window.webkit?.messageHandlers?.player) {
    window.webkit.messageHandlers.player.postMessage({
      epoch: m.epoch,
      id: t?.id || '',
      qid: t?.qid || '',
      paused: !!m.paused,
    })
  }
  if (!ctx || !t || m.paused || !t.id.startsWith('demo')) return
  let i = 0
  beat = setInterval(() => {
    if (i === 48) {
      clearInterval(beat)
      run(() => music('finished', { qid: t.qid }))
      return
    }
    const o = (osc = ctx.createOscillator()),
      g = ctx.createGain()
    o.frequency.value =
      220 *
      2 ** (([0, 4, 7, 11, 12, 7, 4, 2][i % 8] + Number(t.id.at(-1))) / 12)
    g.gain.setValueAtTime(0.045, ctx.currentTime)
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35)
    o.connect(g).connect(ctx.destination)
    o.start()
    o.stop(ctx.currentTime + 0.36)
    i++
  }, 380)
}
window.trackEnded = (qid) => run(() => music('finished', { qid }))
function share(id) {
  if (window.webkit?.messageHandlers?.location) {
    window.webkit.messageHandlers.location.postMessage(id)
    notify('Sharing driver GPS during this ride')
    return
  }
  if (!navigator.geolocation)
    return notify('Use the driver app or a secure connection for GPS.')
  navigator.geolocation.clearWatch(watch)
  watch = navigator.geolocation.watchPosition(
    ({ coords }) => {
      if (
        !state.rides.some(
          (r) =>
            r.id === id && ['enroute', 'arrived', 'riding'].includes(r.status),
        )
      )
        return navigator.geolocation.clearWatch(watch)
      run(() =>
        api('ride', {
          id,
          op: 'gps',
          lat: coords.latitude,
          lng: coords.longitude,
        }),
      )
    },
    () => notify('Location permission required.'),
    { enableHighAccuracy: true },
  )
  notify('Sharing location during this ride')
}
window.driverPosition = (id, lat, lng) => {
  if (
    !state.driver ||
    !state.rides.some(
      (r) => r.id === id && ['enroute', 'arrived', 'riding'].includes(r.status),
    )
  )
    return window.webkit?.messageHandlers?.location.postMessage('')
  run(() => api('ride', { id, op: 'gps', lat, lng }))
}
run(async () => {
  await api()
  const hash = location.hash.slice(1)
  if (hash === 'driver' && !state.driver) await click('driver')
  if (hash === 'join') {
    page = 'Music'
    draw()
    await click('join')
  }
  if (hash.startsWith('invite=')) {
    await api('invite', { token: hash.slice(7) })
    history.replaceState(null, '', '/')
    page = 'Rides'
  }
})
setInterval(async () => {
  if (busy) return
  busy = true
  try {
    const previous = state.rides || []
    await api()
    const incoming = state.rides.find((r) => {
      const older = previous.find((x) => x.id === r.id)
      return (
        r.messages.length > (older?.messages.length || 0) &&
        r.messages.at(-1)?.driver !== !!state.driver
      )
    })
    if (incoming) notify('New message · ' + date(incoming.time))
    else if (
      state.driver &&
      state.rides.some(
        (r) => r.status === 'pending' && !previous.some((x) => x.id === r.id),
      )
    )
      notify('New booking request')
    if (
      last !==
      JSON.stringify([
        state.music,
        state.rides,
        state.service,
        state.users,
        state.me,
      ])
    )
      draw()
    if (dialog.open && chosen && ride() && $('#thread'))
      $('#thread').innerHTML = thread(ride())
    if (
      dialog.open &&
      chosen &&
      ride() &&
      !panel.querySelector('form') &&
      panel.querySelector('[data-act=chat]')
    ) {
      const y = dialog.scrollTop
      detail()
      dialog.scrollTop = y
    }
  } catch (e) {
    notify(e.message)
  } finally {
    busy = false
  }
}, 3000)
