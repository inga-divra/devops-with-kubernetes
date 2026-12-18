const fs = require('fs')
const http = require('http')

const PORT = process.env.PORT || 3000
const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/output.txt'
const PINGPONG_FILE_PATH =
  process.env.PINGPONG_FILE_PATH || '/usr/src/app/files-persistent/pingpong.txt'

const readPingPongs = () => {
  try {
    const value = parseInt(fs.readFileSync(PINGPONG_FILE_PATH, 'utf8'), 10)
    return Number.isNaN(value) ? 0 : value
  } catch (err) {
    return 0
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    fs.readFile(FILE_PATH, 'utf8', (err, content) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')

      if (err) {
        res.statusCode = 503
        res.end('No output yet, try again in a few seconds')
        return
      }

      res.statusCode = 200
      res.end(`${content.trim()}\nPing / Pongs: ${readPingPongs()}\n`)
    })
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})
