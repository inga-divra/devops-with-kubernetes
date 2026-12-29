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

// Exercise 4.2: the "break the app" button.
// BREAK_ENABLED ("true" or "false") shows the button and allows POST /break.
// BREAK_COOLDOWN_SECONDS: the app can be broken only when the container has
// been running at least this long. A break restarts the container, so one
// visitor can take the app down for about 30 seconds at most once per period.
const BREAK_ENABLED_VALUE = requireEnv('BREAK_ENABLED')
if (!['true', 'false'].includes(BREAK_ENABLED_VALUE)) {
  console.error('BREAK_ENABLED must be "true" or "false"')
  process.exit(1)
}
const BREAK_ENABLED = BREAK_ENABLED_VALUE === 'true'
const BREAK_COOLDOWN_SECONDS = Number(requireEnv('BREAK_COOLDOWN_SECONDS'))
if (!(BREAK_COOLDOWN_SECONDS >= 0)) {
  console.error('BREAK_COOLDOWN_SECONDS must be 0 or a positive number')
  process.exit(1)
}
// The readiness check asks todo-backend whether it can reach the database.
// It is shorter than timeoutSeconds of the readinessProbe in the Deployment.
const BACKEND_READY_URL = new URL('/readyz', TODO_BACKEND_URL).href
const READY_TIMEOUT_MS = 2000

// true after the button is pressed. Only a restart of the container (by the
// livenessProbe) makes the app work again: the value lives only in memory.
let broken = false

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
  const items = todos.map(renderTodo).join('\n')
  return `      <ul>\n${items}\n      </ul>`
}

// Exercise 4.5: a todo that is not done has a "Mark done" button; a done todo
// is crossed out and has the label "Done". todo-backend sends the id and the
// done field; the id is checked again, because it is put into the HTML.
const renderTodo = (todo) => {
  const text = `<span class="text">${escapeHtml(todo.text)}</span>`
  if (todo.done === true) {
    return `        <li class="done">${text}<span class="status">Done</span></li>`
  }
  if (!Number.isSafeInteger(todo.id) || todo.id < 1) {
    return `        <li>${text}</li>`
  }
  return `        <li data-id="${todo.id}">${text}<button type="button" class="mark-done">Mark done</button></li>`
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
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 12px;
        padding: 14px 18px;
        background: #f8f8f8;
        border-left: 4px solid #4caf50;
        border-radius: 4px;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
      }
      li .text {
        overflow-wrap: anywhere;
      }
      li button.mark-done {
        flex-shrink: 0;
        padding: 6px 12px;
        font-size: 0.85rem;
        font-weight: 400;
        background: #2f6fd6;
      }
      li button.mark-done:hover {
        background: #2559ad;
      }
      li button.mark-done:disabled {
        background: #8aa8d8;
        cursor: wait;
      }
      li.done {
        background: #efefef;
        border-left-color: #9e9e9e;
      }
      li.done .text {
        color: #777;
        text-decoration: line-through;
      }
      li .status {
        flex-shrink: 0;
        font-weight: 600;
        color: #2e7d32;
      }
      p.error {
        color: #c62828;
      }
      form.break {
        display: block;
        margin-top: 32px;
      }
      form.break button {
        font-weight: 400;
        background: #d9534f;
      }
      form.break button:hover {
        background: #c9302c;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>Todo App</h1>
      <p><small>Deployed by Argo CD from main (exercise 4.8)</small></p>
      <img src="/image" alt="Random image">

      <form method="POST" action="/todos">
        <input type="text" name="todo" maxlength="140" required placeholder="Enter a new todo (max 140 characters)">
        <button type="submit">Send</button>
      </form>

      <h2>Todos</h2>
      <p class="error" id="error" hidden></p>
${renderTodos(todos)}
${renderBreakButton()}
    </main>
    <script>
      // Exercise 4.5: "Mark done" sends PUT /todos/<id>. Only after a
      // successful answer the todo is shown as done; the other todos stay
      // on the page as they are.
      const error = document.getElementById('error')
      document.querySelectorAll('button.mark-done').forEach((button) => {
        button.addEventListener('click', async () => {
          const item = button.closest('li')
          button.disabled = true
          error.hidden = true
          try {
            const response = await fetch('/todos/' + encodeURIComponent(item.dataset.id), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ done: true }),
            })
            if (!response.ok) {
              throw new Error('status ' + response.status)
            }
            const status = document.createElement('span')
            status.className = 'status'
            status.textContent = 'Done'
            item.classList.add('done')
            button.replaceWith(status)
          } catch (e) {
            button.disabled = false
            error.textContent = 'Could not mark the todo as done, try again later.'
            error.hidden = false
          }
        })
      })
    </script>
  </body>
