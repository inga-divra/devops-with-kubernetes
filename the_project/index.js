const http = require('http')
const fs = require('fs')
const path = require('path')

// All deployment settings come from environment variables (set in the Kubernetes
// Deployment and ConfigMap). There are no defaults: the app stops if one is missing.
const requireEnv = (name) => {
  const value = process.env[name]
  if (!value) {
    console.error(`Environment variable ${name} is not set`)
    process.exit(1)
  }
  return value
}

const PORT = requireEnv('PORT')
const IMAGE_PATH = requireEnv('IMAGE_PATH')
const IMAGE_URL = requireEnv('IMAGE_URL')
const TODO_BACKEND_URL = requireEnv('TODO_BACKEND_URL')
const IMAGE_CACHE_MINUTES = Number(requireEnv('IMAGE_CACHE_MINUTES'))
if (!(IMAGE_CACHE_MINUTES > 0)) {
  console.error('IMAGE_CACHE_MINUTES must be a positive number')
  process.exit(1)
}
const CACHE_TIME_MS = IMAGE_CACHE_MINUTES * 60 * 1000
const MAX_BODY_BYTES = 10 * 1024
// How long to wait for todo-backend before giving up
const REQUEST_TIMEOUT_MS = 3000

fs.mkdirSync(path.dirname(IMAGE_PATH), { recursive: true })

// Todo text comes from users, so it is escaped before it is put into the HTML.
const escapeHtml = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const renderTodos = (todos) => {
  if (todos === null) {
    return '      <p>Could not load todos, try again later.</p>'
  }
  if (todos.length === 0) {
    return '      <p>No todos yet.</p>'
  }
  const items = todos.map((todo) => `        <li>${escapeHtml(todo.text)}</li>`).join('\n')
  return `      <ul>\n${items}\n      </ul>`
}

const renderPage = (todos) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Todo App</title>
    <style>
      body {
        margin: 0;
        padding: 32px 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        color: #222;
        background: #fff;
      }
      main {
        max-width: 680px;
        margin: 0 auto;
        text-align: center;
      }
      h1 {
        margin: 0 0 24px;
        font-size: 2.2rem;
      }
      h2 {
        margin: 32px 0 16px;
        font-size: 1.6rem;
      }
      img {
        display: block;
        width: 300px;
        max-width: 100%;
        aspect-ratio: 1 / 1;
        object-fit: cover;
        margin: 0 auto 40px;
        border-radius: 8px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
      }
      form {
        display: flex;
        gap: 12px;
        max-width: 440px;
        margin: 0 auto;
      }
      input {
        flex: 1;
        min-width: 0;
        padding: 10px 12px;
        font-size: 1rem;
        border: 2px solid #4caf50;
        border-radius: 4px;
      }
      button {
        padding: 10px 18px;
        font-size: 1rem;
        font-weight: 600;
        color: #fff;
        background: #4caf50;
        border: none;
        border-radius: 4px;
        cursor: pointer;
      }
      button:hover {
        background: #43a047;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        text-align: left;
      }
      li {
        margin-bottom: 12px;
        padding: 14px 18px;
        background: #f8f8f8;
        border-left: 4px solid #4caf50;
        border-radius: 4px;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Todo App</h1>
      <img src="/image" alt="Random image">

      <form method="POST" action="/todos">
        <input type="text" name="todo" maxlength="140" required placeholder="Enter a new todo (max 140 characters)">
        <button type="submit">Send</button>
      </form>

      <h2>Todos</h2>
${renderTodos(todos)}
    </main>
  </body>
</html>
`

// Returns the todo list from todo-backend, or null if the backend does not answer.
const fetchTodos = async () => {
  try {
    const response = await fetch(TODO_BACKEND_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (!response.ok) {
      throw new Error(`status ${response.status}`)
    }
    return await response.json()
  } catch (error) {
    console.error(`Could not get todos from ${TODO_BACKEND_URL}: ${error.message}`)
    return null
  }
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

const servePage = async (res) => {
  const todos = await fetchTodos()
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(renderPage(todos))
}

// The browser sends the form here. The todo is forwarded to todo-backend as JSON,
// then the browser is redirected back to the main page.
const createTodo = async (req, res) => {
  try {
    const form = new URLSearchParams(await readBody(req))
    const response = await fetch(TODO_BACKEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: form.get('todo') || '' }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error(`todo-backend did not create the todo: ${response.status} ${await response.text()}`)
    }
  } catch (error) {
    console.error(`Could not send the todo to ${TODO_BACKEND_URL}: ${error.message}`)
  }

  res.statusCode = 302
  res.setHeader('Location', '/')
  res.end()
}

// The file modification time tells when the image was downloaded.
const imageAgeMs = () => {
  try {
    return Date.now() - fs.statSync(IMAGE_PATH).mtimeMs
  } catch {
    return Infinity
  }
}

const downloadImage = async () => {
  const response = await fetch(IMAGE_URL)
  if (!response.ok) {
    throw new Error(`Image download failed with status ${response.status}`)
  }
  const data = Buffer.from(await response.arrayBuffer())
  // Write to a temporary file first so a half-written image is never served.
  const tmpPath = `${IMAGE_PATH}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, IMAGE_PATH)
  console.log(`Downloaded a new image to ${IMAGE_PATH}`)
}

// Several requests at the same time share one download.
let downloading = null

const ensureImage = async () => {
  if (imageAgeMs() < CACHE_TIME_MS) {
    return
  }
  if (!downloading) {
    downloading = downloadImage().finally(() => {
      downloading = null
    })
  }
  try {
    await downloading
  } catch (error) {
    // If the download fails, the old image (if any) is still served.
    console.error(error.message)
  }
}

const serveImage = async (res) => {
  await ensureImage()

  if (!fs.existsSync(IMAGE_PATH)) {
    res.statusCode = 503
    res.end('Image is not available yet, try again later')
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'image/jpeg')
  res.setHeader('Cache-Control', 'no-store')
  fs.createReadStream(IMAGE_PATH).pipe(res)
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    servePage(res)
    return
  }

  if (req.method === 'POST' && req.url === '/todos') {
    createTodo(req, res)
    return
  }

  if (req.method === 'GET' && req.url === '/image') {
    serveImage(res)
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(
    `Server started in port ${PORT}, image ${IMAGE_URL} cached ${IMAGE_CACHE_MINUTES} min in ${IMAGE_PATH}, todos from ${TODO_BACKEND_URL}`
  )
})
