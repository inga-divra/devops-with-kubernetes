const http = require('http')

const PORT = process.env.PORT || 3000

// The counter is kept in memory. It starts from 0 when the pod starts.
let counter = 0

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/pingpong') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(`pong ${counter}`)
    counter += 1
    return
  }

  // Used by the Log output application: returns how many pongs have been sent.
  if (req.method === 'GET' && req.url === '/pings') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end(`${counter}`)
    return
  }

  res.statusCode = 404
  res.end('Not found')
})

server.listen(PORT, () => {
  console.log(`Server started in port ${PORT}`)
})
