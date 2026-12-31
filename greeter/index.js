const http = require('http')

const PORT = process.env.PORT || 3000
// Exercise 5.3: the same image runs as version 1 and version 2 of the greeter,
// only this environment variable is different.
const VERSION = process.env.VERSION || '1'

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')

  if (req.method === 'GET' && req.url === '/') {
    res.statusCode = 200
    res.end(`Hello from version ${VERSION}`)
    return
  }

  // readinessProbe
  if (req.method === 'GET' && req.url === '/healthz') {
    res.statusCode = 200
    res.end('ok')
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Greeter version ${VERSION} started in port ${PORT}`)
})
