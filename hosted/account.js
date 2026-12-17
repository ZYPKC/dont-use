let riderProfile,
  chosenSongs = []
const profileForm = $('profile')
function displaySongs() {
  $('favorites').innerHTML = chosenSongs
    .map(
      (s, i) =>
        '<li>' +
        esc(s.title + ' · ' + s.artist) +
        '<button type="button" class="quiet" data-remove="' +
        i +
        '">Remove</button></li>',
    )
    .join('')
}
function showProfile(p) {
  riderProfile = p
  if (!p) return
  $('workAddress').hidden = false
  $('accountTexts').checked = !!p.smsConsent?.optedIn
  for (const field of ['name', 'phone', 'email', 'home', 'work']) {
    profileForm.elements[field].value = p[field] || ''
    if (form.elements[field] && !form.elements[field].value)
      form.elements[field].value = p[field]
  }
  syncSmsOptions()
  window.savedAddresses = [p.home, p.work]
  chosenSongs = [...(p.songs || [])]
  displaySongs()
  $('playOption').hidden = !chosenSongs.length
  $('signed').hidden = false
  rideCall('cards')
    .then(renderCards)
    .catch((e) => ($('cardMessage').textContent = e.message))
  $('account').textContent = 'My account · ' + p.name.split(' ')[0]
  $('saveAccount').textContent = 'Save changes'
}
if (isScan) {
  $('account').textContent = 'Sign Up for a ZYPKC Account'
}
$('account').hidden = admin
if (!admin)
  rideCall('profile')
    .then((x) => showProfile(x.profile))
    .catch(() => {})
