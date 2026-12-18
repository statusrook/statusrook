import { publicUrl } from '@statusrook/shared/network'

export const chatKinds = ['slack', 'discord', 'teams']

export function chatUrl(kind, value) {
  const url = new URL(value)
  // Workflow signatures include encoded slashes in the query. Validate the
  // authority and path separately and never decode/rebuild the signed query.
  if (kind === 'teams') {
    publicUrl(value.split('?')[0])
    if (
      /^[a-z0-9-]+\.environment\.api\.powerplatform\.com$/.test(url.hostname) &&
      /^\/powerautomate\/automations\/direct\/workflows\/[a-f0-9-]+\/triggers\/manual\/paths\/invoke$/i.test(
        url.pathname,
      ) &&
      url.searchParams.get('sig') &&
      !/[#\\\s]/.test(value)
    )
      return url
  } else {
    publicUrl(value)
    if (
      !url.search &&
      kind === 'slack' &&
      url.hostname === 'hooks.slack.com' &&
      /^\/services\/[\w-]+\/[\w-]+\/[\w-]+$/.test(url.pathname)
    )
      return url
    if (
      !url.search &&
      kind === 'discord' &&
      url.hostname === 'discord.com' &&
      /^\/api(?:\/v10)?\/webhooks\/\d+\/[\w.-]+$/.test(url.pathname)
    ) {
      url.searchParams.set('wait', 'true')
      return url
    }
  }
  throw new Error('configuration')
}

export function chatMessage(kind, p) {
  const summary = [
    'StatusRook ' + (p.test ? 'test' : p.type),
    p.providerId,
    p.phase,
    p.impact,
    p.reason,
    p.summaryCount && 'Events in summary ' + p.summaryCount,
  ]
    .filter(Boolean)
    .join(' · ')
  const text =
    summary
      .slice(0, 1000)
      .replace(/[\uD800-\uDBFF]$/, '')
      .replaceAll('@', '＠') +
    '\nDelivery ' +
    p.deliveryId
  if (kind === 'slack') {
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return {
      text: escaped,
      mrkdwn: false,
      unfurl_links: false,
      unfurl_media: false,
      blocks: [{ type: 'section', text: { type: 'plain_text', text, emoji: false } }],
    }
  }
  if (kind === 'discord') return { embeds: [{ description: text }], allowed_mentions: { parse: [] } }
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: { type: 'AdaptiveCard', version: '1.2', body: [{ type: 'TextBlock', wrap: true, text }] },
      },
    ],
  }
}

export function confirmation(kind, status, body, retryAfterSeconds) {
  let data
  if (kind === 'discord') {
    try {
      data = JSON.parse(body)
    } catch {
      /* No confirmation */
    }
    if (status === 429 && Number.isFinite(data?.retry_after))
      retryAfterSeconds = Math.max(retryAfterSeconds || 0, data.retry_after)
  }
  if (
    status >= 200 &&
    status < 300 &&
    (status !== 200 ||
      (kind === 'slack' ? body.trim() !== 'ok' : typeof data?.id !== 'string' || !/^\d+$/.test(data.id)))
  )
    return { error: 'unconfirmed' }
  return { status, retryAfterSeconds }
}
