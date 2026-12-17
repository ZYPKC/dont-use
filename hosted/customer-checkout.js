const $ = (id) => document.getElementById(id)
window.beginCheckout = async (pk, secret, rider, amount) => {
  const notify = (state) =>
    window.webkit.messageHandlers.checkout.postMessage(state)
  const form = document.querySelector('form')
  const button = $('submit')
  if (!form.hidden || !window.webkit?.messageHandlers?.checkout) return
  configPromise = Promise.resolve({ pk })
  $('rider').textContent = rider
  $('holder').value = rider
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
        const name = $('holder').value.trim()
        if (!name) throw Error('Enter the cardholder name.')
        const details = billing({ name }, fields)
        const result = amount
          ? await fields.stripe.confirmCardPayment(secret, details)
          : await fields.stripe.confirmCardSetup(secret, details)
        if (result.error) throw Error(result.error.message)
        const intent = amount ? result.paymentIntent : result.setupIntent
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
