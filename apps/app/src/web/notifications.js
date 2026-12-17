export async function notifications({ el, api, action, all, section, announce, admin }) {
  const [channels, monitors, rules] = await Promise.all(['channels', 'monitors', 'rules'].map((path) => all(path)))
  const send = (path, body, key = crypto.randomUUID()) =>
    api('/api/v1/' + path, 'POST', body, { 'Idempotency-Key': key })
  function field(parent, label, type = 'text', value = '') {
    const wrapper = el('label', label)
    const control = Array.isArray(type) ? el('select') : el('input', undefined, { type })
    if (Array.isArray(type)) for (const [v, text] of type) control.append(el('option', text, { value: v }))
    if (type === 'checkbox') control.checked = !!value
    else control.value = value
    wrapper.append(control)
    parent.append(wrapper)
    return control
  }
  function editor(resource, entry) {
    const rule = resource === 'rules'
    const dialog = el('dialog', undefined, { 'aria-labelledby': 'notification-editor' })
    const form = el('form')
    form.append(
      el('h2', (entry ? 'Edit ' : 'New ') + (rule ? 'rule' : 'destination'), { id: 'notification-editor' }),
    )
    const label = field(form, rule ? 'Rule name' : 'Destination label', 'text', entry?.name ?? entry?.label)
    label.required = true
    const enabled = field(form, 'Enabled', 'checkbox', entry?.enabled ?? true)
    let data
    const result = el('output', undefined, { 'aria-live': 'polite' })
    const run = (fn) => async () => {
      try {
        await fn()
      } catch (e) {
        result.textContent = e.message
      }
    }
    if (rule) {
      const group = (name, key, options) => {
        const fields = el('fieldset')
        fields.append(el('legend', name))
        const inputs = options.map(([keyValue, caption]) => [
          keyValue,
          field(fields, caption, 'checkbox', entry?.[key]?.includes(keyValue)),
        ])
        form.append(fields)
        return () => inputs.filter(([, node]) => node.checked).map(([value]) => value)
      }
      const selected = group(
        'Monitors',
        'monitorIds',
        monitors.map((m) => [m.id, m.name + ' · ' + m.providerId]),
      )
      const targets = group(
        'Destinations',
        'channelIds',
        channels.map((c) => [c.id, c.label + (c.enabled ? '' : ' (disabled)')]),
      )
      const names = (values) => values.map((v) => [v, v])
      const kinds = group('Event kinds', 'kinds', names(['incident', 'maintenance', 'health']))
      const transitions = group(
        'Transitions',
        'transitions',
        names([
          'opened',
          'escalated',
          'deescalated',
          'updated',
          'resolved',
          'reopened',
          'scheduled',
          'postponed',
          'started',
          'completed',
          'cancelled',
          'stale',
          'unavailable',
          'restored',
        ]),
      )
      const severity = field(
        form,
        'Minimum incident impact',
        names(['unknown', 'operational', 'degraded', 'partial', 'major']),
        entry?.severityFloor ?? 'unknown',
      )
      data = () => ({
        name: label.value,
        enabled: enabled.checked,
        monitorIds: selected(),
        channelIds: targets(),
        severityFloor: severity.value,
        kinds: kinds(),
        transitions: transitions(),
      })
      form.append(
        action(
          'Preview matches',
          run(async () => {
            const preview = await send('rules/preview', data())
            result.textContent =
              preview.matchingEvents +
              ' of the latest 100 events match · ' +
              preview.destinations +
              ' enabled destinations'
          }),
        ),
      )
    } else {
      const kind = field(
        form,
        'Protocol',
        [
          ['webhook', 'Signed webhook'],
          ['smtp', 'SMTP'],
          ['slack', 'Slack'],
          ['discord', 'Discord'],
          ['teams', 'Teams Workflow'],
        ],
        entry?.kind ?? 'webhook',
      )
      kind.disabled = !!entry
      const replace = entry ? field(form, 'Replace connection settings', 'checkbox') : null
      const details = el('div')
      form.append(details)
      function configure() {
        details.replaceChildren()
        let secret
        if (!replace || replace.checked) {
          if (kind.value === 'webhook') {
            const url = field(details, 'Public HTTPS URL', 'password')
            const key = field(details, 'Signing secret (at least 32 random bytes)', 'password')
            secret = () => ({ url: url.value, signingSecret: key.value })
          } else if (kind.value !== 'smtp') {
            const url = field(details, 'Secret webhook URL', 'password')
            secret = () => ({ url: url.value })
          } else {
            const host = field(details, 'Public SMTP hostname')
            const tls = field(
              details,
              'TLS mode',
              [
                ['implicit', 'Implicit TLS · 465'],
                ['starttls', 'Required STARTTLS · 587'],
              ],
              'implicit',
            )
            const from = field(details, 'Sender', 'email')
            const to = field(details, 'Recipients (comma-separated)')
            const user = field(details, 'Username (optional)')
            const pass = field(details, 'Password (optional)', 'password')
            secret = () => ({
              host: host.value,
              tls: tls.value,
              port: tls.value === 'implicit' ? 465 : 587,
              from: from.value,
              to: to.value.split(',').map((s) => s.trim()),
              ...(user.value || pass.value ? { username: user.value, password: pass.value } : {}),
            })
          }
          for (const node of details.querySelectorAll('input')) node.autocomplete = 'off'
        }
        data = () => ({
          label: label.value,
          kind: kind.value,
          enabled: enabled.checked,
          ...(secret ? { secretConfig: secret() } : {}),
        })
      }
      kind.onchange = configure
      if (replace) replace.onchange = configure
      configure()
    }
    const key = crypto.randomUUID()
    const save = el('button', 'Save', { type: 'submit' })
    const update = (method) =>
      api('/api/v1/' + resource + '/' + entry.id, method, method === 'PUT' ? data() : undefined, {
        'If-Match': '"' + entry.version + '"',
      })
    form.onsubmit = (event) => {
      event.preventDefault()
      if (save.disabled) return
      save.disabled = true
      run(async () => {
        if (entry) await update('PUT')
        else await send(resource, data(), key)
        location.reload()
      })().finally(() => {
        save.disabled = false
      })
    }
    form.append(
      result,
      save,
      action('Cancel', () => dialog.close()),
    )
    if (entry)
      form.append(
        action(
          'Remove',
          run(async () => {
            if (!confirm('Remove ' + (entry.label ?? entry.name) + '? Pending notifications may be suppressed.'))
              return
            await update('DELETE')
            location.reload()
          }),
        ),
      )
    dialog.append(form)
    dialog.onclose = () => dialog.remove()
    section.append(dialog)
    dialog.showModal()
    label.focus()
  }
  section.append(el('h2', 'Destinations'))
  if (admin) section.append(action('Add destination', () => editor('channels')))
  if (!channels.length) section.append(el('p', 'No destinations configured. An administrator can add one.'))
  for (const channel of channels) {
    const row = el('article')
    row.append(el('h3', channel.label), el('p', channel.kind + ' · ' + (channel.enabled ? 'Enabled' : 'Paused')))
    if (admin) row.append(action('Edit destination', () => editor('channels', channel)))
    if (channel.enabled) {
      let key = crypto.randomUUID()
      row.append(
        action('Send test', async () => {
          if (!confirm('Send a synthetic test to ' + channel.label + '?')) return
          await send('channels/' + channel.id + '/test', {}, key)
          key = crypto.randomUUID()
          announce('Test queued. Check delivery history for the result.')
          await history()
        }),
      )
    }
    section.append(row)
  }
  section.append(el('h2', 'Rules'))
  if (channels.length && monitors.length) section.append(action('Add rule', () => editor('rules')))
  else section.append(el('p', 'Add a monitor and destination before creating a rule.'))
  for (const rule of rules) {
    const row = el('article')
    row.append(
      el('h3', rule.name),
      el('p', (rule.enabled ? 'Enabled' : 'Paused') + ' · ' + rule.transitions.join(', ')),
      action('Edit rule', () => editor('rules', rule)),
    )
    section.append(row)
  }
  const filters = el('form', undefined, { class: 'filters' })
  const channel = field(filters, 'Destination', [['', 'Any'], ...channels.map((c) => [c.id, c.label])])
  const state = field(filters, 'Outcome', [
    ['', 'Any'],
    ...['pending', 'leased', 'retry', 'accepted', 'dead', 'suppressed'].map((v) => [v, v]),
  ])
  const event = field(filters, 'Event sequence')
  const from = field(filters, 'From (local)', 'datetime-local')
  const to = field(filters, 'Until (local)', 'datetime-local')
  const historyRows = el('div')
  async function history(cursor) {
    const query = new URLSearchParams()
    for (const [key, input] of Object.entries({ channelId: channel, state, eventSeq: event, from, to }))
      if (input.value)
        query.set(key, input.type === 'datetime-local' ? new Date(input.value).toISOString() : input.value)
    if (cursor) query.set('cursor', cursor)
    query.set('limit', '50')
    const page = await api('/api/v1/deliveries?' + query)
    const rows = page.items
    historyRows.replaceChildren()
    if (!rows.length) historyRows.append(el('p', 'No matching deliveries.'))
    for (const item of rows) {
      const row = el('article')
      const label = channels.find((c) => c.id === item.channelId)?.label ?? 'Removed destination'
      row.append(
        el('h3', label + ' · ' + (item.test ? 'Synthetic test' : 'Event ' + item.eventSeq)),
        el(
          'p',
          new Date(item.createdAt).toLocaleString() +
            ' · ' +
            item.state +
            ' · ' +
            item.attemptCount +
            ' attempts' +
            (item.lastCode ? ' · ' + item.lastCode : ''),
        ),
      )
      const attempts = el('ol')
      row.append(
        action('Show attempts', async () => {
          const results = await all('deliveries/' + item.id + '/attempts')
          attempts.replaceChildren(
            ...results.map((a) =>
              el(
                'li',
                new Date(a.startedAt).toLocaleString() + ' · ' + a.outcome + ' · ' + (a.reason ?? 'In progress'),
              ),
            ),
          )
          if (!results.length) attempts.append(el('li', 'No attempts yet.'))
        }),
        attempts,
      )
      if (!item.test && ['dead', 'accepted'].includes(item.state)) {
        const key = crypto.randomUUID()
        row.append(
          action('Replay', async () => {
            if (
              !confirm(
                'Send event ' +
                  item.eventSeq +
                  ' again to ' +
                  label +
                  '? This may duplicate a previous notification.',
              )
            )
              return
            await send('deliveries/' + item.id + '/replay', {}, key)
            await history()
            announce('Replay queued.')
          }),
        )
      }
      historyRows.append(row)
    }
    if (page.nextCursor) historyRows.append(action('Older deliveries', () => history(page.nextCursor)))
  }
  filters.append(el('button', 'Refresh history', { type: 'submit' }))
  filters.onsubmit = (event) => {
    event.preventDefault()
    history().catch((error) => announce(error.message))
  }
  const title = el('h2', 'Delivery history', { id: 'history' })
  section.append(title, filters, historyRows)
  await history()
  if (location.hash === '#history') title.scrollIntoView()
}
