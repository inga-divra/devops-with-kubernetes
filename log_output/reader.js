const fs = require('fs')
const http = require('http')

const PORT = process.env.PORT || 3000
const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/output.txt'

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
      res.end(content)
    })
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})
