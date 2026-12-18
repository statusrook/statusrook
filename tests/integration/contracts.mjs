import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv/dist/2020.js'
import formats from 'ajv-formats'

export const spec = JSON.parse(readFileSync('docs/api/openapi.json'))
const ajv = formats(new Ajv({ strict: false, allErrors: true }))
const validators = new Map()
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({
    path, method: method.toUpperCase(), operation,
  })),
)

export function inspectContracts(t, identity = false) {
  const failures = new Set()
  const exercised = new Set()
  t.after(() => {
    for (const { path, operation } of operations) {
      if (path.endsWith('/identity') === identity && !exercised.has(operation.operationId))
        failures.add('Missing successful response: ' + operation.operationId)
    }
    assert.deepEqual([...failures], [])
  })
  return (server) => {
    server.addHook('onSend', async (request, reply, payload) => {
      const path = request.routeOptions.url?.replace(/^\/api\/v1/, '').replaceAll(':id', '{id}')
      if (!request.routeOptions.url?.startsWith('/api/v1/')) return payload
      const op = spec.paths[path]?.[request.method.toLowerCase()]
      if (!op) {
        failures.add('Undocumented operation ' + request.method + ' ' + path)
        return payload
      }
      function check(schema, value, direction) {
        if (!validators.has(schema))
          validators.set(schema, ajv.compile({ components: spec.components, ...schema }))
        const validate = validators.get(schema)
        if (!validate(value)) {
          // Never log response bodies, request values or credentials.
          for (const e of validate.errors)
            failures.add([op.operationId, direction, e.instancePath, e.message, e.params.additionalProperty].join(' '))
        }
      }
      if (reply.statusCode >= 400 && !op.responses[reply.statusCode]) {
        check(spec.components.schemas.Problem, JSON.parse(payload), 'problem')
        return payload
      }
      if (op.requestBody) check(op.requestBody.content['application/json'].schema, request.body, 'request')
      for (const param of op.parameters ?? []) {
        if (param.in === 'header' && param.required && !request.headers[param.name.toLowerCase()])
          failures.add(op.operationId + ' missing ' + param.name)
      }
      const response = op.responses[reply.statusCode]
      if (!response) failures.add(op.operationId + ' status ' + reply.statusCode)
      if (reply.statusCode < 400) exercised.add(op.operationId)
      const type = String(reply.getHeader('content-type')).split(';')[0]
      if (response?.content && !response.content[type]) failures.add(op.operationId + ' media ' + type)
      for (const header of Object.keys(response?.headers ?? {})) {
        if (!reply.getHeader(header.toLowerCase())) failures.add(op.operationId + ' missing ' + header)
      }
      if (type === 'application/json' && response?.content?.[type])
        check(response.content[type].schema, JSON.parse(payload), 'response')
      return payload
    })
    return server
  }
}
