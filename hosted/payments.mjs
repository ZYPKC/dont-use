// Verify the exact request before trusting a ride reference. Re-read the
// intent with the site's own key before changing any payment state.
async function stripeHook(req, env) {
  if (req.method !== 'POST') return new Response(null, { status: 405 })
  if (!env.STRIPE_WEBHOOK_SECRET) return new Response(null, { status: 503 })
  const fields = (req.headers.get('stripe-signature') || '')
    .split(',')
    .map((x) => x.trim())
  const stamp = fields.find((x) => /^t=\d+$/.test(x))?.slice(2)
  const reject = () => new Response(null, { status: 400 })
  if (!stamp || Math.abs(Date.now() / 1000 - Number(stamp)) > 300)
    return reject()
  const raw = await req.text()
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(env.STRIPE_WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  let verified = false
  for (const f of fields.filter((x) => /^v1=[0-9a-f]{64}$/.test(x))) {
    const sig = Uint8Array.from(f.slice(3).match(/../g), (x) => parseInt(x, 16))
    if (
      await crypto.subtle.verify(
        'HMAC',
        key,
        sig,
        enc.encode(stamp + '.' + raw),
      )
    ) {
      verified = true
      break
    }
  }
  if (!verified) return reject()
  const event = JSON.parse(raw)
  const obj = event.data?.object
  const ok = () => new Response(null, { status: 200 })
  if (event.livemode !== true || !obj || event.account) return ok()
  if (event.type === 'refund.updated' && obj.payment_intent) {
    const row = await env.DB.prepare(
      "SELECT body FROM trips WHERE json_extract(body,'$.billing.intent')=? LIMIT 1",
    )
      .bind(obj.payment_intent)
      .first()
    if (row) await refreshRefunds(env, JSON.parse(row.body), row.body)
    return ok()
  }
  if (
    ![
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
      'payment_intent.amount_capturable_updated',
    ].includes(event.type) ||
    obj.object !== 'payment_intent' ||
    !obj.metadata?.ride ||
    !obj.id
  )
    return ok()
  const row = await env.DB.prepare('SELECT body FROM trips WHERE id=?')
    .bind(obj.metadata.ride)
    .first()
  if (!row) return ok()
  const t = JSON.parse(row.body)
  if (t.billing?.intent !== obj.id) return ok()
  if (!t.paid)
    await bookings(env, 'driver', true, {
      op: 'settleIntent',
      trip: t.id,
      hook: event,
    })
  // A lost response or duplicate event may retry a queued receipt, never the charge.
  const saved = await env.DB.prepare('SELECT body FROM trips WHERE id=?')
    .bind(t.id)
    .first()
  if (saved && JSON.parse(saved.body).pendingMail?.length) {
    const pending = JSON.parse(await deliverNotice(env, saved.body))
      .pendingMail?.[0]
    if (
      pending &&
      pending.attempts < 10 &&
      pending.created > Date.now() - 23 * 3600000
    )
      return new Response(null, { status: 503 })
  }
  return ok()
}

async function stripeAccount(env) {
  const r = await fetch('https://api.stripe.com/v1/account', {
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET },
    redirect: 'manual',
  })
  const data = await r.json()
  guard(r.ok && data.object === 'account', 'Cannot verify Stripe account.')
  return data
}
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
  // Refund objects omit livemode. Bind them to the verified payment instead.
  if (
    (path === 'refunds' || path.startsWith('refunds/')) &&
    result.object === 'refund' &&
    result.livemode === undefined
  ) {
    guard(
      params
        ? params.charge
          ? result.charge === params.charge
          : result.payment_intent === params.payment_intent
        : path === 'refunds/' + result.id,
      'Refund mismatch.',
    )
  } else if (
    !params &&
    path.startsWith('charges?') &&
    result.object === 'list'
  ) {
    guard(
      result.data.every((c) => c.livemode === true && c.object === 'charge'),
      'Payment mode mismatch',
    )
  } else guard(result.livemode === true, 'Payment mode mismatch')
  return result
}
// Only the authenticated account key selects reusable billing credentials.
async function customerFor(env, owner, person) {
  const db = env.DB,
    id = 'billing:' + owner
  const read = async () =>
    (await db.prepare('SELECT body FROM profiles WHERE id=?').bind(id).first())
      ?.body
  const existing = await read()
  if (existing) return existing
  const customer = await stripe(
    env,
    'customers',
    {
      name: person.name,
      ...(person.email ? { email: person.email } : {}),
      ...(person.phone ? { phone: '+1' + person.phone.slice(-10) } : {}),
      'metadata[account]': owner,
    },
    'customer-' + owner,
  )
  guard(customer.id, 'Unable to create billing profile.')
  await db
    .prepare('INSERT OR IGNORE INTO profiles VALUES (?,?)')
    .bind(id, customer.id)
    .run()
  return read()
}
function recordCapture(t, payment) {
  const charge = payment.latest_charge
  const card = charge?.payment_method_details?.card
  const wallet = card?.wallet?.type
  t.paymentLabel = [
    wallet === 'apple_pay'
      ? 'Apple Pay'
      : wallet === 'google_pay'
        ? 'Google Pay'
        : '',
    card?.brand?.toUpperCase() || 'Card',
    card?.last4 ? '•••• ' + card.last4 : '',
  ]
    .filter(Boolean)
    .join(' · ')
  t.capturedAt = Date.now()
  t.captured = payment.amount_received
  t.paid = true
}
async function checkout(env, t, owner) {
  const customer = owner ? await customerFor(env, owner, t) : null
  const setup = await stripe(
    env,
    'setup_intents',
    {
      'payment_method_types[0]': 'card',
      usage: 'off_session',
      ...(customer ? { customer } : {}),
      'metadata[ride]': t.id,
    },
    t.id + '-setup',
  )
  guard(setup.id && setup.client_secret, 'Card setup unavailable.')
  t.billing = { setup: setup.id, customer }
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
    if (t.billing.customer)
      guard(setup.customer === t.billing.customer, 'Card account mismatch.')
    const customer = t.billing.customer
      ? { id: t.billing.customer }
      : await stripe(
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
        capture_method: 'manual',
        customer: bill.customer,
        payment_method: bill.method,
        'payment_method_types[0]': 'card',
        'metadata[ride]': t.id,
        description: 'ZYPKC private ride',
        ...(env.RESEND_API_KEY && env.RESEND_FROM
          ? {}
          : { receipt_email: t.email }),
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
  return captureAuthorized(env, t, paid)
}
async function captureAuthorized(env, t, paid) {
  const bill = t.billing,
    amount = t.fare + t.tip
  if (paid.status === 'requires_capture') {
    guard(
      paid.id === bill.intent &&
        paid.amount_capturable === amount &&
        paid.currency === 'usd' &&
        paid.customer === bill.customer &&
        paid.metadata?.ride === t.id,
      'Authorization mismatch. Review payment.',
    )
    paid = await stripe(
      env,
      'payment_intents/' + encodeURIComponent(bill.intent) + '/capture',
      { amount_to_capture: amount, 'expand[0]': 'latest_charge' },
      t.id + '-capture',
    )
  }
  guard(
    paid.id === bill.intent &&
      paid.status === 'succeeded' &&
      paid.amount_received === amount,
    'Card authorization required. The ride cannot start.',
  )
  recordCapture(t, paid)
}
async function refundCard(env, t, cents, base, write, reason = '') {
  guard(t.paid && !t.cashReceived && t.billing?.intent, 'No card payment.')
  const prior = t.refunded || 0
  guard(
    Number.isSafeInteger(cents) &&
      cents > 0 &&
      base === prior &&
      cents <= (t.captured ?? t.fare + t.tip) - prior,
    'Check the remaining refundable amount.',
  )
  const payment = await stripe(
    env,
    'payment_intents/' + encodeURIComponent(t.billing.intent),
  )
  guard(
    payment.id === t.billing.intent &&
      payment.status === 'succeeded' &&
      payment.amount_received === (t.captured ?? t.fare + t.tip) &&
      payment.currency === 'usd' &&
      payment.metadata?.ride === t.id,
    'Check the original payment.',
  )
  if (!t.refundRequest) {
    t.refundRequest = { cents, base, reason }
    await write()
  }
  guard(
    t.refundRequest.cents === cents && t.refundRequest.base === base,
    'Resume the previous refund first.',
  )
  const result = await stripe(
    env,
    'refunds',
    {
      payment_intent: t.billing.intent,
      amount: cents,
      'metadata[ride]': t.id,
    },
    t.id + '-refund-' + base + '-' + cents + '-' + (t.refunds?.length || 0),
  )
  guard(
    result.id &&
      result.payment_intent === t.billing.intent &&
      result.amount === cents &&
      ['succeeded', 'pending'].includes(result.status),
    'Refund needs review in Stripe.',
  )
  t.refunded = prior + cents
  t.refundStatus = result.status
  ;(t.refunds ??= []).push({
    id: result.id,
    cents,
    status: result.status,
    time: result.created ? result.created * 1000 : Date.now(),
    reason:
      t.status === 'refunding'
        ? 'Ride cancellation'
        : t.refundRequest.reason || 'Driver refund',
  })
  delete t.refundRequest
}
async function refundRide(env, t, free, write) {
  t.captured ??= t.fare + t.tip
  const prior = t.refunded || 0
  const remaining = (free ? t.captured : t.tip) - prior
  if (remaining > 0) await refundCard(env, t, remaining, prior, write)
}
async function createPickupPayment(env, t, owner, saved) {
  const customer =
    saved?.customer ||
    (await customerFor(env, 'direct:' + (t.contactId || owner), t))
  const payment = await stripe(
    env,
    'payment_intents',
    {
      currency: 'usd',
      amount: t.fare + t.tip,
      customer,
      'payment_method_types[0]': 'card',
      'metadata[ride]': t.id,
      description: 'ZYPKC ride with Brent',
    },
    t.id +
      '-fare-' +
      (t.attempt || 0) +
      '-' +
      (t.fare + t.tip) +
      '-' +
      (saved?.id || 'new'),
  )
  guard(payment.id && payment.client_secret, 'Payment link unavailable.')
  if (t.cash && t.billing) t.pickupBackup = t.billing
  t.billing = { intent: payment.id, customer }
  t.paymentURL =
    'https://zypkc.com/pay#' + encodeURIComponent(payment.client_secret)
}
async function reconcilePickup(env, t, cancel = false) {
  if (t.billing.intent) {
    const path = 'payment_intents/' + encodeURIComponent(t.billing.intent)
    let payment = await stripe(env, path + '?expand[]=latest_charge')
    guard(
      payment.id === t.billing.intent &&
        (!t.billing.customer || payment.customer === t.billing.customer) &&
        payment.amount === t.fare + t.tip &&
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
      guard(payment.amount_received === t.fare + t.tip, 'Payment incomplete.')
      recordCapture(t, payment)
      t.cash = false
      delete t.pickupBackup
      delete t.paymentURL
    } else if (payment.status === 'canceled') {
      t.billing = t.pickupBackup
      delete t.pickupBackup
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
    t.captured = t.fare
    t.paid = true
    delete t.paymentURL
  } else
    guard(
      !cancel && s.status === 'open',
      'Refresh the payment before continuing.',
    )
}
async function rideWallets(db, t, owner) {
  const phone = t.phone.replace(/\D/g, '').slice(-10)
  if (!/^\d{10}$/.test(phone)) return []
  const profiles = t.direct
    ? (
        await db
          .prepare(
            "SELECT id,body FROM profiles WHERE length(id)=64 AND id NOT GLOB '*[^0-9a-f]*' AND CASE WHEN json_valid(body) THEN substr(json_extract(body,'$.phone'),-10)=? ELSE 0 END",
          )
          .bind(phone)
          .all()
      ).results
    : [
        await db
          .prepare('SELECT id,body FROM profiles WHERE id=?')
          .bind(owner)
          .first(),
      ].filter(Boolean)
  if (t.contactId) {
    const contact = await db
      .prepare('SELECT body FROM driver_contacts WHERE id=? AND phone=?')
      .bind(t.contactId, phone)
      .first()
    if (contact)
      profiles.push({ id: 'contact:' + t.contactId, body: contact.body })
  }
  return profiles.flatMap((row) => {
    const u = JSON.parse(row.body)
    return u.blocked
      ? []
      : [{ id: row.id, name: u.name, email: u.email || '', phone: u.phone }]
  })
}
async function driverWallet(env, b) {
  const owner = b.account
  guard(
    typeof owner === 'string' &&
      /^(?:[0-9a-f]{64}|contact:[a-f0-9-]{36})$/.test(owner),
    'Select a saved rider.',
  )
  const action = {
    driverCards: 'cards',
    driverAddCard: 'addCard',
    driverSaveCard: 'saveCard',
    driverRemoveCard: 'removeCard',
  }[b.op]
  guard(action)
  return cardAccount(
    env,
    owner,
    { op: action, card: b.card, setup: b.setup },
    true,
  )
}
async function cardAccount(env, owner, b, byDriver = false) {
  const contact = typeof owner === 'string' && owner.startsWith('contact:')
  guard(!contact || byDriver)
  const db = env.DB
  const user = JSON.parse(
    (
      await db
        .prepare(
          contact
            ? 'SELECT body FROM driver_contacts WHERE id=?'
            : 'SELECT body FROM profiles WHERE id=?',
        )
        .bind(contact ? owner.slice(8) : owner)
        .first()
    )?.body || 'null',
  )
  guard(user && !user.blocked, 'Sign in to manage cards.')
  const key = 'cards:' + owner
  const prior = (
    await db.prepare('SELECT body FROM profiles WHERE id=?').bind(key).first()
  )?.body
  const cards = JSON.parse(prior || '[]')
  const selected = cards.find((c) => c.id === b.card)
  const view = () =>
    answer({
      cards: cards.map(({ id, brand, last4, exp }) => ({
        id,
        brand,
        last4,
        exp,
      })),
    })
  if (b.op === 'cards') return view()
  if (b.op === 'request') {
    guard(selected, 'Select a current card.')
    return { customer: selected.customer, method: selected.method, saved: true }
  }
  if (b.op === 'addCard') {
    guard(
      cards.length < 10 && (byDriver || b.consent === true),
      'Confirm card storage. Limit 10 cards.',
    )
    if (byDriver)
      guard(
        env.STRIPE_PUBLIC?.startsWith('pk_live_'),
        'Live card setup unavailable.',
      )
    const nonce = uid()
    const customer = await customerFor(env, owner, user)
    const setup = await stripe(
      env,
      'setup_intents',
      {
        'payment_method_types[0]': 'card',
        usage: 'off_session',
        customer,
        'metadata[account]': owner,
        'metadata[nonce]': nonce,
        'metadata[source]': byDriver ? 'driver' : 'rider',
      },
      nonce + '-add',
    )
    return answer({
      secret: setup.client_secret,
      setup: setup.id,
      pk: byDriver ? env.STRIPE_PUBLIC : undefined,
    })
  }
  if (b.op === 'saveCard') {
    guard(/^seti_[A-Za-z0-9]+$/.test(b.setup))
    const setup = await stripe(
      env,
      'setup_intents/' + b.setup + '?expand[]=payment_method',
    )
    const method = setup.payment_method
    guard(
      setup.status === 'succeeded' &&
        setup.usage === 'off_session' &&
        setup.metadata?.account === owner &&
        (!byDriver ||
          (setup.metadata.source === 'driver' &&
            setup.customer &&
            setup.id === b.setup)) &&
        method?.type === 'card' &&
        method.card?.last4,
      'Verify your card first.',
    )
    if (cards.some((c) => c.method === method.id)) return view()
    guard(cards.length < 10)
    if (setup.customer)
      guard(
        setup.customer === (await customerFor(env, owner, user)) &&
          method.customer === setup.customer,
        'Card account mismatch.',
      )
    const customer = setup.customer
      ? { id: setup.customer }
      : await stripe(
          env,
          'customers',
          {
            payment_method: method.id,
            'metadata[account]': owner,
          },
          b.setup + '-account',
        )
    const c = method.card
    cards.push({
      id: uid(),
      customer: customer.id,
      method: method.id,
      brand: c.brand,
      last4: c.last4,
      exp: c.exp_month + '/' + c.exp_year,
      consent: setup.created,
      source: byDriver ? 'driver' : 'rider',
    })
  } else {
    guard(selected)
    cards.splice(cards.indexOf(selected), 1)
    if (b.op === 'defaultCard') cards.unshift(selected)
    else guard(b.op === 'removeCard')
  }
  const saved = prior
    ? await db
        .prepare(
          'UPDATE profiles SET body=? WHERE id=? AND body=? AND EXISTS (SELECT 1 FROM ' +
            (contact ? 'driver_contacts' : 'profiles') +
            ' WHERE id=?)',
        )
        .bind(
          JSON.stringify(cards),
          key,
          prior,
          contact ? owner.slice(8) : owner,
        )
        .run()
    : await db
        .prepare(
          'INSERT OR IGNORE INTO profiles SELECT ?,? WHERE EXISTS (SELECT 1 FROM ' +
            (contact ? 'driver_contacts' : 'profiles') +
            ' WHERE id=?)',
        )
        .bind(key, JSON.stringify(cards), contact ? owner.slice(8) : owner)
        .run()
  guard(saved.meta.changes, 'Card list changed. Refresh and try again.')
  return view()
}
async function refreshRefunds(env, t, original) {
  const waiting = (t.refunds || []).filter((r) =>
    ['pending', 'requires_action'].includes(r.status),
  )
  if (!waiting.length || !t.billing?.intent) return
  let changed = false
  for (const entry of waiting.slice(0, 5)) {
    const current = await stripe(env, 'refunds/' + encodeURIComponent(entry.id))
    guard(
      current.id === entry.id &&
        current.amount === entry.cents &&
        current.payment_intent === t.billing.intent,
      'Unexpected refund details.',
    )
    if (current.status !== entry.status) {
      entry.status = current.status
      if (['failed', 'canceled'].includes(entry.status))
        t.refunded -= entry.cents
      changed = true
    }
  }
  if (changed) {
    t.refundStatus =
      t.refunds.find((r) => ['pending', 'requires_action'].includes(r.status))
        ?.status || t.refunds.at(-1).status
    const result = await env.DB.prepare(
      'UPDATE trips SET body=? WHERE id=? AND body=?',
    )
      .bind(JSON.stringify(t), t.id, original)
      .run()
    guard(result.meta.changes, 'Ride changed. Refresh payments.')
  }
}
function chargeSummary(c) {
  const card =
    c.payment_method_details?.card || c.payment_method_details?.card_present
  return {
    id: c.id,
    created: c.created * 1000,
    amount: c.amount_captured,
    refunded: c.amount_refunded,
    payer: [
      c.billing_details?.name,
      c.billing_details?.email || c.receipt_email,
      c.description,
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 240),
    method: card ? [card.brand, '••••', card.last4].join(' ') : 'Card',
    intent: c.payment_intent || '',
    disputed: !!c.disputed,
  }
}
function eligibleCharge(c) {
  return (
    c.object === 'charge' &&
    c.status === 'succeeded' &&
    c.paid &&
    c.captured &&
    c.amount_captured > 0 &&
    c.currency === 'usd' &&
    !c.metadata?.ride &&
    ['card', 'card_present'].includes(c.payment_method_details?.type)
  )
}
async function outsideStripe(env, b) {
  const db = env.DB,
    valid = (id) => typeof id === 'string' && /^ch_[a-zA-Z0-9]{1,100}$/.test(id)
  const phone = String(b.phone || '')
  guard(/^\d{10}$/.test(phone))
  const contact = await contactFor(db, phone)
  const customer = contact || 'tel:' + phone
  if (b.op === 'stripeBrowse') {
    guard(!b.after || valid(b.after))
    const page = await stripe(
      env,
      'charges?limit=50' + (b.after ? '&starting_after=' + b.after : ''),
    )
    const candidates = page.data.filter(eligibleCharge)
    const existing = await db
      .prepare(
        `SELECT charge AS id FROM linked_charges WHERE charge IN (SELECT value FROM json_each(?))
      UNION SELECT json_extract(body,'$.billing.intent') AS id FROM trips WHERE json_extract(body,'$.billing.intent') IN (SELECT value FROM json_each(?))`,
      )
      .bind(
        JSON.stringify(candidates.map((c) => c.id)),
        JSON.stringify(candidates.map((c) => c.payment_intent).filter(Boolean)),
      )
      .all()
    const taken = new Set(existing.results.map((x) => x.id))
    return answer({
      items: candidates
        .filter((c) => !taken.has(c.id) && !taken.has(c.payment_intent))
        .map(chargeSummary),
      next: page.has_more ? page.data.at(-1)?.id : null,
    })
  }
  if (b.op === 'stripeLinked') {
    const rows = await db
      .prepare(
        'SELECT body FROM linked_charges WHERE customer IN (?,?) ORDER BY created DESC',
      )
      .bind(customer, 'tel:' + phone)
      .all()
    return answer({ items: rows.results.map((r) => JSON.parse(r.body)) })
  }
  guard(valid(b.charge))
  if (b.op === 'stripeLink') {
    const c = await stripe(env, 'charges/' + b.charge)
    guard(
      c.id === b.charge && eligibleCharge(c) && c.amount_captured === b.amount,
      'Charge changed. Refresh Stripe.',
    )
    const item = chargeSummary(c)
    const saved = await db
      .prepare(
        `INSERT OR IGNORE INTO linked_charges SELECT ?,?,?,? WHERE NOT EXISTS
      (SELECT 1 FROM trips WHERE json_extract(body,'$.billing.intent')=?)`,
      )
      .bind(
        item.id,
        customer,
        item.created,
        JSON.stringify(item),
        item.intent || null,
      )
      .run()
    guard(saved.meta.changes, 'Already linked to a customer or ride.')
    return answer(item)
  }
  const linked = await db
    .prepare(
      'SELECT customer FROM linked_charges WHERE charge=? AND customer IN (?,?)',
    )
    .bind(b.charge, customer, 'tel:' + phone)
    .first()
  guard(linked, 'Check the selected customer.')
  const read = async () => {
    const c = await stripe(env, 'charges/' + b.charge + '?expand[]=refunds')
    guard(c.id === b.charge && eligibleCharge(c), 'Check the charge in Stripe.')
    const item = chargeSummary(c)
    item.refunds = (c.refunds?.data || []).map((r) => ({
      id: r.id,
      amount: r.amount,
      status: r.status,
    }))
    await db
      .prepare('UPDATE linked_charges SET body=? WHERE charge=?')
      .bind(JSON.stringify(item), item.id)
      .run()
    return item
  }
  const current = await read()
  if (b.op === 'stripeReturn') {
    guard(
      !current.disputed &&
        current.refunded === b.base &&
        Number.isSafeInteger(b.cents) &&
        b.cents > 0 &&
        b.cents <= current.amount - current.refunded &&
        !current.refunds.some((r) =>
          ['pending', 'requires_action'].includes(r.status),
        ),
      'Refund balance changed or unavailable. Refresh the charge.',
    )
    const result = await stripe(
      env,
      'refunds',
      { charge: current.id, amount: b.cents },
      'linked-' + current.id + '-' + b.base + '-' + current.refunds.length,
    )
    guard(
      result.charge === current.id &&
        result.amount === b.cents &&
        !['failed', 'canceled'].includes(result.status),
      'Check the refund in Stripe.',
    )
    return answer(await read())
  }
  return answer(current)
}
