// An old Node runs this file as plain JavaScript, so it holds no types and no import statement.
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
const isOld = major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6)

if (isOld) {
  console.error(`The benchmark needs Node 22.18 or later in version 22, or Node 23.6 or later. This is ${process.versions.node}.`)
  process.exitCode = 1
} else {
  import('./main.ts')
}
