const http = require('http')
const fs = require('fs')
const path = require('path')

const PORT = process.env.PORT || 3000
const IMAGE_PATH = process.env.IMAGE_PATH || '/usr/src/app/files/image.jpg'
const IMAGE_URL = 'https://picsum.photos/1200'
const CACHE_TIME_MS = 10 * 60 * 1000

fs.mkdirSync(path.dirname(IMAGE_PATH), { recursive: true })

const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Todo App</title>
  </head>
  <body>
    <h1>Todo App</h1>
    <img src="/image" alt="Random image" width="600">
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
