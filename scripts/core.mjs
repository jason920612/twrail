import { execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const clc = process.env.CLC || 'E:/codelang/build/clc-native.exe'
const clang = process.env.CLANG || 'C:/Program Files/LLVM/bin/clang.exe'
mkdirSync('local', { recursive: true })
const objects = []
for (const [, name] of readFileSync('core/rail.cl', 'utf8').matchAll(/^fn (\w+)/gm)) {
  const c = execFileSync(clc, ['emit-module', 'core/rail.cl', name, '--strict'], { encoding: 'utf8' })
  const args = c
    .match(/cl_api_\w+\(([^)]*)\);/)[1]
    .split(',')
    .map((_, i) => 'a' + i)
  const path = join('local', name)
  writeFileSync(
    path + '.c',
    c +
      '\nint ' +
      name +
      '(' +
      args.map((a) => 'int ' + a).join() +
      '){struct cl_result_' +
      name +
      ' r=cl_api_' +
      name +
      '(' +
      args +
      ');if(r.status)__builtin_trap();return (int)r.value;}',
  )
  execFileSync(clang, ['--target=wasm32', '-O3', '-c', path + '.c', '-o', path + '.o'])
  objects.push(path + '.o', '-Wl,--export=' + name)
}
execFileSync(clang, [
  '--target=wasm32',
  '-nostdlib',
  '-Wl,--no-entry',
  ...objects,
  '-o',
  'public/rail.wasm',
])
