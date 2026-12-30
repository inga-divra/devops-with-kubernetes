const http = require('http')
const os = require('os')
const { connect } = require('@nats-io/transport-node')

// Exercise 4.6: the broadcaster. It takes the todo events that todo-backend
// publishes to NATS and sends each one to an external HTTP service
// (BROADCASTER_URL) as {"user": "bot", "message": "..."}.
//
// It runs with several replicas. All of them join the same NATS queue group,
// so NATS gives every message to only one of them: one event, one
// notification. A notification is sent once and never again (no retry), so a
// message can be lost when something fails, but it is never sent twice.

const requireEnv = (name) => {
  const value = process.env[name]
  if (!value) {
    console.error(`Environment variable ${name} is not set`)
    process.exit(1)
  }
  return value
}

const PORT = requireEnv('PORT')
const NATS_URL = requireEnv('NATS_URL')
// todos.<namespace>, the same as in todo-backend
const NATS_SUBJECT = requireEnv('NATS_SUBJECT')
// The same name in every replica and every version, otherwise NATS would see
// two groups and deliver every message twice during an update
const NATS_QUEUE = requireEnv('NATS_QUEUE')
// From a Secret, never from git: the URL of a Discord or Slack webhook or of
// webhook.site contains a token. It is never logged, only its host.
const BROADCASTER_URL = process.env.BROADCASTER_URL || ''
// Exercise 4.9: "send" (the default, production) sends to BROADCASTER_URL.
// "log" (staging) only writes every message to the log and never sends
// anything, even if a BROADCASTER_URL is set.
const BROADCASTER_MODE = process.env.BROADCASTER_MODE || 'send'
if (!['send', 'log'].includes(BROADCASTER_MODE)) {
  console.error('BROADCASTER_MODE must be "send" or "log"')
  process.exit(1)
}

// One HTTP request may take this long; then it is aborted and not repeated
const SEND_TIMEOUT_MS = 5000
const NATS_RETRY_MS = 3000
// The pod name in Kubernetes (it sets HOSTNAME), so the log shows which
// replica sent a notification
const REPLICA = process.env.HOSTNAME || os.hostname()

const log = (event, fields = {}) => {
  const line = JSON.stringify({ time: new Date().toISOString(), event, replica: REPLICA, ...fields })
  if (fields.outcome === 'error') {
    console.error(line)
  } else {
    console.log(line)
  }
}

// The URL is checked once at start. A wrong URL stops the app with a clear
// error (without printing the URL); no URL at all only means that nothing is
// sent, so a namespace without the Secret still works.
let target = null
if (BROADCASTER_MODE === 'send' && BROADCASTER_URL) {
  try {
    target = new URL(BROADCASTER_URL)
  } catch {
    log('CONFIG_ERROR', { outcome: 'error', reason: 'BROADCASTER_URL is not a valid URL' })
    process.exit(1)
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    log('CONFIG_ERROR', { outcome: 'error', reason: 'BROADCASTER_URL must start with https:// or http://' })
    process.exit(1)
  }
}

const MESSAGES = {
  created: 'A todo was created',
  done: 'A todo was marked as done',
  undone: 'A todo was marked as not done',
}

// Checks the event from NATS and makes the Generic payload. Returns null for
// a message that is not a todo event.
const toNotification = (data) => {
  let event
  try {
    event = JSON.parse(data)
  } catch {
    return null
  }
  const prefix = MESSAGES[event?.type]
  if (!prefix || typeof event.event_id !== 'string' || typeof event.todo?.text !== 'string') {
    return null
  }
  return {
    eventId: event.event_id.slice(0, 64),
    type: event.type,
    todoId: event.todo.id,
    payload: { user: 'bot', message: `${prefix}: ${event.todo.text}` },
  }
}

