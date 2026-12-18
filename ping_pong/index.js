const fs = require('fs')
const http = require('http')
const path = require('path')

const PORT = process.env.PORT || 3000
const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/pingpong.txt'

fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true })

const readCounter = () => {
  try {
    const value = parseInt(fs.readFileSync(FILE_PATH, 'utf8'), 10)
    return Number.isNaN(value) ? 0 : value
  } catch (err) {
    return 0
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/pingpong') {
    const counter = readCounter()
    fs.writeFileSync(FILE_PATH, `${counter + 1}\n`)

    res.statusCode = 200
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(`pong ${counter}`)
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}, counter file ${FILE_PATH}`)
})
