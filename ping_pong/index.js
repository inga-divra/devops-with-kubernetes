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

// How long to wait before trying to set up the database again
const DB_RETRY_MS = 3000
// The table has one row that holds the counter
const COUNTER_ID = 1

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
  console.error(`Database connection error: ${error.message}`)
})

let dbReady = false

// Creates the table and the counter row if they do not exist yet.
// Existing data is never changed here.
const initDb = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pingpong_counter (
      id INTEGER PRIMARY KEY,
      value INTEGER NOT NULL
    )
  `)
  await pool.query(
    'INSERT INTO pingpong_counter (id, value) VALUES ($1, 0) ON CONFLICT (id) DO NOTHING',
    [COUNTER_ID]
  )
}

// The database may start later than this application, so keep trying.
const waitForDb = async () => {
  while (!dbReady) {
    try {
      await initDb()
      dbReady = true
      console.log(`Connected to PostgreSQL at ${PGHOST}:${PGPORT}, database ${PGDATABASE}`)
    } catch (error) {
      console.error(`Database is not available yet (${error.message}), retrying in ${DB_RETRY_MS} ms`)
      await new Promise((resolve) => setTimeout(resolve, DB_RETRY_MS))
    }
  }
}

// One UPDATE statement increases the counter and returns the value before the
// increase. It is atomic, so parallel requests never get the same number.
const nextPong = async () => {
  const result = await pool.query(
    'UPDATE pingpong_counter SET value = value + 1 WHERE id = $1 RETURNING value - 1 AS pong',
    [COUNTER_ID]
  )
  return result.rows[0].pong
}

const getPings = async () => {
  const result = await pool.query('SELECT value FROM pingpong_counter WHERE id = $1', [COUNTER_ID])
  return result.rows[0].value
}

const sendText = (res, statusCode, text) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.end(text)
}

// If the database does not answer, the response is 503. The counter is never
// shown as 0 just because the database is down.
const handle = async (res, action) => {
  if (!dbReady) {
    sendText(res, 503, 'Database is not ready yet, try again later')
    return
  }
  try {
    sendText(res, 200, await action())
  } catch (error) {
    console.error(`Database query failed: ${error.message}`)
    sendText(res, 503, 'Database is not available, try again later')
  }
}

const server = http.createServer((req, res) => {
  // Since exercise 3.4 the counter is at /. Clients still use /pingpong:
  // the HTTPRoute rewrites /pingpong to / before the request reaches the app.
  if (req.method === 'GET' && req.url === '/') {
    handle(res, async () => `pong ${await nextPong()}`)
    return
  }

  // Health check of the GKE load balancer (HealthCheckPolicy). It does not use
  // the database and does not change the counter.
  if (req.method === 'GET' && req.url === '/healthz') {
    sendText(res, 200, 'ok')
    return
  }

  // Used by the Log output application: returns how many pongs have been sent.
  if (req.method === 'GET' && req.url === '/pings') {
    handle(res, async () => `${await getPings()}`)
    return
  }

  sendText(res, 404, 'Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})

waitForDb()
