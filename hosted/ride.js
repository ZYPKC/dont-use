const $ = (s) => document.getElementById(s)
const admin = location.pathname === '/driver' || location.hash === '#driver'
let key = admin ? localStorage.driverKey : '',
  s = {},
  busy = false,
  stamp = ''
const id = (localStorage.riderId ||= crypto.randomUUID())
let scanEpoch
const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const btn = (name, op, arg = '') =>
  `<button type="button" data-op="${op}" data-arg="${esc(arg)}">${name}</button>`
function draw() {
  if (!admin && s.joinEpoch && !scanEpoch) scanEpoch = s.joinEpoch
  const canJoin = s.service && scanEpoch && scanEpoch === s.joinEpoch
  $('badge').textContent = s.driver
    ? 'DRIVER'
    : s.joined
      ? 'PASSENGER ' + s.num
      : 'WITH DRIVER BRENT'
  const access = s.driver || (s.joined && !s.disabled),
    t = s.now
  $('controls').innerHTML = s.driver
    ? `<h2>${s.service ? 'Service active' : 'Off duty'}</h2>${s.service ? '' : btn('Start service','service')}${s.service && s.people?.length ? btn('End ride', 'end') + btn(s.disabled ? 'Enable controls' : 'Disable controls', 'disable') : ''}<details><summary>Settings</summary>${s.service ? btn('End service','service') : ''}${btn('Sign out', 'logout')}</details>`
    : s.joined
      ? `<h3>Welcome aboard.</h3><p>${s.disabled ? 'Controls paused by driver.' : 'Choose a song below. Your request plays through Brent’s phone.'}</p>`
      : `<h3>Welcome aboard.</h3><p>${!s.service ? 'Music opens when Brent starts service.' : canJoin ? 'Choose the music for this ride. No account needed.' : 'Scan the headrest code again for your next ride.'}</p>${canJoin ? btn('Join music', 'join') : ''}`
  $('search').hidden = !access
  if (!access) {
    $('results').innerHTML = ''
    $('term').value = ''
  }
  document.body.classList.toggle('listening', !!s.joined)
  $('player').innerHTML =
    s.driver || s.joined
      ? t
        ? '<section class="album">' +
          coverImage(t) +
          '<div class="info"><small>' +
          (s.paused ? 'Paused' : 'Now playing') +
          '</small><h2>' +
          esc(t.title) +
          '</h2><span>' +
          esc(t.artist) +
          '</span>' +
          (access && (s.driver || t.num === s.num)
            ? '<div class="transport">' +
              btn(s.paused ? 'Play' : 'Pause', 'pause', t.qid) +
              btn('Skip', 'skip', t.qid) +
              '</div>'
            : '') +
          '</div></section>'
        : ''
      : ''
  $('queue').innerHTML =
    (s.queue?.length
      ? '<h2>Up next</h2>' +
        s.queue
          .map(
            (x) =>
              '<div class="songRow">' +
              musicInfo(x) +
              (s.driver ? btn('↑', 'up', x.qid) : '') +
              (access && (s.driver || s.num === x.num)
                ? btn('Remove', 'remove', x.qid)
                : '') +
              '</div>',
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
function coverImage(t, round = false) {
  return t.artwork
    ? '<img class="sleeve ' +
        (round ? 'round' : '') +
        '" loading="lazy" src="' +
        esc(t.artwork) +
        '" alt="">'
    : '<span class="sleeve blank">♫</span>'
}
function musicInfo(x, round = false) {
  return (
    coverImage(x, round) +
    '<div class="info"><strong>' +
    esc(x.title) +
    '</strong><span>' +
    esc(x.artist) +
    '</span></div>'
  )
}
function liveMusic(input, results, render) {
  let kind = 'Song'
  const modes = $(input.id === 'term' ? 'modes' : 'accountModes')
  for (const label of ['Song', 'Artist', 'Playlist']) {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.setAttribute('aria-pressed', String(label === kind))
    el.onclick = () => {
      kind = label
      input.placeholder = 'Search ' + kind.toLowerCase() + 's'
      for (const b of modes.children)
        b.setAttribute('aria-pressed', String(b === el))
      input.focus()
      update(true)
    }
    modes.append(el)
  }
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
          const r = await rideCall('catalog', { term, kind })
          if (v !== version || input.value.trim() !== term) return
          if (kind === 'Artist') {
            for (const x of r.artists) {
              const el = document.createElement('button')
              el.type = 'button'
              el.className = 'songRow artist'
              el.innerHTML = musicInfo(x, true) + '<span>›</span>'
              el.onclick = async () => {
                try {
                  const items = await rideCall('artistSongs', { id: x.id })
                  if (v !== version || !el.isConnected) return
                  results.replaceChildren()
                  const back = document.createElement('button')
                  back.type = 'button'
                  back.textContent = '‹ Artists · ' + x.title
                  back.className = 'quiet'
                  back.onclick = () => update(true)
                  results.append(back)
                  render({ songs: items.songs, playlists: [] }, true)
                } catch (e) {
                  if (v === version) results.textContent = e.message
                }
              }
              results.append(el)
            }
          } else render(r)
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
  for (const x of [...playlists, ...songs]) {
    const row = document.createElement('div')
    row.className = 'songRow'
    const list = playlists.includes(x)
    row.innerHTML =
      musicInfo(x) +
      btn(
        list ? 'Add playlist' : s.now ? 'Queue' : 'Play',
        list ? 'addPlaylist' : 'add',
        x.id,
      )
    $('results').append(row)
  }
})
$('search').onsubmit = (e) => {
  e.preventDefault()
  findMusic()
}
document.onclick = (e) => {
  const b = e.target.closest('[data-op]')
  if (!b) return
  const { op, arg } = b.dataset
  if (op === 'join') {
    if (
      e.isTrusted &&
      !document.hidden &&
      scanEpoch &&
      s.joinEpoch === scanEpoch
    ) {
      b.disabled = true
      send('join', { intent: 'joinMusic', epoch: scanEpoch })
    }
    return
  }
  if (op === 'logout') {
    delete localStorage.driverKey
    location.href = '/'
    return
  }
  send(op, { id: arg, qid: arg, num: Number(arg) })
}
window.trackEnded = (qid) => send('finished', { qid })
send('state')
setInterval(() => {
  if (!document.hidden && (!admin || key)) send('state')
}, 2500)
