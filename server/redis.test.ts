import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { Hono } from 'hono'
import type Redis from 'ioredis'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleError } from './errors'
import { createRateLimiter } from './ratelimit'
import { openRedis } from './redis'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe.skipIf(spawnSync('redis-server', ['--version']).status !== 0)('a break of Redis', () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'redis-')), 's')
  let server: ChildProcess
  let redis: Redis
  const start = () => { server = spawn('redis-server', ['--port', '0', '--unixsocket', socket, '--save', '', '--appendonly', 'no'], { stdio: 'ignore' }) }
  const stop = async () => { server.kill('SIGKILL'); await once(redis, 'close') }
  const took = async (run: () => Promise<unknown>) => { const t = Date.now(); await run(); return Date.now() - t }

  beforeAll(async () => {
    for (const method of ['error', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => {})
    start()
    redis = await openRedis(socket)
  })
  beforeEach(async () => { await redis.ping() })
  afterAll(() => { redis?.disconnect(); server?.kill('SIGKILL') })

  it('of under 1 s gives no error', async () => {
    await stop()
    const results = Promise.all([redis.set('a', '1'), redis.pipeline().set('b', '1').set('c', '1').exec(), redis.get('none')])
    await wait(800)
    start()
    expect(await results).toEqual(['OK', [[null, 'OK'], [null, 'OK']], null])
  })

  it('that is long gives a 503 within 3 s, and a failed command does not run later', async () => {
    const app = new Hono()
    app.onError(handleError)
    app.use(createRateLimiter(redis, { rules: [{ prefix: '/', limit: 5, window: 60 }] }))
    app.get('/', async (c) => c.text(String(await redis.set('late', '1'))))
    await stop()
    let status = 0
    expect(await took(async () => { status = (await app.request('/')).status })).toBeLessThan(3000)
    expect(status).toBe(503)
    const failed = (await redis.pipeline().set('late', '1').set('late2', '1').exec())!
    expect(failed.every(([err]) => err)).toBe(true)

    start()
    const kept = redis.pipeline().set('new', '1').get('new').exec()
    expect(await kept).toEqual([[null, 'OK'], [null, '1']])
    expect(await redis.mget('late', 'late2', 'new')).toEqual([null, null, '1'])
  })

  it('that halts the server gives an error in time, and later answers go to the correct commands', async () => {
    await redis.set('x', 'x')
    server.kill('SIGSTOP')
    expect(await took(() => expect(redis.get('x')).rejects.toThrow('Command timed out'))).toBeLessThan(2000)
    server.kill('SIGCONT')
    await redis.set('y', 'y')
    expect(await redis.get('y')).toBe('y')
  })
})