</html>
`

// Exercise 4.2. A form with POST, so a link preview or a crawler following
// links can never break the app.
const renderBreakButton = () => {
  if (!BREAK_ENABLED) {
    return ''
  }
  return `      <form class="break" method="POST" action="/break">
        <button type="submit">break the app</button>
      </form>`
}

// Shown while the app is broken. The page itself asks /readyz every 3 seconds
// and goes back to the todo list when the restarted app is ready again; while
// the container restarts the requests fail and are simply tried again.
const renderFailurePage = () => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Todo App - System Failure</title>
    <style>
      body {
        margin: 0;
        padding: 48px 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        background: #fdf0f0;
      }
      section {
        max-width: 640px;
        margin: 0 auto;
        padding: 32px 24px;
        text-align: center;
        color: #8b1e1e;
        background: #f9e3e3;
        border: 2px solid #e0a8a8;
        border-radius: 12px;
      }
      h1 {
        margin: 0 0 20px;
        font-size: 2.6rem;
      }
      p {
        margin: 0;
        font-size: 1.3rem;
      }
      small {
        display: block;
        margin-top: 20px;
        color: #a35a5a;
      }
    </style>
  </head>
  <body>
    <section>
      <h1>System Failure</h1>
      <p>The Todo App is currently unhealthy. Please wait for recovery.</p>
      <small>This page reloads by itself when the app works again.</small>
    </section>
    <script>
      setInterval(async () => {
        try {
          const response = await fetch('/readyz', { cache: 'no-store' })
          if (response.ok) {
            location.replace('/')
          }
        } catch {
          // The app is restarting; try again in 3 seconds
        }
      }, 3000)
    </script>
  </body>
</html>
`

const sendHtml = (res, statusCode, html) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(html)
}

const sendJson = (res, statusCode, data) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

const sendText = (res, statusCode, text) => {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(text)
}

// POST /break: from now on every request fails and /healthz answers 500.
// Nothing is deleted: the todos, the database and the volume are not touched.
const breakApp = (res) => {
  if (!BREAK_ENABLED) {
    sendText(res, 404, 'Not found')
    return
  }
  const waitSeconds = Math.ceil(BREAK_COOLDOWN_SECONDS - process.uptime())
  if (waitSeconds > 0) {
    console.log(`Break refused: the app was (re)started recently, ${waitSeconds} s left`)
    sendText(res, 429, `The app was started recently. It can be broken again in ${waitSeconds} seconds.`)
    return
  }
  if (!broken) {
    broken = true
    console.error('APP_BROKEN: the break button was pressed. /healthz now answers 500, the livenessProbe will restart the container')
  }
  sendHtml(res, 500, renderFailurePage())
}

// Exercise 4.2, livenessProbe: is this process still working? It does not
// check todo-backend or the database, so their outage never restarts it.
const checkHealth = (res) => {
  if (broken) {
    sendText(res, 500, 'broken')
    return
  }
  sendText(res, 200, 'ok')
}

// Exercise 4.2, readinessProbe: the app can serve todos only when it is not
// broken and todo-backend is ready, which means that the database answers.
const checkReady = async (res) => {
  if (broken) {
    sendText(res, 503, 'not ready: broken')
    return
  }
  try {
    const response = await fetch(BACKEND_READY_URL, { signal: AbortSignal.timeout(READY_TIMEOUT_MS) })
    if (!response.ok) {
      throw new Error(`status ${response.status}`)
    }
    sendText(res, 200, 'ready')
  } catch (error) {
    // The details go to the log only, the public answer stays short
    console.error(`Not ready: todo-backend ${BACKEND_READY_URL}: ${error.message}`)
    sendText(res, 503, 'not ready: todo-backend or database not available')
  }
}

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

// Exercise 4.5: the "Mark done" button sends PUT /todos/<id> here, and it is
// forwarded to todo-backend as PUT /todos/<id> with {"done": true}. The id is
// checked first, so nothing but a number is ever put into the backend URL.
// The answer of todo-backend (status and JSON) is passed back to the browser.
const markDone = async (res, idText) => {
  if (!/^[1-9][0-9]{0,9}$/.test(idText)) {
    sendJson(res, 400, { error: 'Todo id must be a positive whole number' })
    return
  }
  const url = new URL(`/todos/${idText}`, TODO_BACKEND_URL).href
  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ done: true }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const text = await response.text()
    if (!response.ok) {
      console.error(`todo-backend did not mark todo ${idText} as done: ${response.status} ${text}`)
    }
    res.statusCode = response.status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(text)
  } catch (error) {
    console.error(`Could not send PUT ${url}: ${error.message}`)
    sendJson(res, 503, { error: 'todo-backend is not available, try again later' })
  }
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
  if (req.method === 'GET' && req.url === '/healthz') {
    checkHealth(res)
    return
  }

  if (req.method === 'GET' && req.url === '/readyz') {
    checkReady(res)
    return
  }

  if (req.method === 'POST' && req.url === '/break') {
    breakApp(res)
    return
  }

  // A broken app does not do its normal work any more, not even adding todos
  if (broken) {
    sendHtml(res, 500, renderFailurePage())
    return
  }

  if (req.method === 'GET' && req.url === '/') {
    servePage(res)
    return
  }

  if (req.method === 'POST' && req.url === '/todos') {
    createTodo(req, res)
    return
  }

  // Exercise 4.5: mark a todo as done
  const todoPath = req.url.match(/^\/todos\/([^/?#]+)$/)
  if (req.method === 'PUT' && todoPath) {
    markDone(res, todoPath[1])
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
    `Server started in port ${PORT}, image ${IMAGE_URL} cached ${IMAGE_CACHE_MINUTES} min in ${IMAGE_PATH}, todos from ${TODO_BACKEND_URL}, break button ${BREAK_ENABLED ? `on (cooldown ${BREAK_COOLDOWN_SECONDS} s)` : 'off'}`
  )
})

// In the container node is process 1, which ignores SIGTERM unless the app
// handles it. Without this, a restart by the livenessProbe (or a deployment)
// would wait the whole terminationGracePeriodSeconds (30 s) for SIGKILL.
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down')
  server.close(() => process.exit(0))
  // Do not wait for slow open connections for more than 3 seconds
  setTimeout(() => process.exit(0), 3000).unref()
})
