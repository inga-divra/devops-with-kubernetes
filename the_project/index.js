const http = require('http')
const fs = require('fs')
const path = require('path')

const PORT = process.env.PORT || 3000
const IMAGE_PATH = process.env.IMAGE_PATH || '/usr/src/app/files/image.jpg'
const IMAGE_URL = 'https://picsum.photos/1200'
const CACHE_TIME_MS = 10 * 60 * 1000

fs.mkdirSync(path.dirname(IMAGE_PATH), { recursive: true })

// Hardcoded for now, saving todos comes in a later exercise.
const todos = [
  'Learn Kubernetes basics',
  'Deploy application to cluster',
  'Configure persistent volumes',
]

const html = `<!DOCTYPE html>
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

      <form onsubmit="return false">
        <input type="text" name="todo" maxlength="140" placeholder="Enter a new todo (max 140 characters)">
        <button type="submit">Send</button>
      </form>

      <h2>Todos</h2>
      <ul>
${todos.map((todo) => `        <li>${todo}</li>`).join('\n')}
      </ul>
    </main>
  </body>
</html>
`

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
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(html)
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
  console.log(`Server started in port ${PORT}, image file ${IMAGE_PATH}`)
})
