// Used by the HTTP endpoint and the browser's frozen report snapshot.
function cell(value) {
  if (typeof value === 'number') return String(value)
  const text = String(value ?? '')
  const prefix = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(text) ? "'" : ''
  return '"' + prefix + text.replaceAll('"', '""') + '"'
}

export function* reportCsv(report) {
  const columns = ['monitorId','name','providerId','monitoredSeconds','knownSeconds','unknownSeconds',
    'impactSeconds','maintenanceSeconds','incidents','newIncidents','maintenanceEvents','coveragePercent']
  yield ['fromUTC','toUTC','provenance','componentId','regionId', ...columns].join(',') + '\r\n'
  for (const row of report.rows) {
    yield [report.from,report.to,report.provenance,report.componentId,report.regionId,...columns.map(k => row[k])]
      .map(cell).join(',') + '\r\n'
  }
}
