export class Problem extends Error {
  constructor(status, title) {
    super(title)
    this.status = status
  }
}

export const invalid = () => new Problem(400, 'Invalid request')
export function sendProblem(reply, status, title) {
  return reply.header('cache-control', 'no-store').code(status).type('application/problem+json').send({
    type: 'about:blank', title, status, detail: title, requestId: reply.request.id,
  })
}
