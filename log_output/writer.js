const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const FILE_PATH = process.env.FILE_PATH || '/usr/src/app/files/output.txt'

const randomString = crypto.randomUUID()

fs.mkdirSync(path.dirname(FILE_PATH), { recursive: true })

const writeStatus = () => {
  const line = `${new Date().toISOString()}: ${randomString}`
  fs.writeFileSync(FILE_PATH, `${line}\n`)
  console.log(line)
}

console.log(`Writer started, writing to ${FILE_PATH}`)

writeStatus()
setInterval(writeStatus, 5000)
