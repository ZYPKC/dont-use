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
  const customer = await stripe(
    env,
    'customers',
    {
      email: t.email,
      name: t.name,
      phone: '+1' + t.phone.slice(-10),
      'metadata[ride]': t.id,
    },
    t.id + '-customer',
  )
  const root = 'https://zypkc.com/'
  const session = await stripe(
    env,
    'checkout/sessions',
    {
      mode: 'setup',
      currency: 'usd',
      customer: customer.id,
      'payment_method_types[0]': 'card',
      client_reference_id: t.id,
      'setup_intent_data[metadata][ride]': t.id,
      'custom_text[submit][message]': t.cash
        ? 'Pay cash at pickup. Your backup card covers a late cancellation fee of $' +
          (t.fare / 100).toFixed(2) +
          '.'
        : t.series
          ? 'Authorize the listed rides. First charge on approval, later rides on each pickup date. Total $' +
            (t.total / 100).toFixed(2) +
            '.'
          : 'Authorize $' +
            ((t.fare + t.tip) / 100).toFixed(2) +
            ' for your ride when Brent approves.',
      success_url: root + '?confirmed=' + t.id,
      cancel_url: root + '?canceled=' + t.id,
      expires_at: String(Math.floor(t.consent / 1000) + 3600),
    },
    t.id + '-checkout',
  )
  guard(
    session.url?.startsWith('https://checkout.stripe.com/'),
    'Secure checkout unavailable',
  )
  t.billing = { customer: customer.id, session: session.id }
  return session.url
}
async function confirmSetup(env, t) {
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
      s.customer === t.billing.customer,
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
