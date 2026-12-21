const http = require('http')

// The port comes from the Kubernetes Deployment. There is no default in the code.
const PORT = process.env.PORT
if (!PORT) {
  console.error('Environment variable PORT is not set')
  process.exit(1)
}
const MAX_LENGTH = 140
const MAX_BODY_BYTES = 10 * 1024

// Todos are kept in memory. The list is empty when the pod starts.
const todos = []
let nextId = 1

const sendJson = (res, statusCode, data) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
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

  const todo = { id: nextId, text }
  nextId += 1
  todos.push(todo)
  console.log(`Created todo ${todo.id}: ${todo.text}`)
  sendJson(res, 201, todo)
}

const server = http.createServer((req, res) => {
  if (req.url === '/todos' && req.method === 'GET') {
    sendJson(res, 200, todos)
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
