const fs = require('fs')
const http = require('http')

const PORT = process.env.PORT || 3000
const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/output.txt'
const PINGPONG_URL = process.env.PINGPONG_URL || 'http://ping-pong-svc:2346/pings'
// information.txt comes from the ConfigMap, mounted as a volume.
const INFO_FILE_PATH = process.env.INFO_FILE_PATH || '/usr/src/app/config/information.txt'
// MESSAGE comes from the ConfigMap as an environment variable.
const MESSAGE = process.env.MESSAGE || ''

// The file is read on every request, so a changed ConfigMap is shown without a restart.
const readInformation = () => {
  try {
    return fs.readFileSync(INFO_FILE_PATH, 'utf8').trim()
  } catch (err) {
    console.error(`Could not read ${INFO_FILE_PATH}: ${err.message}`)
    return 'unavailable'
  }
}

// Asks the Ping-pong application for the number of pongs over HTTP.
const fetchPingPongs = async () => {
  try {
    const response = await fetch(PINGPONG_URL, { signal: AbortSignal.timeout(3000) })
    if (!response.ok) {
      throw new Error(`status ${response.status}`)
    }
    return (await response.text()).trim()
  } catch (err) {
    console.error(`Could not get pongs from ${PINGPONG_URL}: ${err.message}`)
    return 'unavailable'
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    fs.readFile(FILE_PATH, 'utf8', async (err, content) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')

      if (err) {
        res.statusCode = 503
        res.end('No output yet, try again in a few seconds')
        return
      }

      const pingPongs = await fetchPingPongs()
      res.statusCode = 200
      res.end(
        `file content: ${readInformation()}\n` +
          `env variable: MESSAGE=${MESSAGE}\n` +
          `${content.trim()}\n` +
          `Ping / Pongs: ${pingPongs}\n`
      )
    })
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}, pongs from ${PINGPONG_URL}`)
})
