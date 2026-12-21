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

// Creates the table if it does not exist yet. Existing todos are never deleted.
const initDb = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS todos (
      id SERIAL PRIMARY KEY,
      text VARCHAR(${MAX_LENGTH}) NOT NULL
    )
  `)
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

const sendJson = (res, statusCode, data) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}

// If the database does not answer, the response is 503, never an empty list.
const sendDbError = (res, error) => {
  if (error) {
    console.error(`Database query failed: ${error.message}`)
  }
  sendJson(res, 503, { error: 'Database is not available, try again later' })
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
    sendDbError(res)
    return
  }
  try {
    const result = await pool.query('SELECT id, text FROM todos ORDER BY id')
    sendJson(res, 200, result.rows)
  } catch (error) {
    sendDbError(res, error)
  }
}

const createTodo = async (req, res) => {
  let data
  try {
    data = JSON.parse(await readBody(req))
  } catch {
    sendJson(res, 400, { error: 'Request body must be JSON, for example {"text": "Buy milk"}' })
    return
  }

  const text = typeof data?.text === 'string' ? data.text.trim() : ''
  if (text.length === 0) {
    sendJson(res, 400, { error: 'Todo text must not be empty' })
    return
  }
  if (text.length > MAX_LENGTH) {
    sendJson(res, 400, { error: `Todo text must be at most ${MAX_LENGTH} characters` })
    return
  }

  if (!dbReady) {
    sendDbError(res)
    return
  }
  try {
    const result = await pool.query('INSERT INTO todos (text) VALUES ($1) RETURNING id, text', [text])
    const todo = result.rows[0]
    console.log(`Created todo ${todo.id}: ${todo.text}`)
    sendJson(res, 201, todo)
  } catch (error) {
    sendDbError(res, error)
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/todos' && req.method === 'GET') {
    getTodos(res)
    return
  }

  if (req.url === '/todos' && req.method === 'POST') {
    createTodo(req, res)
    return
  }

  sendJson(res, 404, { error: 'Not found' })
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})

waitForDb()