const send = async (data) => {
  const notification = toNotification(data)
  if (!notification) {
    log('EVENT_IGNORED', { outcome: 'rejected', reason: 'not a todo event' })
    return
  }
  const fields = { event_id: notification.eventId, type: notification.type, todo_id: notification.todoId }
  // Exercise 4.9: staging logs the whole message instead of sending it
  if (BROADCASTER_MODE === 'log') {
    log('NOTIFICATION_LOGGED', { outcome: 'ok', ...fields, message: notification.payload.message })
    return
  }
  if (!target) {
    log('NOTIFICATION_SKIPPED', { outcome: 'ok', reason: 'BROADCASTER_URL is not set', ...fields })
    return
  }
  const started = Date.now()
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Lets the receiver recognise the event; the body is exactly the
        // Generic format of the exercise
        'X-Event-Id': notification.eventId,
      },
      body: JSON.stringify(notification.payload),
      redirect: 'error',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    // The answer is not needed
    await response.body?.cancel()
    const result = { status: response.status, host: target.host, duration_ms: Date.now() - started, ...fields }
    if (response.ok) {
      log('NOTIFICATION_SENT', { outcome: 'ok', ...result })
    } else {
      log('NOTIFICATION_FAILED', { outcome: 'error', reason: 'the service did not accept it', ...result })
    }
  } catch (error) {
    // Not repeated: after a timeout the service may have the message already
    log('NOTIFICATION_FAILED', {
      outcome: 'error',
      reason: error.name === 'TimeoutError' ? 'timeout' : error.message,
      host: target.host,
      duration_ms: Date.now() - started,
      ...fields,
    })
  }
}

let nats = null
let subscribed = false
let natsConnected = false

const followNatsStatus = async (connection) => {
  for await (const status of connection.status()) {
    if (status.type === 'disconnect') {
      natsConnected = false
      log('NATS_DISCONNECTED', { outcome: 'error', reason: 'connection lost, reconnecting' })
    } else if (status.type === 'reconnect') {
      // The client subscribes again by itself, to the same queue group
      natsConnected = true
      log('NATS_CONNECTED', { outcome: 'ok', server: status.server, reconnected: true })
    }
  }
}

const start = async () => {
  while (!nats) {
    try {
      nats = await connect({
        servers: NATS_URL,
        name: `broadcaster-${REPLICA}`,
        maxReconnectAttempts: -1,
        // Notice a broken connection within about a minute
        pingInterval: 20000,
        maxPingOut: 3,
      })
    } catch (error) {
      log('NATS_UNAVAILABLE', { outcome: 'error', reason: error.message, retry_ms: NATS_RETRY_MS })
      await new Promise((resolve) => setTimeout(resolve, NATS_RETRY_MS))
    }
  }
  natsConnected = true
  log('NATS_CONNECTED', { outcome: 'ok', server: nats.getServer() })
  followNatsStatus(nats).catch(() => {})

  const subscription = nats.subscribe(NATS_SUBJECT, { queue: NATS_QUEUE })
  subscribed = true
  log('NATS_SUBSCRIBED', {
    outcome: 'ok',
    subject: NATS_SUBJECT,
    queue: NATS_QUEUE,
    mode: BROADCASTER_MODE,
    target: target ? target.host : 'not set',
  })
  // One message at a time; NATS keeps the next ones for this replica
  for await (const message of subscription) {
    await send(message.string())
  }
  subscribed = false
}

// Liveness: the process answers. Readiness: subscribed and connected to NATS.
const server = http.createServer((req, res) => {
  const ready = subscribed && natsConnected
  const status = req.url === '/healthz' ? 200 : req.url === '/readyz' ? (ready ? 200 : 503) : 404
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ status: status === 200 ? 'ok' : status === 503 ? 'not ready' : 'not found' }))
})

server.listen(PORT, () => {
  log('SERVER_STARTED', { outcome: 'ok', port: PORT })
})

// Kubernetes sends SIGTERM before it stops a pod (an update or scaling down).
// drain() leaves the queue group, so NATS gives new messages to the other
// replicas, and finishes the messages this replica already has.
let stopping = false
const stop = async (signal) => {
  if (stopping) {
    return
  }
  stopping = true
  log('SHUTDOWN', { outcome: 'ok', signal })
  try {
    if (nats && !nats.isClosed()) {
      await nats.drain()
    }
  } catch (error) {
    log('SHUTDOWN_ERROR', { outcome: 'error', reason: error.message })
  }
  server.close()
  process.exit(0)
}
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))

start().catch((error) => {
  log('BROADCASTER_FAILED', { outcome: 'error', reason: error.message })
  process.exit(1)
})
