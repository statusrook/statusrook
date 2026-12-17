const urlFor = (tab, params = new URLSearchParams()) => {
  params.set('view', tab)
  return '/?' + params
}
const date = (value) => (value ? new Date(value).toLocaleString() : 'Never')

export async function dashboard({ api, element: el, action, session, view, notice, heading, adminView }) {
  const operate = session.permissions.includes('operate')
  const tabs = [
    'Overview',
    'Providers',
    'Incidents',
    'Maintenance',
    'Reports',
    ...(operate ? ['Notifications', 'Health'] : []),
    ...(session.permissions.includes('admin') ? ['Settings'] : []),
  ]
  const query = new URLSearchParams(location.search)
  const current = tabs.find((t) => t.toLowerCase() === query.get('view')) ?? 'Overview'
  const nav = el('nav', undefined, { 'aria-label': 'Workspace' })
  for (const tab of tabs) {
    const link = el('a', tab, { href: urlFor(tab.toLowerCase()) })
    if (current === tab) link.setAttribute('aria-current', 'page')
    nav.append(link)
  }
  heading.textContent = current
  notice.textContent = ''
  view.replaceChildren(nav)
  const section = el('section', undefined, { class: 'workspace', tabindex: '-1' })
  view.append(section)
  const announce = (message) => {
    notice.textContent = message
  }
  const all = async (path, params = new URLSearchParams()) => {
    const items = []
    const search = new URLSearchParams(params)
    search.set('limit', '100')
    do {
      const page = await api('/api/v1/' + path + '?' + search, 'GET', undefined, {
        'X-StatusRook-Background': '1',
      })
      items.push(...page.items)
      if (!page.nextCursor) return items
      search.set('cursor', page.nextCursor)
    } while (true)
  }
  if (current === 'Reports') {
    const { reports } = await import('./reports.js')
    return reports({ el, api, action, all, section, announce })
  }
  if (current === 'Notifications') {
    const { notifications } = await import('./notifications.js')
    return notifications({ el, api, action, all, section, announce, admin: session.permissions.includes('admin') })
  }
  if (current === 'Incidents' || current === 'Maintenance') {
    const maintenance = current === 'Maintenance'
    const time = (value) =>
      value
        ? date(value) + ' · ' + new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC')
        : 'Unknown'
    const dimensions = (scopes) =>
      scopes.map((s) => [s.component, s.region, s.key].filter(Boolean).join(' / ') || s.mode).join(', ')
    async function render() {
      announce('Loading timeline…')
      try {
        const data = [...new Map((await all('incidents')).map((item) => [item.id, item])).values()]
        const rows = data.filter((row) => row.kind === (maintenance ? 'maintenance' : 'incident'))
        const incidents = data.filter((row) => row.kind === 'incident')
        if (maintenance) rows.sort((a, b) => (a.scheduledStart ?? '~').localeCompare(b.scheduledStart ?? '~'))
        const nodes = []
        for (const row of rows) {
          const item = el('article')
          item.append(
            el('h2', row.providerId + ' · ' + row.title),
            el('p', row.phase.replaceAll('_', ' ') + ' · ' + row.impact + ' · ' + row.freshness),
            el('p', row.sourceKey + ' · ' + dimensions(row.scopes)),
            el('p', 'First seen ' + time(row.firstSeen)),
          )
          if (maintenance) {
            item.append(
              el('p', 'Scheduled start ' + time(row.scheduledStart)),
              el('p', 'Scheduled end ' + time(row.scheduledEnd)),
            )
            if (row.scheduledStart && row.phase !== 'cancelled' && row.phase !== 'postponed') {
              for (const other of incidents) {
                const start = other.sourceStart ?? other.firstSeen
                if (
                  other.providerId !== row.providerId ||
                  (row.scheduledEnd && start >= row.scheduledEnd) ||
                  (other.sourceEnd && other.sourceEnd <= row.scheduledStart)
                )
                  continue
                const uncertain =
                  (!row.scheduledEnd && start > row.scheduledStart) ||
                  (!other.sourceEnd &&
                    (other.phase === 'resolved' || row.scheduledStart > new Date().toISOString()))
                item.append(
                  el(
                    'p',
                    (uncertain ? 'Possible overlap with ' : 'Overlaps ') +
                      other.title +
                      ' · ' +
                      other.impact +
                      ' · ' +
                      time(start),
                  ),
                )
              }
            }
          } else
            item.append(
              el('p', 'Reported start ' + time(row.sourceStart)),
              el('p', 'Reported end ' + time(row.sourceEnd)),
            )
          if (row.sourceUrl?.startsWith('https://'))
            item.append(
              el('a', 'Official status page', { href: row.sourceUrl, rel: 'noreferrer', target: '_blank' }),
            )
          const details = el('details')
          details.append(el('summary', 'Revision history'))
          const history = el('ol')
          const load = action('Load updates', async () => {
            const revisions = await all('incidents/' + row.id + '/revisions')
            for (const r of revisions) {
              const entry = el('li')
              entry.append(
                el(
                  'strong',
                  (r.late ? 'Late correction · ' : '') + r.phase.replaceAll('_', ' ') + ' · ' + r.impact,
                ),
                el('p', 'Reported ' + time(r.reportedAt)),
                el('p', 'Observed ' + time(r.observedAt)),
              )
              if (r.dimensions?.length) entry.append(el('p', dimensions(r.dimensions)))
              if (r.schedule) entry.append(el('p', time(r.schedule.start) + ' – ' + time(r.schedule.end)))
              if (r.text) entry.append(el('p', r.text))
              history.append(entry)
            }
            load.remove()
            if (!history.children.length) details.append(el('p', 'No revisions recorded.'))
          })
          details.append(load, history)
          item.append(details)
          nodes.push(item)
        }
        section.replaceChildren(...nodes)
        announce(
          rows.length
            ? rows.length + ' records · Times shown in your local timezone and UTC.'
            : 'No matching records.',
        )
      } catch {
        announce('Timeline unavailable.')
        section.replaceChildren(action('Retry', render))
      }
    }
    return render()
  }
  if (current === 'Settings') return adminView()
  if (current === 'Health' || current === 'Overview') {
    const health = current === 'Health'
    if (health) view.append(el('a', 'Delivery history', { href: '/?view=notifications#history' }))
    let stream,
      timer,
      expiry,
      busy = false,
      queued = false,
      offline = false
    const connection = el('p', 'Loading snapshot…', { role: 'status' })
    view.insertBefore(connection, section)
    function status() {
      connection.textContent = offline
        ? 'Disconnected · Showing last snapshot only. Retrying…'
        : stream?.readyState === 1
          ? 'Live updates connected'
          : 'Live updates unavailable · Refreshing by REST every 15 seconds'
    }
    function stop() {
      clearTimeout(expiry)
      stream?.close()
      clearTimeout(timer)
    }
    window.addEventListener('pagehide', stop, { once: true })
    window.addEventListener('pageshow', (event) => {
      if (event.persisted && section.isConnected) {
        stream = null
        refresh()
      }
    })
    function subscribe(sequence) {
      if (!window.EventSource || stream) return
      stream = new EventSource('/api/v1/events?after=' + encodeURIComponent(sequence))
      stream.onopen = status
      stream.onerror = () => {
        if (stream?.readyState === 2) stream = null
        status()
      }
      stream.addEventListener('change', refresh)
      if (health) stream.addEventListener('health', refresh)
      stream.addEventListener('reset', () => {
        stream.close()
        stream = null
        refresh()
      })
      stream.addEventListener('revoked', () => {
        stop()
        location.reload()
      })
    }
    let last = []
    function cards(rows, disconnected) {
      const nodes = []
      const groups = new Map(['Active impact', 'Maintenance', 'Data issues', 'Healthy'].map((name) => [name, []]))
      for (const row of rows) {
        const expired = row.validUntil && Date.parse(row.validUntil) <= Date.now() && row.freshness === 'fresh'
        const problem = ['major', 'partial', 'degraded'].includes(row.impact)
        const uncertain =
          disconnected || row.freshness !== 'fresh' || row.coverage !== 'complete' || row.impact === 'unknown'
        const group =
          disconnected || expired
            ? 'Data issues'
            : problem
              ? 'Active impact'
              : row.activeMaintenance
                ? 'Maintenance'
                : uncertain
                  ? 'Data issues'
                  : 'Healthy'
        const item = el('article')
        const age = row.lastValidAt
          ? Math.max(0, Math.floor((Date.now() - Date.parse(row.lastValidAt)) / 1000)) + ' s ago'
          : 'never'
        item.append(
          el('h3', row.name || row.providerId),
          el(
            'p',
            disconnected
              ? 'Current impact unknown · Last snapshot ' + row.impact
              : expired
                ? 'Current impact unknown · Stale · Last reported ' + row.impact
                : row.impact + ' · ' + row.freshness + ' · ' + row.coverage + ' coverage',
          ),
          el(
            'p',
            row.providerId +
              ' · ' +
              row.scope +
              ' scope' +
              (row.activeMaintenance
                ? disconnected || expired
                  ? ' · Maintenance at last snapshot'
                  : ' · Maintenance active'
                : ''),
          ),
          el('p', 'Last valid ' + date(row.lastValidAt) + ' (' + age + ') · Next attempt ' + date(row.nextAt)),
        )
        if (row.lastReportedImpact) item.append(el('p', 'Last reported ' + row.lastReportedImpact))
        groups.get(group).push(item)
      }
      for (const [label, items] of groups) if (items.length) nodes.push(el('h2', label), ...items)
      if (!rows.length) nodes.push(el('h2', disconnected ? 'Snapshot unavailable' : 'No active monitors'))
      return nodes
    }
    async function refresh() {
      if (!section.isConnected) return stop()
      if (busy) {
        queued = true
        return
      }
      clearTimeout(timer)
      busy = true
      try {
        await snapshot()
        offline = false
      } catch {
        offline = true
        section.replaceChildren(...(health ? [el('p', 'Health unavailable')] : cards(last, true)))
      } finally {
        busy = false
        status()
        if (!section.isConnected) stop()
        if (section.isConnected) timer = setTimeout(refresh, queued ? 100 : 15000)
        queued = false
      }
    }
    async function snapshot() {
      if (!section.isConnected) return
      const result = await api('/api/v1/' + current.toLowerCase(), 'GET', undefined, {
        'X-StatusRook-Background': '1',
      })
      if (!section.isConnected) return
      const nodes = []
      if (health) {
        nodes.push(
          el('h2', result.collectorRunning ? 'Collector running' : 'Collector heartbeat overdue'),
          el('p', 'Build ' + result.build + ' · Last heartbeat ' + date(result.lastHeartbeat)),
          el('p', result.overdue + ' overdue sources · Delivery queue age ' + result.queueAgeSeconds + ' s'),
        )
        for (const s of result.sources)
          nodes.push(
            el(
              'p',
              s.providerId +
                ' / ' +
                s.sourceKey +
                ' · ' +
                s.freshness +
                (s.errorCode ? ' · ' + s.errorCode : '') +
                ' · Last valid ' +
                date(s.lastValidAt) +
                ' · Next check ' +
                date(s.nextAt),
            ),
          )
      } else {
        last = result.items
        nodes.push(...cards(last, false))
        clearTimeout(expiry)
        function ageSnapshot() {
          if (offline || !section.isConnected) return
          const now = Date.now()
          const next = Math.min(...last.map((row) => Date.parse(row.validUntil)).filter((time) => time > now))
          if (Number.isFinite(next))
            expiry = setTimeout(
              () => {
                if (offline || !section.isConnected) return
                section.replaceChildren(...cards(last, false))
                ageSnapshot()
              },
              Math.min(next - now + 1, 2147483647),
            )
        }
        ageSnapshot()
      }
      section.replaceChildren(...nodes)
      announce('')
      subscribe(result.asOfSeq)
    }
    if (!health) view.append(el('a', 'Browse providers', { href: urlFor('providers') }))
    return refresh()
  }
  const categoryNames = {
    cloud: 'Cloud', collaboration: 'Collaboration', communications: 'Communications',
    data: 'Data', developer: 'Developer tools', identity: 'Identity', isp: 'Internet providers',
    network: 'Network & CDN', observability: 'Observability', payments: 'Payments', saas: 'SaaS',
  }
  const capabilityNames = { components: 'Component status', regions: 'Regional status',
    incidents: 'Incidents', maintenance: 'Maintenance', impact: 'Service status' }
  const intro = el('div', undefined, { class: 'provider-intro' })
  intro.append(el('p', 'Turn on the services you rely on. Choose specific components and regions when you need more control.'))
  section.append(intro)
  const filters = el('form', undefined, { class: 'filters provider-filters', role: 'search' })
  const add = (key, label, choices) => {
    const caption = el('label', label)
    const field = choices ? el('select') : el('input', undefined, { type: 'search', maxlength: '100' })
    field.name = key
    if (choices) for (const [value, title] of choices) field.append(el('option', title, { value }))
    if (key === 'category') {
      field.setAttribute('list', 'provider-categories')
      const options = el('datalist', undefined, { id: 'provider-categories' })
      for (const [value, title] of Object.entries(categoryNames))
        options.append(el('option', title, { value }))
      filters.append(options)
    }
    field.value = query.get(key) ?? ''
    caption.append(field)
    filters.append(caption)
  }
  add('q', 'Name, alias or ID')
  add('category', 'Category')
  add('region', 'Region')
  add('capability', 'Capability', [
    ['', 'All capabilities'],
    ...['components', 'regions', 'incidents', 'maintenance', 'impact'].map((v) => [v, capabilityNames[v]]),
  ])
  add('monitored', 'Monitoring', [
    ['', 'Any status'],
    ['true', 'Monitored'],
    ['false', 'Not monitored'],
  ])
  const more = el('details', undefined, { class: 'provider-more-filters' })
  more.open = Boolean(query.get('region') || query.get('capability'))
  more.append(el('summary', 'More filters'))
  const advanced = el('div', undefined, { class: 'provider-advanced' })
  for (const key of ['region', 'capability'])
    advanced.append(filters.querySelector('[name=' + key + ']').closest('label'))
  more.append(advanced)
  const clear = el('a', 'Clear filters', { href: urlFor('providers') })
  filters.append(el('button', 'Search', { type: 'submit' }), clear, more)
  filters.addEventListener('submit', (event) => {
    event.preventDefault()
    const params = new URLSearchParams()
    for (const [key, value] of new FormData(filters)) if (value.trim()) params.set(key, value.trim())
    location.assign(urlFor('providers', params))
  })
  if (session.setup?.step === 'provider') {
    section.append(
      el('h2', 'Choose your first provider'),
      el('p', 'Add a monitor to see its first check in Overview.'),
    )
  }
  section.append(filters)
  query.delete('view')
  let providers, monitors, snapshot
  announce('Loading providers…')
  try {
    [providers, monitors, snapshot] = await Promise.all([
      all('providers', query), all('monitors'),
      api('/api/v1/overview', 'GET', undefined, { 'X-StatusRook-Background': '1' }).catch(() => null),
    ])
  } catch {
    announce('Provider catalog unavailable. Try again when the app connection is restored.')
    section.append(action('Retry', () => location.reload()))
    return
  }
  const stats = el('div', undefined, { class: 'provider-stats', 'aria-label': 'Provider summary' })
  const monitoredIds = new Set(monitors.filter(m => m.enabled).map(m => m.providerId))
  for (const [value, label] of [
    [providers.length, 'Providers in results'],
    [providers.filter(p => monitoredIds.has(p.id)).length, 'Monitoring'],
    [new Set(providers.map(p => p.category)).size, 'Categories in results'],
  ]) {
    const stat = el('div')
    stat.append(el('strong', String(value)), el('span', label))
    stats.append(stat)
  }
  section.insertBefore(stats, filters)
  const statusUpdates = []
  let statusAvailable = Boolean(snapshot), statusBusy = false
  async function refreshProviderStatus(explicit = false) {
    if (statusBusy || !section.isConnected) return
    statusBusy = true
    try {
      snapshot = await api('/api/v1/overview', 'GET', undefined, { 'X-StatusRook-Background': '1' })
      statusAvailable = true
      if (explicit) announce('Provider status refreshed.')
    } catch {
      statusAvailable = false
      if (explicit) announce('Status unavailable. Your monitoring settings have been kept.')
    } finally {
      statusBusy = false
      if (section.isConnected) statusUpdates.forEach(update => update())
    }
  }
  const statusTools = el('div', undefined, { class: 'provider-status-tools' })
  statusTools.append(el('p', 'Polling starts on the next scheduled check. Status refreshes automatically.'),
    action('Refresh status', () => refreshProviderStatus(true)))
  section.append(statusTools)
  const freshnessTimer = setInterval(() => {
    if (!section.isConnected) return clearInterval(freshnessTimer)
    statusUpdates.forEach(update => update())
    if (!document.hidden && monitoredIds.size) refreshProviderStatus()
  }, 15000)
  window.addEventListener('pagehide', () => clearInterval(freshnessTimer), { once: true })
  announce(providers.length + ' provider' + (providers.length === 1 ? '' : 's') + ' found')
  if (!providers.length)
    section.append(
      el(
        'p',
        query.size ? 'No matches. Clear filters to see all providers.' : 'No approved providers are installed.',
      ),
    )
  async function openEditor(p, monitor, opener) {
    const latest = await api('/api/v1/providers/' + encodeURIComponent(p.id), 'GET', undefined, {
      'X-StatusRook-Background': '1',
    })
    if (latest.retired && !monitor) throw new Error('This provider is unavailable for new monitoring.')
    requestAnimationFrame(() => { if (section.isConnected) edit(latest, monitor, opener) })
  }
  function edit(p, monitor, opener = document.activeElement) {
    const dialog = el('dialog', undefined, { 'aria-labelledby': 'editor-heading' })
    const form = el('form')
    const error = el('p', '', { role: 'alert' })
    const preview = el('output', undefined, { 'aria-live': 'polite' })
    form.append(el('h2', (monitor ? 'Edit monitor' : 'Monitor') + ' · ' + p.name, { id: 'editor-heading' }))
    const input = (parent, label, type, value, attrs = {}) => {
      const caption = el('label', label)
      const field = el('input', undefined, { type, ...attrs })
      if (type === 'checkbox') field.checked = value
      else field.value = value
      caption.append(field)
      parent.append(caption)
      return field
    }
    const name = input(form, 'Monitor name', 'text', monitor?.name ?? p.name, { required: '', maxlength: '120' })
    const interval = input(
      form,
      'Requested seconds between checks (optional)',
      'number',
      monitor?.intervalSeconds ?? '',
      { min: '60', max: '86400', placeholder: 'Provider default · ' + p.intervalSeconds + ' s' },
    )
    form.append(el('p', 'Provider and host limits still apply. Leave a group empty to include all.'))
    const choices = {}
    for (const kind of ['component', 'region']) {
      const group = el('fieldset')
      group.append(el('legend', kind === 'component' ? 'Components' : 'Regions'))
      const selected = monitor?.[kind + 's'] ?? []
      choices[kind] = p.dimensions
        .filter((d) => d.kind === kind)
        .map((d) => {
          const field = input(group, d.name + (d.retired ? ' (retired)' : ''), 'checkbox', selected.includes(d.id))
          field.disabled = d.retired && !field.checked
          return { d, field }
        })
      if (choices[kind].length) form.append(group)
    }
    const unspecified = input(
      form,
      'Include incidents with unknown scope',
      'checkbox',
      monitor?.includeUnspecified ?? false,
    )
    const enabled = input(form, 'Enable monitoring', 'checkbox', monitor?.enabled ?? true)
    if (p.retired) {
      enabled.checked = false
      enabled.disabled = true
    }
    const save = el('button', monitor ? 'Save changes' : 'Create monitor', { type: 'submit' })
    const selected = (k) => choices[k].filter((x) => x.field.checked).map((x) => x.d)
    function update() {
      const c = selected('component'),
        r = selected('region')
      const invalid = c.some((x) => r.some((y) => !p.pairs.some(([a, b]) => a === x.id && b === y.id)))
      const retired = [...c, ...r].some((d) => d.retired)
      preview.textContent =
        (c.map((d) => d.name).join(', ') || 'All components') +
        ' · ' +
        (r.map((d) => d.name).join(', ') || 'All regions') +
        (unspecified.checked ? ' · Unknown scope included' : ' · Unknown scope excluded')
      error.textContent = invalid
        ? 'This component and region combination is unavailable.'
        : retired
          ? 'Remove retired selections before enabling.'
          : p.retired
            ? 'This provider has retired. Disable or remove its monitor.'
            : ''
      save.disabled = invalid || (enabled.checked && (retired || p.retired))
    }
    form.addEventListener('change', update)
    form.append(
      preview,
      error,
      save,
      action('Cancel', () => dialog.close()),
    )
    const path = '/api/v1/monitors' + (monitor ? '/' + monitor.id : '')
    const headers = monitor
      ? { 'If-Match': '"' + monitor.version + '"' }
      : { 'Idempotency-Key': crypto.randomUUID() }
    if (monitor)
      form.append(
        action('Remove monitor', async () => {
          if (!confirm('Remove ' + monitor.name + '? ' + preview.textContent)) return
          try {
            await api(path, 'DELETE', undefined, headers)
            location.reload()
          } catch (e) {
            error.textContent = e.message
          }
        }),
      )
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (save.disabled) return
      save.disabled = true
      const body = {
        name: name.value,
        providerId: p.id,
        enabled: enabled.checked,
        includeUnspecified: unspecified.checked,
        components: selected('component').map((d) => d.id),
        regions: selected('region').map((d) => d.id),
      }
      if (interval.value) body.intervalSeconds = interval.valueAsNumber
      try {
        await api(path, monitor ? 'PUT' : 'POST', body, headers)
        if (session.setup?.step === 'provider') location.assign('/?view=overview')
        else location.reload()
      } catch (e) {
        save.disabled = false
        error.textContent = e.message
      }
    })
    update()
    dialog.append(form)
    dialog.addEventListener('close', () => { dialog.remove(); if (!section.querySelector('dialog[open]')) opener?.focus() }, { once: true })
    section.append(dialog)
    dialog.showModal()
    name.focus()
  }
  const monitorBody = (m, enabled) => ({
    name: m.name, providerId: m.providerId, enabled, components: m.components, regions: m.regions,
    includeUnspecified: m.includeUnspecified, ...(m.intervalSeconds ? { intervalSeconds: m.intervalSeconds } : {}),
  })
  let restoreProviderFocus
  try {
    restoreProviderFocus = sessionStorage.getItem('statusrook-provider-focus')
    sessionStorage.removeItem('statusrook-provider-focus')
  } catch {}
  const grid = el('div', undefined, { class: 'provider-grid' })
  section.append(grid)
  for (const p of providers) {
    const matches = monitors.filter(m => m.providerId === p.id)
    const active = matches.filter(m => m.enabled)
    const item = el('article', undefined, { class: 'provider-card', 'aria-labelledby': 'provider-' + p.id })
    const header = el('div', undefined, { class: 'provider-card-heading' })
    const initials = p.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()
    const name = el('div')
    name.append(el('h2', p.name, { id: 'provider-' + p.id }),
      el('span', categoryNames[p.category] ?? p.category, { class: 'provider-category' }))
    header.append(el('span', initials, { class: 'provider-avatar', 'aria-hidden': 'true' }), name)
    item.append(header)
    const status = el('p', '', { class: 'provider-poll-status' })
    const timing = el('p', '', { class: 'provider-timing' })
    function updateStatus() {
      const rows = (snapshot?.items ?? []).filter(row => active.some(m => m.id === row.monitorId))
      const expired = row => row.validUntil && Date.parse(row.validUntil) <= Date.now()
      let label = 'Not monitoring', tone = 'muted'
      if (p.retired) label = 'Provider unavailable'
      else if (active.length) {
        if (!statusAvailable) label = 'Status unavailable'
        else if (rows.some(row => row.freshness === 'unavailable')) label = 'Polling unavailable'
        else if (rows.length < active.length || rows.some(row => row.freshness === 'pending' || !row.lastValidAt))
          label = 'Waiting for first poll'
        else if (rows.some(row => row.freshness !== 'fresh' || expired(row))) label = 'Stale data'
        else if (rows.some(row => ['major', 'partial', 'degraded'].includes(row.impact))) {
          label = 'Service disruption'; tone = 'attention'
        } else if (rows.some(row => row.activeMaintenance)) label = 'Maintenance'
        else if (rows.every(row => row.impact === 'operational' && row.coverage === 'complete')) {
          label = active.some(m => m.components.length || m.regions.length) ? 'Monitored scope operational' : 'Operational'
          tone = 'good'
        } else label = 'Availability unknown'
      }
      status.textContent = label
      status.dataset.tone = tone
      const last = rows.map(row => row.lastValidAt).filter(Boolean).sort()[0]
      const next = rows.map(row => row.nextAt).filter(Boolean).sort()[0]
      timing.textContent = active.length
        ? 'Last valid check ' + date(last) + (next ? ' · Next ' + date(next) : '')
        : 'Checks begin when monitoring is on.'
    }
    statusUpdates.push(updateStatus)
    updateStatus()
    item.append(status, timing)
    const cadence = p.intervalSeconds >= 60 && p.intervalSeconds % 60 === 0
      ? p.intervalSeconds / 60 + ' min' : p.intervalSeconds + ' s'
    item.append(el('p', 'Default check interval · ' + cadence, { class: 'provider-cadence' }),
      el('p', p.capabilities.map(value => capabilityNames[value] ?? value).join(' · ') || 'Provider-wide status', { class: 'provider-capabilities' }))
    if (p.homepage?.startsWith('https://'))
      item.append(el('a', 'Official status page', { href: p.homepage, rel: 'noreferrer', target: '_blank' }))
    if (p.limitations.length) {
      const details = el('details', undefined, { class: 'provider-limitations' })
      details.append(el('summary', 'Coverage notes'))
      for (const text of p.limitations) details.append(el('p', text))
      item.append(details)
    }
    const error = el('p', '', { role: 'alert', class: 'provider-error' })
    item.append(error)
    if (operate) {
      const creationKey = crypto.randomUUID()
      const toggle = el('button', undefined, {
        type: 'button', role: 'switch', 'aria-checked': String(active.length > 0),
        'aria-label': 'Monitor ' + p.name, class: 'provider-toggle',
      })
      toggle.append(el('span', undefined, { class: 'switch-track', 'aria-hidden': 'true' }),
        el('span', active.length ? 'Monitoring on' : 'Monitoring off'))
      toggle.disabled = p.retired && !active.length
      toggle.addEventListener('click', async () => {
        toggle.disabled = true
        toggle.setAttribute('aria-busy', 'true')
        error.textContent = ''
        try {
          if (active.length) {
            for (const monitor of active) {
              const body = monitorBody(monitor, false)
              await api('/api/v1/monitors/' + monitor.id, 'PUT', body, { 'If-Match': '"' + monitor.version + '"' })
            }
          } else if (matches.length) {
            const monitor = matches[0]
            const body = monitorBody(monitor, true)
            await api('/api/v1/monitors/' + monitor.id, 'PUT', body, { 'If-Match': '"' + monitor.version + '"' })
          } else {
            await api('/api/v1/monitors', 'POST', { name: p.name, providerId: p.id, enabled: true,
              components: [], regions: [], includeUnspecified: true }, { 'Idempotency-Key': creationKey })
          }
          if (session.setup?.step === 'provider') location.assign('/?view=overview')
          else {
            try { sessionStorage.setItem('statusrook-provider-focus', p.id) } catch {}
            location.reload()
          }
        } catch (e) {
          error.textContent = e.message + ' Reload to confirm current monitoring settings before trying again.'
          // A multi-monitor operation can partly succeed. Do not retry stale versions.
          toggle.disabled = true
          const reload = action('Reload monitoring settings', () => location.reload())
          toggle.after(reload)
          reload.focus()
        } finally {
          toggle.removeAttribute('aria-busy')
        }
      })
      item.append(toggle)
      if (restoreProviderFocus === p.id) requestAnimationFrame(() => toggle.focus())
      if (matches.length > 1) item.append(el('p',
        'Turning off pauses all monitors. Turning on resumes your most recent monitor.',
        { class: 'provider-timing' }))
    } else item.append(el('p', active.length ? 'Monitoring on' : 'Monitoring off', { class: 'provider-readonly' }))
    for (const m of matches) {
      const row = el('div', undefined, { class: 'monitor' })
      row.append(el('span', m.name + ' · ' + (m.enabled ? 'Enabled' : 'Disabled')))
      if (operate) {
        const editButton = action('Edit ' + m.name, () => openEditor(p, m, editButton))
        row.append(editButton)
      }
      item.append(row)
    }
    if (operate) {
      const button = action('Add monitor', () => openEditor(p, undefined, button))
      button.disabled = p.retired
      button.classList.add('provider-add')
      item.append(button)
    }
    grid.append(item)
  }
}
