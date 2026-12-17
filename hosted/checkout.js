let configPromise, cardPromise, mapPromise, activeMap, setupAttempt
const cardState = {}
const checkoutNode = (id) => document.getElementById(id)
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
  checkoutNode('routePanel').hidden = false
  checkoutNode('price').textContent = usd(q.total)
  const box = checkoutNode('fareMap')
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
if (document.body.classList.contains('driverCheckout')) {
  window.beginCheckout = async (pk, secret, rider, amount) => {
    const notify = (state) =>
      window.webkit.messageHandlers.checkout.postMessage(state)
    const form = document.querySelector('form')
    const button = checkoutNode('submit')
    if (!form.hidden || !window.webkit?.messageHandlers?.checkout) return
    configPromise = Promise.resolve({ pk })
    checkoutNode('rider').textContent = rider
    checkoutNode('holder').value = rider
    form.hidden = false
    const label = amount ? 'Charge ' + amount : 'Save Card'
    try {
      const fields = await mountCard()
      button.textContent = label
      button.disabled = false
      form.onsubmit = async (event) => {
        event.preventDefault()
        if (button.disabled) return
        button.disabled = true
        notify('busy')
        button.textContent = amount ? 'Processing…' : 'Saving…'
        try {
          const name = checkoutNode('holder').value.trim()
          if (!name) throw Error('Enter the cardholder name.')
          const details = billing({ name }, fields)
          const intent = await confirmCard(
            fields.stripe,
            secret,
            details,
            amount ? 'charge' : 'save',
          )
          if (intent?.status !== 'succeeded') {
            showProblem(
              'Confirmation pending. Close checkout and check the rider before retrying.',
            )
            button.textContent = 'Pending'
            notify('ready')
            return
          }
          notify('succeeded')
        } catch (error) {
          showProblem(error.message)
          button.disabled = false
          button.textContent = label
          notify('ready')
        }
      }
    } catch (error) {
      showProblem(error.message)
      button.textContent = 'Close and reopen checkout'
    }
  }
}

