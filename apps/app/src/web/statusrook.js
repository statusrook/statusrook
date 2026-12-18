import { dashboard } from './catalog.js'
const view = document.querySelector('#view')
const heading = document.querySelector('#title')
const notice = document.querySelector('#notice')
const logout = document.querySelector('#logout')
let session, oidc

document.querySelector('.skip').addEventListener('click', (event) => {
  event.preventDefault()
  const target = view.querySelector('.workspace') ?? view
  target.focus()
  target.scrollIntoView({ block: 'start' })
})

function element(tag, text, attributes = {}) {
  const item = document.createElement(tag)
  if (text !== undefined) item.textContent = text
  for (const [key, value] of Object.entries(attributes)) item.setAttribute(key, value)
  return item
}

async function api(path, method = 'GET', body, headers = {}) {
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && session) headers['X-CSRF-Token'] = session.csrfToken
  const response = await fetch(path, { method, headers, signal: method === 'GET' ? AbortSignal.timeout(10000) : undefined, body: body === undefined ? undefined : JSON.stringify(body) })
  if (response.status === 204) return
  if (response.status === 401 && headers['X-StatusRook-Background']) {
    session = undefined
    logout.hidden = true
    login()
    throw new Error('Sign in again')
  }
  const result = await response.json()
  if (!response.ok) throw new Error(result.title || 'Request was declined')
  return result
}

function action(label, run) {
  const button = element('button', label, { type: 'button' })
  button.addEventListener('click', async () => {
    button.disabled = true
    try { await run() } catch (error) { notice.textContent = error.message }
    finally { button.disabled = false }
  })
  return button
}

function form(fields, label, run) {
  const node = element('form')
  for (const field of fields) {
    const caption = element('label', field.label)
    const control = field.options ? element('select') : element('input', undefined, { type: field.type ?? 'text' })
    control.name = field.name
    if (field.options) for (const option of field.options) control.append(element('option', option))
    control.required = field.type !== 'checkbox'
    if (field.type === 'checkbox') control.checked = Boolean(field.value)
    else control.value = field.value ?? ''
    if (field.min !== undefined) control.min = field.min
    if (field.disabled) control.disabled = true
    if (field.autocomplete) control.autocomplete = field.autocomplete
    caption.append(control)
    node.append(caption)
  }
  const button = element('button', label)
  node.append(button)
  node.addEventListener('submit', async (event) => {
    event.preventDefault()
    button.disabled = true
    try {
      const values = Object.fromEntries(fields.map((field) => {
        const control = node.elements.namedItem(field.name)
        return [field.name, field.type === 'checkbox' ? control.checked
          : field.type === 'number' ? Number(control.value) : control.value]
      }))
      await run(values)
    } catch (error) {
      notice.textContent = error.message
    } finally {
      button.disabled = false
    }
  })
  return node
}

const email = { name: 'email', label: 'Email', type: 'email', autocomplete: 'username' }
const password = { name: 'password', label: 'Passphrase', type: 'password', autocomplete: 'new-password' }
const name = { name: 'name', label: 'Name' }
const token = { name: 'token', label: 'One-use token', type: 'password', autocomplete: 'off' }
const role = { name: 'role', label: 'Role', options: ['viewer', 'operator', 'admin'] }

function login() {
  heading.textContent = 'Sign in'
  notice.textContent = ''
  view.replaceChildren(form([email, { ...password, autocomplete: 'current-password' }], 'Sign in', async (data) => {
    await api('/api/auth/sign-in/email', 'POST', data)
    await load()
  }), action('Set or reset a passphrase', passwordSetup))
  if (oidc) view.append(element('a', 'Sign in with single sign-on', { href: '/api/auth/oidc/start' }))
}
function passwordSetup() {
  heading.textContent = 'Set a passphrase'
  view.replaceChildren(form([token, password], 'Save passphrase', async (data) => {
    await api('/api/v1/password-setup', 'POST', data)
    login()
    notice.textContent = 'Passphrase saved. Sign in to continue.'
  }), action('Back to sign in', login))
}

