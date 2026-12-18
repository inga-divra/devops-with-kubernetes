const crypto = require('crypto')
const http = require('http')

const PORT = process.env.PORT || 3000

const randomString = crypto.randomUUID()

const getStatus = () => `${new Date().toISOString()}: ${randomString}`

setInterval(() => {
  console.log(getStatus())
}, 5000)

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(getStatus())
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})