function showProblem(message) {
  checkoutNode('checkoutError').textContent = message
  if (message) checkoutNode('checkoutError').scrollIntoView({ block: 'center' })
}
let processorPromise
function cardProcessor() {
  return (processorPromise ||= Promise.all([
    config(),
    external('https://js.stripe.com/v3/'),
  ])
    .then(([{ pk }]) => Stripe(pk))
    .catch((error) => {
      processorPromise = null
      throw error
    }))
}
async function confirmCard(stripe, secret, details, action) {
  if (action !== 'charge' && action !== 'save')
    throw Error('Unknown card action')
  const result =
    action === 'charge'
      ? await stripe.confirmCardPayment(secret, details)
      : await stripe.confirmCardSetup(secret, details)
  if (result.error) throw Error(result.error.message)
  return action === 'charge' ? result.paymentIntent : result.setupIntent
}
function mountCard() {
  return (cardPromise ||= cardProcessor()
    .then((stripe) => {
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
  const zip = checkoutNode('billingZip').value.trim()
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
async function submitBooking(b, wallet) {
  const card = wallet ? '' : checkoutNode('savedCard').value
  const fields = card ? null : await mountCard()
  if (!setupAttempt?.verified) {
    const details =
      card || wallet
        ? null
        : billing({ name: b.name, email: b.email, phone: b.phone }, fields)
    if (!setupAttempt)
      setupAttempt = await rideCall('request', {
        ...b,
        card,
        total: amount,
        authorize: true,
      })
    if (!setupAttempt.verified) {
      let intent
      if (wallet) {
        const result = await fields.stripe.confirmSetup({
          elements: wallet,
          clientSecret: setupAttempt.secret,
          redirect: 'if_required',
          confirmParams: { return_url: location.origin + '/book' },
        })
        if (result.error) throw Error(result.error.message)
        intent = result.setupIntent
      } else {
        intent = await confirmCard(
          fields.stripe,
          setupAttempt.secret,
          details,
          'save',
        )
      }
      if (intent?.status !== 'succeeded')
        throw Error('Your card still needs verification.')
      setupAttempt.verified = true
    }
  }
  await rideCall('confirm', { trip: setupAttempt.trip })
  setupAttempt = null
  sheet.close()
  form.reset()
  form.oninput()
  form.elements.pickup.value = centralInput(nextSlot())
  for (const k of ['cardNumber', 'cardExpiry', 'cardCvc']) fields?.[k].clear()
  checkoutNode('dates').replaceChildren()
  checkoutNode('stops').replaceChildren()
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
  const submit = checkoutNode('submit')
  const total = checkoutNode('price')
  const parts = [
    total,
    checkoutNode('walletButtons'),
    checkoutNode('cardFields'),
    checkoutNode('checkoutError'),
    submit,
  ]
  // Keep booking controls available to late account responses on this page.
  const hiddenBooking = document.createElement('div')
  hiddenBooking.hidden = true
  document.body.append(hiddenBooking)
  const heading = sheet.querySelector('h2')
  hiddenBooking.append(...sheet.children)
  sheet.append(heading, ...parts)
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
      hiddenBooking.append(...sheet.children)
      const success = document.createElement('h2')
      success.textContent = 'Payment received · ' + usd(p.amount)
      sheet.append(success)
    }
    if (p.status === 'succeeded') return paid()
    showWallet(fields.stripe, null, { secret, amount: p.amount, paid }).catch(
      () => {},
    )
    submit.textContent = 'Pay ' + usd(p.amount)
    submit.disabled = false
    submit.onclick = async () => {
      submit.disabled = true
      try {
        const intent = await confirmCard(
          fields.stripe,
          secret,
          billing({}, fields),
          'charge',
        )
        if (intent?.status === 'succeeded') paid()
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
let express
async function showWallet(stripe, booking, pickup) {
  const box = checkoutNode('walletButtons')
  express?.destroy()
  box.hidden = true
  const version = revision
  const elements = stripe.elements({
    currency: 'usd',
    paymentMethodTypes: ['card'],
    ...(pickup
      ? { mode: 'payment', amount: pickup.amount }
      : { mode: 'setup', setupFutureUsage: 'off_session' }),
  })
  const button = (express = elements.create('expressCheckout', {
    paymentMethods: {
      link: 'never',
      paypal: 'never',
      amazonPay: 'never',
      klarna: 'never',
      applePay: 'auto',
      googlePay: 'auto',
    },
    buttonHeight: 48,
  }))
  button.on('ready', ({ availablePaymentMethods: m }) => {
    if (express === button && version === revision)
      box.hidden = !(m?.applePay || m?.googlePay)
  })
  button.on('click', (event) => {
    if (!pickup && !checkoutNode('authorize').checked) {
      showProblem('Check the payment authorization above first.')
      event.reject?.()
      return
    }
    event.resolve()
  })
  button.on('confirm', async (event) => {
    const submit = checkoutNode('submit')
    if (submit.disabled || version !== revision || express !== button) return
    submit.disabled = true
    try {
      const { error } = await elements.submit()
      if (error) throw Error(error.message)
      if (pickup) {
        const result = await stripe.confirmPayment({
          elements,
          clientSecret: pickup.secret,
          redirect: 'if_required',
          confirmParams: { return_url: location.origin + '/pay' },
        })
        if (result.error) throw Error(result.error.message)
        if (result.paymentIntent?.status !== 'succeeded')
          throw Error('Check payment status with Brent.')
        pickup.paid()
      } else {
        if (!checkoutNode('authorize').checked || version !== revision)
          throw Error('Review the fare again.')
        await submitBooking(booking, elements)
      }
    } catch (e) {
      event.paymentFailed?.({ reason: 'fail' })
      showProblem(e.message)
    } finally {
      submit.disabled = false
    }
  })
  button.mount(box)
}
