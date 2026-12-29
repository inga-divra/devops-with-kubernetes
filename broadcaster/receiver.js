const http = require('http')

// Exercise 4.6, for tests only: a small Generic HTTP receiver. It runs inside
// the cluster, only in branch environments, and is not reachable from the
// internet. It logs every notification it gets and warns when the same event
// (header X-Event-Id) comes a second time, so duplicates are easy to count:
//
//   kubectl logs deploy/notification-receiver -n <namespace> --tail=-1 | grep -c NOTIFICATION_RECEIVED
//   kubectl logs deploy/notification-receiver -n <namespace> --tail=-1 | grep -c DUPLICATE_NOTIFICATION
//
// It needs no credentials and keeps nothing but the event ids in memory.

const PORT = process.env.PORT || '3000'
const MAX_BODY_BYTES = 10 * 1024
// Remembered event ids; the oldest are forgotten after this many
const MAX_IDS = 10000

const seen = new Set()
let received = 0
let duplicates = 0

const log = (event, fields = {}) => {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}

const answer = (res, status, data) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz' && req.method === 'GET') {
    answer(res, 200, { status: 'ok', received, duplicates })
    return
  }
  if (req.url !== '/notify' || req.method !== 'POST') {
    answer(res, 404, { error: 'Not found, use POST /notify' })
    return
  }

  let body = ''
  let tooLarge = false
  req.setEncoding('utf8')
  req.on('data', (chunk) => {
    body += chunk
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      tooLarge = true
      req.destroy()
    }
  })
  req.on('end', () => {
    if (tooLarge) {
      return
    }
    let data
    try {
      data = JSON.parse(body)
    } catch {
      log('NOTIFICATION_INVALID', { reason: 'not JSON' })
      answer(res, 400, { error: 'Body must be JSON' })
      return
    }
    if (data?.user !== 'bot' || typeof data?.message !== 'string') {
      log('NOTIFICATION_INVALID', { reason: 'not {"user": "bot", "message": "..."}' })
      answer(res, 400, { error: 'Body must be {"user": "bot", "message": "..."}' })
      return
    }

    const eventId = String(req.headers['x-event-id'] || '').slice(0, 64)
    received += 1
    if (eventId && seen.has(eventId)) {
      duplicates += 1
      log('DUPLICATE_NOTIFICATION', { event_id: eventId, message: data.message, received, duplicates })
    } else {
      if (eventId) {
        seen.add(eventId)
        if (seen.size > MAX_IDS) {
          seen.delete(seen.values().next().value)
        }
      }
      log('NOTIFICATION_RECEIVED', { event_id: eventId || null, user: data.user, message: data.message, received })
    }
    answer(res, 200, { status: 'received' })
  })
})

server.listen(PORT, () => {
  log('RECEIVER_STARTED', { port: PORT })
})

process.on('SIGTERM', () => {
  log('RECEIVER_STOPPED', { received, duplicates })
  server.close()
  process.exit(0)
})
