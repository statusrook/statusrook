import { betterStack, mappedComponents } from './components.mjs'
import { htmlStatus } from './html.mjs'
import { summary } from './statuspage.mjs'
import { googleCloud, instatusSummary } from './cloud.mjs'
import { feed } from './xml.mjs'
import { postmark, heroku, zendesk, oracleCloud } from './services.mjs'

export const parsers = new Map([
  ['postmark', postmark],
  ['heroku', heroku],
  ['zendesk', zendesk],
  ['oci', oracleCloud],
  ['statuspage', summary],
  ['json', mappedComponents],
  ['html', htmlStatus],
  ['better-stack', betterStack],
  ['gcp', googleCloud],
  ['instatus', instatusSummary],
  ['atom', feed('atom')],
  ['rss', feed('rss')],
  ['redis-rss', feed('redis-rss')],
  ['aws', feed('aws')],
  ['azure', feed('azure')],
])
