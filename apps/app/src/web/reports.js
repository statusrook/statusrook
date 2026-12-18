import { reportCsv } from './report-csv.js'

export async function reports({ el, api, action, all, section, announce }) {
  const [providers, monitors] = await Promise.all([all('providers'), all('monitors')])
  const form = el('form', undefined, { class: 'filters' })
  const results = el('div')
  function field(label, name, type) {
    const caption = el('label', label)
    const control = type ? el('input', undefined, { type, name }) : el('select', undefined, { name })
    caption.append(control)
    form.append(caption)
    return control
  }
  const preset = field('Time window', 'preset')
  for (const [value, label] of [['24h','Last 24 hours'],['7d','Last 7 days'],['30d','Last 30 days'],
    ['90d','Last 90 days'],['custom','Custom UTC range']]) preset.append(new Option(label, value))
  const from = field('From (UTC)', 'from', 'datetime-local')
  const to = field('To (UTC)', 'to', 'datetime-local')
  const provider = field('Provider','providerId')
  const monitor = field('Monitor','monitorId')
  const component = field('Component','componentId')
  const region = field('Region','regionId')
  function dates() {
    for (const input of [from,to]) {
      input.disabled = input.parentElement.hidden = preset.value !== 'custom'
      input.required = !input.disabled
    }
  }
  function scopes() {
    monitor.replaceChildren(new Option('All monitors',''))
    component.replaceChildren(new Option('All components',''))
    region.replaceChildren(new Option('All regions',''))
    for (const m of monitors) if (!provider.value || m.providerId === provider.value)
      monitor.append(new Option(m.name, m.id))
    for (const p of providers) {
      if (provider.value && p.id !== provider.value) continue
      for (const d of p.dimensions) {
        const label = provider.value ? d.name : p.name + ' · ' + d.name
        const select = d.kind === 'component' ? component : region
        select.append(new Option(label, d.id))
      }
    }
  }
  provider.append(new Option('All providers',''))
  for (const p of providers) provider.append(new Option(p.name, p.id))
  provider.onchange = scopes
  preset.onchange = dates
  dates()
  scopes()
  const submit = el('button', 'Run report')
  form.append(submit)
  section.append(el('h2','Observed history'), el('p','Times are UTC. Unknown time includes gaps in fresh evidence. Maintenance can overlap impact.'), form, results)
  let revision = 0
  form.oninput = () => {
    revision++
    results.replaceChildren()
    announce('Run the report to apply your filters.')
  }
  const minutes = seconds => Number((seconds / 60).toFixed(2)) + ' min'
  async function run() {
    const current = ++revision
    const params = new URLSearchParams()
    for (const input of [provider, monitor, component, region]) if (input.value) params.set(input.name, input.value)
    if (preset.value === 'custom') {
      for (const input of [from,to]) params.set(input.name, new Date(input.value + 'Z').toISOString())
      if (to.valueAsNumber <= from.valueAsNumber || to.valueAsNumber - from.valueAsNumber > 366 * 86400000 ||
          to.valueAsNumber > Date.now()) {
        announce('Choose a past UTC range of up to 366 days with the end after the start.')
        return
      }
    } else params.set('preset', preset.value)
    submit.disabled = true
    results.replaceChildren()
    announce('Calculating history…')
    try {
      const report = await api('/api/v1/reports?' + params)
      if (revision !== current) return
      announce(report.rows.length ? '' : 'No monitored time matched these filters.')
      results.append(el('p', report.provenance + ' · ' + report.from + ' to ' + report.to))
      if (!report.rows.length) return
      results.append(action('Download CSV', () => {
        const url = URL.createObjectURL(new Blob([...reportCsv(report)], { type: 'text/csv;charset=utf-8' }))
        const link = el('a', 'Download', { href: url, download: 'statusrook-history.csv' })
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
      }))
      for (const row of report.rows) {
        const card = el('article')
        card.append(el('h2', row.name + ' · ' + row.providerId),
          el('p', row.incidents + ' incidents · ' + row.newIncidents + ' new · ' + row.maintenanceEvents + ' maintenance events'),
          el('p', minutes(row.impactSeconds) + ' impacted · ' + minutes(row.maintenanceSeconds) + ' maintenance'),
          el('p', row.coveragePercent + '% coverage · ' + minutes(row.knownSeconds) + ' known · ' +
            minutes(row.unknownSeconds) + ' unknown · ' + minutes(row.monitoredSeconds) + ' monitored'))
        results.append(card)
      }
    } catch (error) {
      if (revision === current) announce(error.message)
    } finally { submit.disabled = false }
  }
  form.onsubmit = event => { event.preventDefault(); run() }
  await run()
}