async function adminView() {
  const settings = await api('/api/v1/settings')
  const fields = [
    { ...name, label: 'Instance name', value: settings.name },
    { name: 'zone', label: 'Display timezone', value: settings.zone },
    { name: 'retentionDays', label: 'Retention in days', value: settings.retentionDays, type: 'number' },
    { name: 'intervalFloorSeconds', label: 'Minimum poll interval in seconds', value: settings.intervalFloorSeconds, min: settings.locks.minimumPollFloor, type: 'number' },
    { name: 'deliveryPaused', label: 'Pause notification delivery', value: settings.deliveryPaused, disabled: settings.locks.deliveryPaused, type: 'checkbox' },
  ]
  const oneUse = element('output')
  const users = element('div')
  const showToken = (value) => { oneUse.textContent = 'Copy this one-use token now: ' + value }
  async function renderUsers(cursor = null, append = false) {
    const { items, nextCursor } = await api('/api/v1/users' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''))
    if (!append) users.replaceChildren()
    for (const user of items) {
      const row = element('section', undefined, { class: 'user-row' })
      row.append(element('p', user.email + ' · ' + user.role + (user.enabled ? '' : ' · disabled')))
      row.append(form([{ ...role, value: user.role }, { name: 'enabled', label: 'Enabled', type: 'checkbox', value: user.enabled }],
        'Update access', async (data) => {
          await api('/api/v1/users/' + user.id, 'PUT', data, { 'If-Match': '"' + user.version + '"' })
          await renderUsers()
          notice.textContent = 'Access updated.'
        }))
      if (user.enabled) row.append(action('Issue reset token', async () => {
        const result = await api('/api/v1/users/' + user.id + '/reset', 'POST', {}, { 'Idempotency-Key': crypto.randomUUID() })
        showToken(result.token)
      }))
      if (oidc) {
        const panel = element('div')
        row.append(action('Manage single sign-on', async () => {
          const path = '/api/v1/users/' + user.id + '/identity'
          const response = await fetch(path)
          if (!response.ok) throw new Error('Check the identity provider configuration.')
          const { issuer, subject } = await response.json()
          const headers = { 'If-Match': response.headers.get('etag') }
          async function save(method, value) {
            await api(path, method, value, { ...headers })
            if (user.id === session.id) return load()
            await renderUsers()
            notice.textContent = 'Binding updated. Existing sessions ended.'
          }
          panel.replaceChildren(element('p', 'Issuer · ' + issuer),
            element('p', 'Changes end all sessions for this user. Local passwords remain valid.'))
          if (user.enabled) panel.append(form([{ name: 'subject', label: 'Exact subject', value: subject }],
            subject ? 'Replace subject' : 'Bind subject', data => save('PUT', { issuer, subject: data.subject })))
          if (subject) panel.append(action('Remove binding', () => save('DELETE')))
        }), panel)
      }
      users.append(row)
    }
    if (nextCursor) {
      const more = action('More users', async () => {
        await renderUsers(nextCursor, true)
        more.remove()
      })
      users.append(more)
    }
  }
  view.append(element('h2', 'Settings'))
  if (settings.locks.deliveryPaused) view.append(element('p', 'The host has paused notification delivery.'))
  if (settings.locks.minimumPollFloor > 60) view.append(element('p', 'The host sets a minimum poll interval of ' + settings.locks.minimumPollFloor + ' seconds.'))
  view.append(form(fields, 'Save settings', async (data) => {
    const updated = await api('/api/v1/settings', 'PUT', data, { 'If-Match': '"' + settings.version + '"' })
    settings.version = updated.version
    notice.textContent = 'Settings saved.'
  }), element('h2', 'Users'), form([name, email, role], 'Create user', async (data) => {
    const created = await api('/api/v1/users', 'POST', data, { 'Idempotency-Key': crypto.randomUUID() })
    showToken(created.token)
    await renderUsers()
  }), oneUse, users)
  await renderUsers()
}

async function load() {
  try {
    session = undefined
    logout.hidden = true
    const setup = await api('/api/v1/setup')
    oidc = setup.oidc === true
    if (!setup.claimed) {
      heading.textContent = 'Set up StatusRook'
      notice.textContent = 'Use the one-use setup token from the host console.'
      view.replaceChildren(form([token, email, name, password, { name: 'zone', label: 'Display timezone', value: 'UTC' }],
        'Create administrator', async (data) => {
          await api('/api/v1/setup', 'POST', data)
          login()
          notice.textContent = 'Administrator created. Sign in to continue.'
        }))
      return
    }
    try { session = await api('/api/v1/session') }
    catch { login(); return }
    logout.hidden = false
    const step = session.setup?.step
    if (!location.search && step === 'smtp') {
      heading.textContent = 'Finish setting up StatusRook'
      notice.textContent = 'Administrator created. Confirm your instance details.'
      view.replaceChildren(
        element('p', session.setup.origin + ' · ' + session.setup.zone),
        element('a', 'Review timezone in Settings', { href: '/?view=settings' }),
        element('h2', 'Optional email delivery'),
        element('p', 'Continue without SMTP. You can issue password setup tokens from Settings.'),
        action('Skip SMTP and choose a provider', async () => {
          await api('/api/v1/setup/skip-smtp', 'POST', {})
          location.assign('/?view=providers')
        }),
      )
      return
    }
    if (!location.search && step === 'provider') {
      location.replace('/?view=providers')
      return
    }
    await dashboard({api,element,action,session,view,notice,heading,adminView})
  } catch {
    notice.textContent = 'StatusRook could not load. Verify the database is ready and reload this page.'
  }
}
logout.addEventListener('click', async () => {
  try { await api('/api/auth/sign-out', 'POST', {}); await load() }
  catch (error) { notice.textContent = error.message }
})
await load()
