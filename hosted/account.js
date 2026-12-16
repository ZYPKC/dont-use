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
  for (const field of ['name', 'phone', 'email', 'home', 'work']) {
    profileForm.elements[field].value = p[field] || ''
    if (form.elements[field] && !form.elements[field].value)
      form.elements[field].value = p[field]
  }
  window.savedAddresses = [p.home, p.work]
  chosenSongs = p.songs || []
  displaySongs()
  $('playOption').hidden = !chosenSongs.length
  $('signed').hidden = false
  $('account').textContent = 'My account · ' + p.name.split(' ')[0]
  $('saveAccount').textContent = 'Save changes'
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
  location.replace('/')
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
      songs: chosenSongs.map((s) => s.id),
    })
    showProfile(data.profile)
    $('signed').scrollIntoView()
    alert('Account saved. Copy your private code to sign in on other devices.')
  } catch (e) {
    alert(e.message)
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
