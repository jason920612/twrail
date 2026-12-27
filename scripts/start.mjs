import { execFile } from 'node:child_process'
const url = 'http://127.0.0.1:5173'
const running = await fetch(url, { signal: AbortSignal.timeout(1200) })
  .then((r) => r.text())
  .then((html) => html.includes('TWRAIL'))
  .catch(() => false)
if (!running) {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5173, strictPort: true } })
  await server.listen()
  server.printUrls()
}
if (process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url])
else console.log(url)
