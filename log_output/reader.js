const fs = require('fs')
const http = require('http')

const PORT = process.env.PORT || 3000
const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/output.txt'
const PINGPONG_URL = process.env.PINGPONG_URL || 'http://ping-pong-svc:2346/pings'
// information.txt comes from the ConfigMap, mounted as a volume.
const INFO_FILE_PATH = process.env.INFO_FILE_PATH || '/usr/src/app/config/information.txt'
// MESSAGE comes from the ConfigMap as an environment variable.
const MESSAGE = process.env.MESSAGE || ''
// Exercise 5.3: address of the greeter service. Without GREETER_URL the reader
// does not ask for a greeting and its output is the same as before.
const GREETER_URL = process.env.GREETER_URL || ''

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

// Exercise 5.3: asks the greeter service for a greeting over HTTP.
const fetchGreeting = async () => {
  try {
    const response = await fetch(GREETER_URL, { signal: AbortSignal.timeout(3000) })
    if (!response.ok) {
      throw new Error(`status ${response.status}`)
    }
    return (await response.text()).trim()
  } catch (err) {
    console.error(`Could not get a greeting from ${GREETER_URL}: ${err.message}`)
    return 'unavailable'
  }
}

// Readiness (exercise 4.1): ready only when Ping-pong returns the number of
// pongs. ping-pong-svc only sends traffic to Ready Ping-pong pods, and Ping-pong
// is Ready only with a working database. /pings does not change the counter.
const checkReady = async (res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  try {
    const response = await fetch(PINGPONG_URL, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) {
      throw new Error(`status ${response.status}`)
    }
    res.statusCode = 200
    res.end('ready')
  } catch (err) {
    res.statusCode = 503
    res.end(`not ready: no data from ${PINGPONG_URL} (${err.message})`)
  }
}

const server = http.createServer((req, res) => {
  // readinessProbe of the reader container (exercise 4.1)
  if (req.method === 'GET' && req.url === '/ready') {
    checkReady(res)
    return
  }

  if (req.method === 'GET' && req.url === '/') {
    fs.readFile(FILE_PATH, 'utf8', async (err, content) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')

      if (err) {
        res.statusCode = 503
        res.end('No output yet, try again in a few seconds')
        return
      }

      const pingPongs = await fetchPingPongs()
      const greeting = GREETER_URL ? `greetings: ${await fetchGreeting()}\n` : ''
      res.statusCode = 200
      res.end(
        `file content: ${readInformation()}\n` +
          `env variable: MESSAGE=${MESSAGE}\n` +
          `${content.trim()}\n` +
          `Ping / Pongs: ${pingPongs}\n` +
          greeting +
          // Exercise 4.7, test B: a code change deployed by GitOps
          'Deployed by Argo CD (exercise 4.7)\n'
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
