const $ = (s) => document.getElementById(s)
const admin = location.pathname === '/driver' || location.hash === '#driver'
let key = admin ? localStorage.driverKey : '',
  s = {},
  busy = false,
  stamp = ''
const id = (localStorage.riderId ||= crypto.randomUUID())
const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const btn = (name, op, arg = '') =>
  `<button type="button" data-op="${op}" data-arg="${esc(arg)}">${name}</button>`
function draw() {
  $('badge').textContent = s.driver
    ? 'DRIVER'
    : s.joined
      ? 'PASSENGER ' + s.num
      : 'WITH DRIVER BRENT'
  const access = s.driver || (s.joined && !s.disabled),
    t = s.now
  $('controls').innerHTML = s.driver
    ? `<h2>${s.service ? 'Service active' : 'Off duty'}</h2>${btn(s.service ? 'End service' : 'Start service', 'service')}${s.service ? btn('End ride', 'end') + btn(s.disabled ? 'Enable controls' : 'Disable controls', 'disable') : ''}${btn('Sign out', 'logout')}`
    : s.joined
      ? `<h3>Welcome aboard.</h3><p>${s.disabled ? 'Controls paused by driver.' : 'Choose a song below. Your request plays through Brent’s phone.'}</p>`
      : `<h3>Welcome aboard.</h3><p>${s.service ? 'Join the music queue without an account.' : 'Music opens when Brent starts service.'}</p>${btn('Join music', 'join')}`
  $('search').hidden = !access
  if (!access) $('results').innerHTML = ''
  $('player').innerHTML =
    s.driver || s.joined
      ? `<section class="card"><small>Now playing</small><h2>${t ? esc(t.title) : 'Choose a song'}</h2>${t ? esc(t.artist) : ''}<div class="row">${t && access && (s.driver || t.num === s.num) ? btn(s.paused ? 'Play' : 'Pause', 'pause', t.qid) + btn('Skip', 'skip', t.qid) : ''}</div></section>`
      : ''
  $('queue').innerHTML =
    (s.queue?.length
      ? '<h2>Up next</h2>' +
        s.queue
          .map(
            (x) =>
              `<div class="track"><b>${esc(x.title)} · ${x.num || 'Brent'}</b>${s.driver ? btn('Move up', 'up', x.qid) : ''}${access && (s.driver || s.num === x.num) ? btn('Remove', 'remove', x.qid) : ''}</div>`,
          )
          .join('')
      : '') +
    (s.driver
      ? s.people
          .map(
            (n) =>
              `<div class="track">Passenger ${n} ${btn('Disconnect', 'kick', n)}</div>`,
          )
          .join('')
      : '')
  if (s.driver && window.webkit?.messageHandlers?.player) {
    const event = {
      id: t?.id || '',
      qid: t?.qid || '',
      paused: s.paused,
      epoch: s.epoch,
    }
    if (stamp !== JSON.stringify(event)) {
      window.webkit.messageHandlers.player.postMessage(event)
      stamp = JSON.stringify(event)
    }
  }
}
async function showOffline() {
  s = { service: false }
  draw()
}
function login() {
  $('controls').innerHTML =
    '<form id="login"><label>Driver access code<input id="key" type="password" required></label><button>Connect</button></form>'
  $('login').onsubmit = (e) => {
    e.preventDefault()
    key = $('key').value.trim()
    send('state')
  }
}
async function send(op, extra = {}) {
  if (admin && !key) return login()
  if (busy && op === 'state') return
  busy = true
  try {
    const r = await fetch('/api', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Rider': id,
        ...(key ? { 'X-Driver-Key': key } : {}),
      },
      body: JSON.stringify({ op, epoch: s.epoch, ...extra }),
    })
    const data = await r.json()
    if (r.status === 401) {
      key = ''
      delete localStorage.driverKey
      login()
    }
    if (!r.ok) {
      if (op === 'join') await showOffline()
      throw Error(data.error)
    }
    if (data.driver) localStorage.driverKey = key
    if (op !== 'state' || data.service) $('error').textContent = ''
    if (data.songs)
      $('results').innerHTML =
        data.songs
          .map(
            (x) =>
              `<div class="track"><b>${esc(x.title)}<br>${esc(x.artist)}</b>${btn(data.now ? 'Queue' : 'Play', 'add', x.id)}</div>`,
          )
          .join('') || 'No matches'
    if (op === 'add' || op === 'addPlaylist') {
      $('results').innerHTML = ''
      $('term').value = ''
      $('player').scrollIntoView()
    }
    s = data
    draw()
  } catch (e) {
    $('error').textContent = e.message
  } finally {
    busy = false
  }
}
function liveMusic(input, results, render) {
  let timer,
    version = 0
  function update(immediate = false) {
    const term = input.value.trim(),
      v = ++version
    clearTimeout(timer)
    results.replaceChildren()
    if (term.length < 2) return
    timer = setTimeout(
      async () => {
        try {
          const r = await rideCall('catalog', { term })
          if (v !== version || input.value.trim() !== term) return
          render(r)
          if (!results.children.length) results.textContent = 'No matches'
        } catch (e) {
          if (v === version) results.textContent = e.message
        }
      },
      immediate ? 0 : 260,
    )
  }
  input.addEventListener('input', () => update())
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      update(true)
    }
  })
  return () => update(true)
}
const findMusic = liveMusic($('term'), $('results'), ({ songs, playlists }) => {
  if (!(s.driver || s.joined)) return
  const section = (name, list, op) =>
    list.length
      ? '<h3>' +
        name +
        '</h3>' +
        list
          .map(
            (x) =>
              '<div class="track"><b>' +
              esc(x.title) +
              '<br>' +
              esc(x.artist) +
              '</b>' +
              btn(
                op === 'addPlaylist'
                  ? 'Add playlist'
                  : s.now
                    ? 'Queue'
                    : 'Play',
                op,
                x.id,
              ) +
              '</div>',
          )
          .join('')
      : ''
  $('results').innerHTML =
    section('Apple Music playlists', playlists, 'addPlaylist') +
    section('Songs', songs, 'add')
})
$('search').onsubmit = (e) => {
  e.preventDefault()
  findMusic()
}
document.onclick = (e) => {
  const b = e.target.closest('[data-op]')
  if (!b) return
  const { op, arg } = b.dataset
  if (op === 'logout') {
    delete localStorage.driverKey
    location.href = '/'
    return
  }
  send(op, { id: arg, qid: arg, num: Number(arg) })
}
window.trackEnded = (qid) => send('finished', { qid })
send(location.pathname === '/scan' ? 'join' : 'state')
setInterval(() => {
  if (!document.hidden && (!admin || key)) send('state')
}, 2500)