$('account').onclick = () => $('settings').showModal()
$('dismiss').onclick = () => $('settings').close()
$('signin').onclick = async () => {
  const code = $('access').value.trim()
  if (!/^[a-f0-9-]{36}$/.test(code))
    return alert('Enter your private rider code.')
  const response = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rider': code },
    body: JSON.stringify({ op: 'profile' }),
  })
  if (!(await response.json()).profile) return alert('Check your rider code.')
  localStorage.riderId = code
  location.replace(isScan ? '/scan' : '/')
}
$('signout').onclick = () => {
  if (confirm('Keep your private code to sign in again. Sign out?')) {
    delete localStorage.riderId
    location.replace('/')
  }
}
$('copyCode').onclick = async () => {
  try {
    await navigator.clipboard.writeText(id)
    alert('Private code copied. Save it in your password manager.')
  } catch {
    prompt('Copy your private code', id)
  }
}
profileForm.onsubmit = async (e) => {
  e.preventDefault()
  try {
    const data = await rideCall('saveProfile', {
      ...Object.fromEntries(new FormData(profileForm)),
      accountTexts: $('accountTexts').checked,
      source: location.pathname,
    })
    showProfile(data.profile)
    $('signed').scrollIntoView()
    alert('Account saved. Copy your private code to sign in on other devices.')
  } catch (e) {
    alert(e.message)
  }
}
profileForm.elements.phone.addEventListener('input', () => {
  $('accountTexts').checked = false
})
$('manageMusic').onclick = () => {
  chosenSongs = [...(riderProfile.songs || [])]
  displaySongs()
  $('libraryMessage').textContent = ''
  $('musicLibrary').showModal()
}
$('closeLibrary').onclick = () => $('musicLibrary').close()
$('saveMusic').onclick = async () => {
  $('saveMusic').disabled = true
  try {
    const data = await rideCall('saveMusic', {
      songs: chosenSongs.map((x) => x.id),
    })
    riderProfile.songs = data.songs
    $('playOption').hidden = !data.songs.length
    $('musicLibrary').close()
  } catch (e) {
    $('libraryMessage').textContent = e.message
  } finally {
    $('saveMusic').disabled = false
  }
}
$('findSong').onclick = liveMusic(
  $('songQuery'),
  $('songResults'),
  ({ songs, playlists }) => {
    const box = $('songResults')
    function showTracks(list) {
      for (const song of list) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'songRow artist'
        el.innerHTML = musicInfo(song) + '<span>＋</span>'
        el.onclick = () => {
          if (chosenSongs.length >= 25)
            return alert('Up to 25 songs per playlist.')
          chosenSongs.push(song)
          displaySongs()
          el.disabled = true
        }
        box.append(el)
      }
    }
    for (const p of playlists) {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'songRow artist'
      el.innerHTML = musicInfo(p) + '<span>›</span>'
      el.onclick = async () => {
        try {
          const result = await rideCall('playlistTracks', { id: p.id })
          if (!el.isConnected) return
          box.replaceChildren()
          showTracks(result.songs)
        } catch (e) {
          alert(e.message)
        }
      }
      box.append(el)
    }
    showTracks(songs)
  },
)
$('favorites').onclick = (e) => {
  if (e.target.dataset.remove !== undefined) {
    chosenSongs.splice(Number(e.target.dataset.remove), 1)
    displaySongs()
  }
}
$('addDate').onclick = () => {
  const row = document.createElement('div')
  row.innerHTML =
    '<label>Additional pickup · Central<input type="datetime-local" required></label><label><input type="checkbox">Return trip</label><button class="quiet" type="button">Remove pickup</button>'
  row.querySelector('button').onclick = () => {
    row.remove()
    form.oninput()
  }
  $('dates').append(row)
  form.oninput()
}
function repeatDates(b) {
  const events = [
    { date: b.pickup, reverse: false },
    ...Array.from($('dates').children, (x) => ({
      date: x.querySelector('input').value,
      reverse: x.querySelector('[type=checkbox]').checked,
    })),
  ]
  const extra = []
  for (let week = 0; week <= Number(b.weeks); week++)
    for (const item of events) {
      if (!week && item === events[0]) continue
      const date = new Date(Date.parse(item.date + 'Z') + week * 604800000)
        .toISOString()
        .slice(0, 16)
      extra.push({ time: central(date), reverse: item.reverse })
    }
  return extra
}
setInterval(async () => {
  if (document.hidden || !tripList.children.length || sheet.open) return
  try {
    await rideCall('trips')
  } catch {}
}, 20000)
if (!admin && location.pathname === '/book' && location.hash.length > 1) {
  try {
    const link = JSON.parse(decodeURIComponent(location.hash.slice(1)))
    for (const field of ['from', 'to', 'pickup', 'count'])
      form.elements[field].value = link[field]
    for (const value of link.stops.slice(0, 8)) {
      $('addStop').click()
      $('stops').lastElementChild.querySelector('input').value = value
    }
    history.replaceState(null, '', '/book')
  } catch {}
}
function renderCards({ cards }) {
  const box = $('myCards'),
    select = $('savedCard')
  box.replaceChildren()
  select.replaceChildren()
  cards.forEach((card, index) => {
    const title =
      card.brand.toUpperCase() +
      ' •••• ' +
      card.last4 +
      ' · ' +
      card.exp +
      (index ? '' : ' · Default')
    select.add(new Option(title, card.id))
    const row = document.createElement('article')
    row.className = 'card'
    row.textContent = title
    const buttons = document.createElement('div')
    buttons.className = 'row'
    for (const op of index ? ['defaultCard', 'removeCard'] : ['removeCard']) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'quiet'
      button.textContent = op === 'removeCard' ? 'Remove' : 'Make default'
      button.onclick = async () => {
        if (
          op === 'removeCard' &&
          !confirm(
            'Remove this card from future choices? Existing bookings keep their payment method.',
          )
        )
          return
        button.disabled = true
        try {
          renderCards(await rideCall(op, { card: card.id }))
        } catch (e) {
          $('cardMessage').textContent = e.message
          button.disabled = false
        }
      }
      buttons.append(button)
    }
    row.append(buttons)
    box.append(row)
  })
  select.add(new Option('Use a new card', ''))
  $('savedLabel').hidden = !cards.length
  select.onchange()
}
$('savedCard').onchange = () => {
  $('cardFields').hidden = Boolean($('savedCard').value)
  $('authorize').checked = false
  setupAttempt = null
}
let accountCard
$('cardEditor').ontoggle = async () => {
  if (!$('cardEditor').open || accountCard) return
  try {
    const stripe = await cardProcessor()
    accountCard = stripe.elements().create('card', {
      disableLink: true,
      style: { base: { color: '#fff', fontSize: '16px' } },
    })
    accountCard.mount('#newCard')
  } catch (e) {
    $('cardMessage').textContent = e.message
  }
}
let pendingCard
$('saveCard').onclick = async () => {
  const msg = $('cardMessage')
  if (!accountCard || !$('storeCard').checked) {
    msg.textContent = 'Enter the card and confirm storage.'
    return
  }
  $('saveCard').disabled = true
  try {
    const stripe = await cardProcessor()
    msg.textContent = 'Verifying card…'
    if (!pendingCard) {
      const setup = await rideCall('addCard', { consent: true })
      const intent = await confirmCard(
        stripe,
        setup.secret,
        {
          payment_method: { card: accountCard },
        },
        'save',
      )
      if (intent?.status !== 'succeeded')
        throw Error('Your card still needs verification.')
      pendingCard = setup.setup
    }
    renderCards(await rideCall('saveCard', { setup: pendingCard }))
    pendingCard = null
    accountCard.clear()
    $('storeCard').checked = false
    $('cardEditor').open = false
    msg.textContent = 'Card saved.'
  } catch (e) {
    msg.textContent = e.message
  } finally {
    $('saveCard').disabled = false
  }
}
