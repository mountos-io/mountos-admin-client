import Redis, { type Command } from 'ioredis'

// The longest wait for one command. A request that needs Redis sends at most two commands one
// after the other when Redis does not answer (the rate limit, then the session check).
export const REDIS_TIMEOUT_MS = 1400
const MAX_RECONNECT_DELAY_MS = 250

// The commands and pipelines that already failed for their caller.
const failed = new WeakSet<object>()

// A command that timed out stays in the queues of ioredis, which sends it after a reconnect. This
// would, for example, use up a refresh token after the user got the 503. So a failed command is not
// sent. A pipeline goes as a whole or not at all, because ioredis counts its commands.
class SessionRedis extends Redis {
  override sendCommand(command: Command, stream?: Parameters<Redis['sendCommand']>[1]) {
    const unit = stream ?? command
    if (failed.has(unit)) {
      command.reject(new Error('Command timed out'))
      return command.promise
    }
    command.promise.catch(() => failed.add(unit))
    return super.sendCommand(command, stream)
  }
}

/** Connects to Redis. Later, a command that waits for a lost connection fails after REDIS_TIMEOUT_MS. */
export async function openRedis(url: string): Promise<Redis> {
  const redis = new SessionRedis(url)
  let down = false
  redis.on('error', (err) => {
    if (!down) console.error('redis: connection failed, reconnecting:', err)
    down = true
  })
  redis.on('ready', () => {
    if (down) console.log('redis: connected again')
    down = false
  })
  // At the start of the server, Redis can start at the same time, so this waits with the defaults.
  await redis.ping()
  Object.assign(redis.options, {
    commandTimeout: REDIS_TIMEOUT_MS,
    retryStrategy: (times: number) => Math.min(times * 50, MAX_RECONNECT_DELAY_MS),
  })
  return redis
}

export const NO_REDIS_ANSWER = 'the session store does not answer, try again'

/** True for the error of a command that got no answer from Redis. */
export const isRedisOutage = (err: unknown) =>
  err instanceof Error && (err.name === 'MaxRetriesPerRequestError' || err.message === 'Command timed out')
