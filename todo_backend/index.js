const http = require('http')
const { Pool } = require('pg')

// All settings come from environment variables (Kubernetes Deployment and Secret).
// There are no defaults in the code: the app stops if one is missing.
const requireEnv = (name) => {
  const value = process.env[name]
  if (!value) {
    console.error(`Environment variable ${name} is not set`)
    process.exit(1)
  }
  return value
}

const PORT = requireEnv('PORT')
const PGHOST = requireEnv('PGHOST')
const PGPORT = requireEnv('PGPORT')
const PGDATABASE = requireEnv('PGDATABASE')
const PGUSER = requireEnv('PGUSER')
const PGPASSWORD = requireEnv('PGPASSWORD')

const MAX_LENGTH = 140
const MAX_BODY_BYTES = 10 * 1024
// How long to wait before trying to set up the database again
const DB_RETRY_MS = 3000
// Exercise 4.2: the readiness check gives the database this long to answer.
// It is shorter than timeoutSeconds of the readinessProbe in the Deployment.
const READY_TIMEOUT_MS = 2000
// Probe requests come every few seconds. Only failed ones are logged.
const PROBE_PATHS = ['/healthz', '/readyz']
// Exercise 4.5: /todos/<id>. The id part is checked separately, so a wrong
// id gets a clear 400 instead of 404.
const TODO_PATH = /^\/todos\/([^/?#]+)$/
// The id column is SERIAL, a PostgreSQL integer
const MAX_TODO_ID = 2147483647

// Logs are written as one JSON object per line to stdout (errors to stderr).
// Kubernetes keeps them, and Alloy sends them to Loki, so they can be searched in
// Grafana. Only the event and the todo text are logged, never request headers
// or database credentials.
const log = (event, fields = {}) => {
  const line = JSON.stringify({ time: new Date().toISOString(), event, ...fields })
  if (fields.outcome === 'error') {
    console.error(line)
  } else {
    console.log(line)
  }
}

const pool = new Pool({
  host: PGHOST,
  port: Number(PGPORT),
  database: PGDATABASE,
  user: PGUSER,
  password: PGPASSWORD,
  connectionTimeoutMillis: 3000,
})

// An idle connection can break, for example when the database pod restarts.
// Without this handler the error would crash the application.
pool.on('error', (error) => {
  log('DB_CONNECTION_ERROR', { outcome: 'error', reason: error.message })
})

let dbReady = false

// Creates the table if it does not exist yet. Existing todos are never deleted.
const initDb = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS todos (
      id SERIAL PRIMARY KEY,
      text VARCHAR(${MAX_LENGTH}) NOT NULL
    )
  `)
  // Exercise 4.5: the done column, added to a table made by an older version.
  // Only adds: existing todos are kept and get done = false. Nothing happens
  // when the column is already there, so it is safe on every start.
  // ALTER TABLE needs a short exclusive lock. If something holds the table
  // (for example a running pg_dump backup), it waits at most 5 seconds, so
  // other queries are not queued behind it; then waitForDb tries again.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout = '5s'")
    await client.query('ALTER TABLE todos ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE')
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

// The database may start later than this application, so keep trying.
const waitForDb = async () => {
  while (!dbReady) {
    try {
      await initDb()
      dbReady = true
      log('DB_CONNECTED', { outcome: 'ok', host: PGHOST, port: PGPORT, database: PGDATABASE })
    } catch (error) {
      log('DB_UNAVAILABLE', { outcome: 'error', reason: error.message, retry_ms: DB_RETRY_MS })
      await new Promise((resolve) => setTimeout(resolve, DB_RETRY_MS))
    }
  }
}

const sendJson = (res, statusCode, data) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}

// If the database does not answer, the response is 503, never an empty list.
const sendDbError = (res) => {
  sendJson(res, 503, { error: 'Database is not available, try again later' })
}

// Every rejected todo is logged with the reason and the text before the 400 is sent.
const rejectTodo = (res, reason, message, fields = {}) => {
  log('TODO_REJECTED', { outcome: 'rejected', status: 400, reason, ...fields })
  sendJson(res, 400, { error: message })
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        reject(new Error('Request body is too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })

const getTodos = async (res) => {
  if (!dbReady) {
    log('TODOS_LIST_FAILED', { outcome: 'error', status: 503, reason: 'database_not_ready' })
    sendDbError(res)
    return
  }
  try {
    const result = await pool.query('SELECT id, text, done FROM todos ORDER BY id')
    sendJson(res, 200, result.rows)
  } catch (error) {
    log('TODOS_LIST_FAILED', { outcome: 'error', status: 503, reason: error.message })
    sendDbError(res)
  }
}

const createTodo = async (req, res) => {
  let body
  try {
    body = await readBody(req)
  } catch (error) {
    rejectTodo(res, 'body_too_large', `Request body must be at most ${MAX_BODY_BYTES} bytes`)
    return
  }

  let data
  try {
    data = JSON.parse(body)
  } catch {
    rejectTodo(res, 'invalid_json', 'Request body must be JSON, for example {"text": "Buy milk"}', { body })
    return
  }

  if (typeof data?.text !== 'string') {
    rejectTodo(res, 'missing_text', 'Request body must have a "text" string, for example {"text": "Buy milk"}')
    return
  }

  // Spaces at the start and the end are removed before the length is checked.
  const text = data.text.trim()
  if (text.length === 0) {
    rejectTodo(res, 'empty_text', 'Todo text must not be empty', { text, length: 0 })
    return
  }
  if (text.length > MAX_LENGTH) {
    rejectTodo(res, 'too_long', `Todo text must be at most ${MAX_LENGTH} characters`, {
      text,
      length: text.length,
      max_length: MAX_LENGTH,
    })
    return
  }

  if (!dbReady) {
    log('TODO_FAILED', { outcome: 'error', status: 503, reason: 'database_not_ready', text, length: text.length })
    sendDbError(res)
    return
  }
  try {
    const result = await pool.query('INSERT INTO todos (text) VALUES ($1) RETURNING id, text, done', [text])
    const todo = result.rows[0]
    log('TODO_CREATED', { outcome: 'created', status: 201, id: todo.id, text: todo.text, length: todo.text.length })
    sendJson(res, 201, todo)
  } catch (error) {
    log('TODO_FAILED', { outcome: 'error', status: 503, reason: error.message, text, length: text.length })
    sendDbError(res)
  }
}

// Exercise 4.5: PUT /todos/<id> sets the done field of one todo.
// The body is {"done": true} or {"done": false}; an empty body means
// {"done": true}. Sending the same request again gives the same result.
const rejectUpdate = (res, status, reason, message, fields = {}) => {
  log('TODO_UPDATE_REJECTED', { outcome: 'rejected', status, reason, ...fields })
  sendJson(res, status, { error: message })
}

const updateTodo = async (req, res, idText) => {
  // A positive whole number that fits the SERIAL (integer) column
  const id = Number(idText)
  if (!/^[1-9][0-9]{0,9}$/.test(idText) || id > MAX_TODO_ID) {
    rejectUpdate(res, 400, 'invalid_id', 'Todo id must be a positive whole number', { id: idText.slice(0, 20) })
    return
  }

  let body
  try {
    body = await readBody(req)
  } catch (error) {
    rejectUpdate(res, 400, 'body_too_large', `Request body must be at most ${MAX_BODY_BYTES} bytes`, { id })
    return
  }

  let done = true
  if (body.trim() !== '') {
    let data
    try {
      data = JSON.parse(body)
    } catch {
      rejectUpdate(res, 400, 'invalid_json', 'Request body must be JSON, for example {"done": true}', { id })
      return
    }
    if (typeof data?.done !== 'boolean') {
      rejectUpdate(res, 400, 'invalid_done', 'Request body must have a "done" boolean, for example {"done": true}', { id })
      return
    }
    done = data.done
  }

  if (!dbReady) {
    log('TODO_UPDATE_FAILED', { outcome: 'error', status: 503, reason: 'database_not_ready', id })
    sendDbError(res)
    return
  }
  try {
    const result = await pool.query('UPDATE todos SET done = $2 WHERE id = $1 RETURNING id, text, done', [id, done])
    if (result.rowCount === 0) {
      rejectUpdate(res, 404, 'not_found', `Todo ${id} does not exist`, { id })
      return
    }
    const todo = result.rows[0]
    log('TODO_UPDATED', { outcome: 'updated', status: 200, id: todo.id, done: todo.done })
    sendJson(res, 200, todo)
  } catch (error) {
    log('TODO_UPDATE_FAILED', { outcome: 'error', status: 503, reason: error.message, id })
    sendDbError(res)
  }
}

// Exercise 4.2, readinessProbe: ready only when the table is set up and the
// database answers a query right now. When PostgreSQL is down, the pod is only
// taken out of the Service; it is not restarted (see /healthz).
const checkReady = async (res) => {
  if (!dbReady) {
    sendJson(res, 503, { status: 'not ready', reason: 'database not set up yet' })
    return
  }
  let timer
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), READY_TIMEOUT_MS)
      }),
    ])
    sendJson(res, 200, { status: 'ready' })
  } catch (error) {
    // The details go to the log only, the public answer stays short
    log('READINESS_FAILED', { outcome: 'error', reason: error.message })
    sendJson(res, 503, { status: 'not ready', reason: 'database not available' })
  } finally {
    clearTimeout(timer)
  }
}

const server = http.createServer((req, res) => {
  // Request log: one line for every request when the response is sent.
  const started = Date.now()
  res.on('finish', () => {
    if (PROBE_PATHS.includes(req.url) && res.statusCode < 400) {
      return
    }
    log('HTTP_REQUEST', {
      outcome: res.statusCode < 400 ? 'ok' : 'failed',
      method: req.method,
      path: req.url,
      status: res.statusCode,
      duration_ms: Date.now() - started,
    })
  })

  if (req.url === '/todos' && req.method === 'GET') {
    getTodos(res)
    return
  }

  if (req.url === '/todos' && req.method === 'POST') {
    createTodo(req, res)
    return
  }

  // Exercise 4.5: /todos/<id>. Only PUT is allowed; the id is checked in updateTodo.
  const todoPath = req.url.match(TODO_PATH)
  if (todoPath) {
    if (req.method === 'PUT') {
      updateTodo(req, res, todoPath[1])
    } else {
      res.setHeader('Allow', 'PUT')
      sendJson(res, 405, { error: 'Method not allowed, use PUT' })
    }
    return
  }

  // Exercise 4.2, livenessProbe: the process answers HTTP. The database is not
  // checked here, so a PostgreSQL outage never causes a restart loop.
  if (req.url === '/healthz' && req.method === 'GET') {
    sendJson(res, 200, { status: 'ok' })
    return
  }

  if (req.url === '/readyz' && req.method === 'GET') {
    checkReady(res)
    return
  }

  sendJson(res, 404, { error: 'Not found' })
})

server.listen(PORT, () => {
  log('SERVER_STARTED', { outcome: 'ok', port: PORT })
})

waitForDb()
