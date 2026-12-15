import { invalid } from './problem.mjs'

export function zoneInput(value) {
  if (typeof value !== 'string' || !/^[A-Za-z_]+(?:\/[A-Za-z0-9+_-]+)*$/.test(value)) throw invalid()
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
  } catch {
    throw invalid()
  }
  return value
}
