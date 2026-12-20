#!/usr/bin/env node
/** Loopback-only deterministic browser fixture for execution-pacing experiments. */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.SKY_SPEED_LAB_PORT ?? 47831)
const page = readFileSync(join(here, 'public', 'index.html'))
const server = createServer((request, response) => {
  if (request.url === '/' || request.url?.startsWith('/?')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(page)
    return
  }
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
    return
  }
  response.writeHead(404)
  response.end('not found')
})
server.listen(port, '127.0.0.1', () => process.stdout.write(`SKY_SPEED_LAB_READY http://127.0.0.1:${port}/\n`))
const stop = () => server.close(() => process.exit(0))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
