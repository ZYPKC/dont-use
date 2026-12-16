let configPromise, cardPromise, mapPromise, activeMap, setupAttempt
const cardState = {}
function config() {
  return (configPromise ||= rideCall('publicConfig').catch((e) => {
    configPromise = null
    throw e
  }))
}
function external(url) {
  return new Promise((ok, fail) => {
    const tag = document.createElement('script')
    tag.onload = ok
    tag.onerror = () => fail(Error('Check your connection and try again.'))
    tag.src = url
    document.head.append(tag)
  })
}
function mapLibrary() {
  return (mapPromise ||= Promise.all([
    config(),
    external('https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.js'),
  ])
    .then(([{ maps }]) => {
      mapkit.init({ authorizationCallback: (done) => done(maps) })
      return mapkit
    })
    .catch((e) => {
      mapPromise = null
      throw e
    }))
}
async function showRoute(q, version) {
  $('routePanel').hidden = false
  $('price').textContent = usd(q.total)
  const box = $('fareMap')
  activeMap?.destroy()
  activeMap = null
  box.textContent = 'Loading route…'
  try {
    const points = q.geometry.flat()
    if (points.length < 2) throw Error()
    const mk = await mapLibrary()
    if (version !== revision) return
    box.replaceChildren()
    const coords = points.map(([lat, lon]) => new mk.Coordinate(lat, lon))
    const m = (activeMap = new mk.Map(box, {
      isScrollEnabled: false,
      isZoomEnabled: false,
      isRotationEnabled: false,
      showsZoomControl: false,
      showsCompass: mk.FeatureVisibility.Hidden,
      showsMapTypeControl: false,
      showsScale: mk.FeatureVisibility.Hidden,
    }))
    const line = new mk.PolylineOverlay(coords, {
      style: new mk.Style({
        strokeColor: '#6335d0',
        lineWidth: 5,
        lineJoin: 'round',
        lineCap: 'round',
      }),
    })
    const a = new mk.MarkerAnnotation(coords[0], {
      color: '#117559',
      title: 'Pickup',
      glyphText: 'A',
    })
    const b = new mk.MarkerAnnotation(coords.at(-1), {
      color: '#bb324e',
      title: 'Drop-off',
      glyphText: 'B',
    })
    m.addOverlay(line)
    m.addAnnotations([a, b])
    m.showItems([line, a, b], {
      animate: false,
      padding: new mk.Padding(50, 30, 34, 30),
    })
  } catch {
    if (version === revision)
      box.textContent = 'Route map unavailable. Your quoted total is below.'
  }
}
function showProblem(message) {
  $('checkoutError').textContent = message
  if (message) $('checkoutError').scrollIntoView({ block: 'center' })
}
function mountCard() {
  return (cardPromise ||= Promise.all([
    config(),
    external('https://js.stripe.com/v3/'),
  ])
    .then(([{ pk }]) => {
      const stripe = Stripe(pk)
      const elements = stripe.elements()
      const style = {
        base: {
          color: '#fff',
          fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
          fontSize: '16px',
          '::placeholder': { color: '#b4a7c3' },
        },
        invalid: { color: '#ffa99c' },
      }
      const parts = {}
      for (const [type, slot] of [
        ['cardNumber', 'cardNum'],
        ['cardExpiry', 'cardExpiry'],
        ['cardCvc', 'cardCvc'],
      ]) {
        const field = elements.create(type, {
          style,
          ...(type === 'cardNumber' ? { disableLink: true } : {}),
        })
        field.on('change', (e) => {
          cardState[type] = e.complete
          showProblem(e.error?.message || '')
        })
        field.mount('#' + slot)
        parts[type] = field
      }
      return { stripe, ...parts }
    })
    .catch((e) => {
      cardPromise = null
      throw Error(
        'Secure card fields did not load. Check your connection, then try again.',
      )
    }))
}
function billing(b, fields) {
  const zip = $('billingZip').value.trim()
  if (!cardState.cardNumber || !cardState.cardExpiry || !cardState.cardCvc)
    throw Error('Complete your card number, expiration and security code.')
  if (!/^\d{5}(-\d{4})?$/.test(zip))
    throw Error('Enter a valid billing ZIP code.')
  return {
    payment_method: {
      card: fields.cardNumber,
      billing_details: { ...b, address: { postal_code: zip, country: 'US' } },
    },
  }
}
async function submitBooking(b) {
  const fields = await mountCard()
  if (!setupAttempt?.verified) {
    const details = billing(
      { name: b.name, email: b.email, phone: b.phone },
      fields,
    )
    if (!setupAttempt)
      setupAttempt = await rideCall('request', {
        ...b,
        total: amount,
        authorize: true,
      })
    const result = await fields.stripe.confirmCardSetup(
      setupAttempt.secret,
      details,
    )
    if (result.error) throw Error(result.error.message)
    if (result.setupIntent?.status !== 'succeeded')
      throw Error('Your card still needs verification.')
    setupAttempt.verified = true
  }
  await rideCall('confirm', { trip: setupAttempt.trip })
  setupAttempt = null
  sheet.close()
  form.reset()
  form.oninput()
  form.elements.pickup.value = centralInput(nextSlot())
  for (const k of ['cardNumber', 'cardExpiry', 'cardCvc']) fields[k].clear()
  $('dates').replaceChildren()
  $('stops').replaceChildren()
  if (riderProfile) showProfile(riderProfile)
  tripList.insertAdjacentHTML(
    'afterbegin',
    '<h2>Ride requested</h2><p>Waiting for Brent’s approval. No charge yet.</p>',
  )
  tripList.scrollIntoView()
}
async function payFare() {
  const secret = decodeURIComponent(location.hash.slice(1))
  history.replaceState(null, '', '/pay')
  document.body.append(sheet)
  document.querySelector('main').hidden = true
  sheet.querySelector('h2').textContent = 'Pay for your ride'
  const submit = $('submit')
  const total = $('price')
  const parts = [total, $('cardFields'), $('checkoutError'), submit]
  sheet.replaceChildren(sheet.querySelector('h2'), ...parts)
  sheet.querySelector('h2').after(total)
  submit.textContent = 'Pay securely'
  submit.type = 'button'
  submit.disabled = true
  sheet.showModal()
  try {
    const fields = await mountCard()
    const { paymentIntent: p } =
      await fields.stripe.retrievePaymentIntent(secret)
    if (!p || p.currency !== 'usd' || p.status === 'canceled')
      throw Error('Ask Brent for a current payment code.')
    total.textContent = usd(p.amount)
    const paid = () => {
      sheet.replaceChildren()
      const success = document.createElement('h2')
      success.textContent = 'Payment received · ' + usd(p.amount)
      sheet.append(success)
    }
    if (p.status === 'succeeded') return paid()
    submit.textContent = 'Pay ' + usd(p.amount)
    submit.disabled = false
    submit.onclick = async () => {
      submit.disabled = true
      try {
        const result = await fields.stripe.confirmCardPayment(
          secret,
          billing({}, fields),
        )
        if (result.error) throw Error(result.error.message)
        if (result.paymentIntent?.status === 'succeeded') paid()
        else
          showProblem(
            'Payment processing. Ask Brent to check the payment status.',
          )
      } catch (e) {
        showProblem(e.message)
        submit.disabled = false
      }
    }
  } catch (e) {
    showProblem(e.message)
  }
}
if (location.pathname === '/pay')
  window.addEventListener('DOMContentLoaded', payFare)
