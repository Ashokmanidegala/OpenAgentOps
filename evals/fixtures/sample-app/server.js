const http = require('node:http')

const port = process.env.PORT || 3000
const greeting = process.env.GREETING || 'hello from sample-api'

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: true, message: greeting, path: req.url }))
})

server.listen(port, () => {
  console.log(`sample-api listening on ${port}`)
})
