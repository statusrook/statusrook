import { transaction } from '@statusrook/db'
import { audit } from '../auth/accounts.mjs'
import { invalid, Problem } from './problem.mjs'

export function identityRoutes(server, pool, guarded, issuer, uuid) {
  const path = '/api/v1/users/:id/identity'
  const tag = version => '"' + version + '"'
  async function slot(db, id, lock = false) {
    const { rows: [row] } = await db.query(`SELECT p.version,p.enabled,g.subject FROM app.principal p
      LEFT JOIN app.identity_grant g ON g.user_id=p.user_id AND g.issuer=$2
      WHERE p.user_id=$1` + (lock ? ' FOR UPDATE OF p' : ''), [id, issuer])
    if (!row) throw new Problem(404, 'User unavailable')
    return row
  }
  server.get(path, guarded('admin', async (req, reply) => {
    const row = await slot(pool, uuid(req.params.id))
    reply.header('etag', tag(row.version))
    return { issuer, subject: row.subject }
  }))
  async function change(req, reply, actor) {
    const id = uuid(req.params.id)
    const remove = req.method === 'DELETE'
    const subject = req.body?.subject
    if (!remove && (req.body?.issuer !== issuer || typeof subject !== 'string' ||
        !/^[!-~]{1,255}$/.test(subject) || Object.keys(req.body).length !== 2)) throw invalid()
    const expected = req.headers['if-match']
    if (!expected) throw new Problem(428, 'Read the binding before changing it')
    try {
      const version = await transaction(pool, async db => {
        const row = await slot(db, id, true)
        if (tag(row.version) !== expected) throw new Problem(412, 'Binding changed. Reload the user.')
        if (remove) {
          if (!row.subject) throw new Problem(404, 'No binding')
          await db.query('DELETE FROM app.identity_grant WHERE user_id=$1 AND issuer=$2', [id, issuer])
        } else {
          if (!row.enabled) throw new Problem(409, 'User disabled')
          if (row.subject === subject) return row.version
          await db.query(`INSERT INTO app.identity_grant(user_id,issuer,subject,bound_at) VALUES($1,$2,$3,now())
            ON CONFLICT(issuer,user_id) DO UPDATE SET subject=excluded.subject,bound_at=now()`, [id, issuer, subject])
        }
        await db.query('UPDATE app.principal SET version=version+1,updated_at=now() WHERE user_id=$1', [id])
        await db.query('DELETE FROM auth.session WHERE user_id=$1', [id])
        const action = remove ? 'unbind' : row.subject ? 'replace' : 'bind'
        await audit(db, actor.id, 'oidc.' + action, 'principal', id, {}, req.id)
        return row.version + 1
      })
      if (remove) return reply.code(204).send()
      reply.header('etag', tag(version))
      return { issuer, subject }
    } catch (error) {
      if (error.code === '23505') throw new Problem(409, 'Identity already assigned')
      throw error
    }
  }
  const mutation = guarded('admin', change, { write: true, recent: true })
  server.put(path, mutation)
  server.delete(path, mutation)
}
