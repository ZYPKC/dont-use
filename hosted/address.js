let addressCount = 0
function addressInput(input) {
  if (input.dataset.ready) return
  input.dataset.ready = '1'
  const box = document.createElement('div')
  box.className = 'addressChoices'
  box.id = 'addresses-' + ++addressCount
  box.hidden = true
  box.setAttribute('role', 'listbox')
  input.after(box)
  input.autocomplete = 'off'
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-controls', box.id)
  input.setAttribute('aria-autocomplete', 'list')
  input.setAttribute('aria-expanded', 'false')
  let timer,
    version = 0,
    active = -1
  function hide() {
    clearTimeout(timer)
    version++
    active = -1
    box.hidden = true
    box.replaceChildren()
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  function show(values) {
    box.replaceChildren()
    active = -1
    for (const value of new Set(values)) {
      const option = document.createElement('button')
      option.type = 'button'
      option.tabIndex = -1
      option.id = box.id + '-' + box.children.length
      option.setAttribute('role', 'option')
      option.textContent = value
      option.onmousedown = (e) => e.preventDefault()
      option.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        input.value = value
        hide()
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        hide()
        input.blur()
      }
      box.append(option)
    }
    box.hidden = !box.children.length
    input.setAttribute('aria-expanded', String(!box.hidden))
  }
  function search() {
    hide()
    const v = version,
      term = input.value.trim()
    const places = (window.savedAddresses || []).filter(
      (x) => x && x.toLowerCase().includes(term.toLowerCase()),
    )
    if (places.length) show(places)
    if (term.length < 2) return
    timer = setTimeout(async () => {
      try {
        const result = await rideCall('suggest', { term })
        if (v === version && document.activeElement === input)
          show([...places, ...result.choices])
      } catch {
        if (v === version && !places.length) hide()
      }
    }, 160)
  }
  input.addEventListener('focus', search)
  input.addEventListener('input', search)
  input.addEventListener('blur', () =>
    setTimeout(() => {
      if (document.activeElement !== input) hide()
    }, 250),
  )
  input.addEventListener('keydown', (e) => {
    if (box.hidden) return
    if (e.key === 'Escape') {
      e.preventDefault()
      hide()
      return
    }
    if (e.key === 'Enter' && active >= 0) {
      e.preventDefault()
      box.children[active].click()
      return
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    active =
      (active + (e.key === 'ArrowDown' ? 1 : -1) + box.children.length) %
      box.children.length
    Array.from(box.children).forEach((x, i) =>
      x.setAttribute('aria-selected', String(i === active)),
    )
    const el = box.children[active]
    input.setAttribute('aria-activedescendant', el.id)
    el.scrollIntoView({ block: 'nearest' })
  })
}
document.querySelectorAll('input.address').forEach(addressInput)
document.addEventListener('focusin', (e) => {
  if (e.target.matches('input.address') && !e.target.dataset.ready)
    addressInput(e.target)
})
$('addStop').onclick = () => {
  if ($('stops').children.length >= 8) return
  const row = document.createElement('div')
  row.innerHTML =
    '<label>Stop<input class="address" name="stop" required></label><button type="button" class="quiet">Remove stop</button>'
  const input = row.querySelector('input')
  row.querySelector('button').onclick = () => {
    row.remove()
    form.oninput()
  }
  $('stops').append(row)
  addressInput(input)
  form.oninput()
  input.focus()
}
