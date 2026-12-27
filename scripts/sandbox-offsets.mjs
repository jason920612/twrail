import { simulateMinutes } from './sandbox-benchmark.mjs'
import fs from 'node:fs'
const net = JSON.parse(fs.readFileSync('public/network.json')),
  core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync('public/rail.wasm'))).exports
const all = Array.from({ length: 60 }, (_, offset) => simulateMinutes(net, core, offset))
for (const k of Object.keys(all[0])) {
  const xs = all.map((r) => r[k]),
    maes = xs.map((x) => +x.candidate.mae)
  console.log(k, {
    minMAE: Math.min(...maes),
    maxMAE: Math.max(...maes),
    improvedRuns: xs.filter((x) => +x.candidate.mae < +x.baseline.mae).length,
    hits: xs.reduce((s, x) => s + x.candidate.hits, 0),
    stops: xs.reduce((s, x) => s + x.n, 0),
  })
}
