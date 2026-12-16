async function stripe(env, path, params, idem) {
  guard(env.STRIPE_SECRET, 'Online payments unavailable')
  const headers = {
    Authorization: 'Bearer ' + env.STRIPE_SECRET,
    'Stripe-Version': '2024-06-20',
  }
  const init = { headers, redirect: 'manual' }
  if (params) {
    init.method = 'POST'
    headers['Content-Type'] = 'application/x-www-form-urlencoded'
    headers['Idempotency-Key'] = 'zy-' + idem
    init.body = new URLSearchParams(params).toString()
  }
  const response = await fetch('https://api.stripe.com/v1/' + path, init)
  const result = await response.json()
  if (!response.ok) {
    if (path === 'checkout/sessions') {
      const ref = response.headers.get('request-id') || 'no request ID'
      if (result.error?.param === 'customer_email')
        throw Error('Check your email address, then try again.')
      throw Error(
        'Stripe could not open card setup. No payment was made. Reference ' +
          ref,
      )
    }
    if (result.error?.type === 'card_error')
      throw Error('Payment failed. Update your card before departure.')
    throw Error(
      'Stripe could not confirm this transaction. Check payment status before retrying.',
    )
  }
  guard(result.livemode === true, 'Payment mode mismatch')
  return result
}
async function checkout(env, t) {
  const setup = await stripe(
    env,
    'setup_intents',
    {
      'payment_method_types[0]': 'card',
      usage: 'off_session',
      'metadata[ride]': t.id,
    },
    t.id + '-setup',
  )
  guard(setup.id && setup.client_secret, 'Card setup unavailable.')
  t.billing = { setup: setup.id }
  return { trip: t.id, secret: setup.client_secret }
}
async function confirmSetup(env, t) {
  if (t.billing.setup) {
    const setup = await stripe(
      env,
      'setup_intents/' + encodeURIComponent(t.billing.setup),
    )
    guard(
      setup.status === 'succeeded' &&
        setup.payment_method &&
        setup.metadata?.ride === t.id &&
        setup.usage === 'off_session',
      'Finish verifying your card.',
    )
    const customer = await stripe(
      env,
      'customers',
      {
        name: t.name,
        email: t.email,
        phone: '+1' + t.phone.slice(-10),
        payment_method: setup.payment_method,
        'metadata[ride]': t.id,
      },
      t.id + '-customer',
    )
    t.billing.customer = customer.id
    t.billing.method = setup.payment_method
    t.status = 'pending'
    return
  }
  // Allow riders already sent to the previous checkout to finish.

  const s = await stripe(
    env,
    'checkout/sessions/' +
      encodeURIComponent(t.billing.session) +
      '?expand%5B%5D=setup_intent',
  )
  guard(
    s.mode === 'setup' &&
      s.status === 'complete' &&
      s.client_reference_id === t.id &&
      !!s.customer &&
      (!t.billing.customer || s.customer === t.billing.customer),
    'Finish card setup to submit your request.',
  )
  const setup = s.setup_intent
  guard(
    setup?.status === 'succeeded' &&
      setup.customer === s.customer &&
      setup.payment_method &&
      setup.metadata?.ride === t.id,
    'Card has not been verified.',
  )
  t.billing.customer = s.customer
  t.billing.method = setup.payment_method
  t.status = 'pending'
}
async function collect(env, t, write) {
  guard(
    t.billing?.method && t.consent,
    'No card authorization. Request a new booking.',
  )
  const bill = t.billing,
    amount = t.fare + t.tip
  if (!bill.intent) {
    const intent = await stripe(
      env,
      'payment_intents',
      {
        amount,
        currency: 'usd',
        customer: bill.customer,
        payment_method: bill.method,
        'payment_method_types[0]': 'card',
        'metadata[ride]': t.id,
        description: 'ZYPKC private ride',
        receipt_email: t.email,
      },
      t.id + '-intent',
    )
    bill.intent = intent.id
    await write()
  }
  const intent = await stripe(
    env,
    'payment_intents/' + encodeURIComponent(bill.intent),
  )
  guard(
    intent.amount === amount &&
      intent.currency === 'usd' &&
      intent.customer === bill.customer &&
      intent.metadata?.ride === t.id,
    'Payment amounts do not match.',
  )
  let paid = intent
  if (intent.status === 'requires_confirmation') {
    paid = await stripe(
      env,
      'payment_intents/' + encodeURIComponent(bill.intent) + '/confirm',
      { off_session: 'true', payment_method: bill.method },
      t.id + '-confirm',
    )
  }
  guard(
    paid.status === 'succeeded' && paid.amount_received === amount,
    'Card authorization required. The ride cannot start.',
  )
  t.paid = true
}
async function refundRide(env, t, driver) {
  const refund =
    driver || t.time - Date.now() >= 86400000 ? t.fare + t.tip : t.tip
  if (refund > 0) {
    const result = await stripe(
      env,
      'refunds',
      {
        payment_intent: t.billing.intent,
        amount: refund,
        'metadata[ride]': t.id,
      },
      t.id + '-cancel',
    )
    guard(
      ['succeeded', 'pending'].includes(result.status),
      'Refund needs review.',
    )
    t.refunded = refund
    t.refundStatus = result.status
  }
}
async function createPickupPayment(env, t) {
  const payment = await stripe(
    env,
    'payment_intents',
    {
      currency: 'usd',
      amount: t.fare,
      'payment_method_types[0]': 'card',
      'metadata[ride]': t.id,
      description: 'ZYPKC ride with Brent',
    },
    t.id + '-fare-' + (t.attempt || 0),
  )
  guard(payment.id && payment.client_secret, 'Payment link unavailable.')
  t.billing = { intent: payment.id }
  t.paymentURL =
    'https://zypkc.com/pay#' + encodeURIComponent(payment.client_secret)
}
async function reconcilePickup(env, t, cancel = false) {
  if (t.billing.intent) {
    const path = 'payment_intents/' + encodeURIComponent(t.billing.intent)
    let payment = await stripe(env, path)
    guard(
      payment.amount === t.fare &&
        payment.currency === 'usd' &&
        payment.metadata.ride === t.id,
      'Payment mismatch.',
    )
    if (cancel && !['canceled', 'succeeded'].includes(payment.status))
      payment = await stripe(
        env,
        path + '/cancel',
        {},
        t.id + '-stop-' + (t.attempt || 0),
      )
    if (payment.status === 'succeeded') {
      guard(payment.amount_received === t.fare, 'Payment incomplete.')
      t.paid = true
      delete t.paymentURL
    } else if (payment.status === 'canceled') {
      delete t.billing
      delete t.paymentURL
      t.attempt = (t.attempt || 0) + 1
    } else guard(!cancel, 'Payment pending.')
    return
  }

  const path = 'checkout/sessions/' + encodeURIComponent(t.billing.session)
  let s = await stripe(env, path)
  guard(
    s.mode === 'payment' &&
      s.client_reference_id === t.id &&
      s.amount_total === t.fare &&
      s.currency === 'usd',
    'Check this payment with Stripe.',
  )
  if (cancel && s.status === 'open')
    s = await stripe(
      env,
      path + '/expire',
      {},
      t.id + '-close-' + (t.attempt || 0),
    )
  if (s.status === 'expired') {
    delete t.billing
    delete t.paymentURL
    t.attempt = (t.attempt || 0) + 1
  } else if (s.status === 'complete') {
    guard(
      s.payment_status === 'paid' && s.payment_intent,
      'Payment processing. Check again before departure.',
    )
    t.billing.intent = s.payment_intent
    t.paid = true
    delete t.paymentURL
  } else
    guard(
      !cancel && s.status === 'open',
      'Refresh the payment before continuing.',
    )
}
