// 构建一个可以直接在项目外安装的本地 SDK 包，完全不触发 npm publish。
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const folder = join(root, 'build', 'sdk')
mkdirSync(folder, { recursive: true })
const license = readFileSync(join(root, 'LICENSE'), 'utf8')
const fileLicense = 'SEE LICENSE IN LICENSE'
assert.equal(readFileSync(join(root, 'skill', 'LICENSE'), 'utf8'), license, 'Skill license differs from the engine license')
const dependencies = {}
for (const name of ['core', 'runtime']) {
  const cwd = join(root, 'packages', name)
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  execFileSync('pnpm', ['pack', '--pack-destination', folder], { cwd, stdio: 'inherit' })
  const file = `inkworld-${name}-${manifest.version}.tgz`
  // Check the distributable itself, including the license copied by pnpm.
  const unpack = entry => execFileSync('tar', ['-xOf', join(folder, file), 'package/' + entry], { encoding: 'utf8' })
  assert.equal(unpack('LICENSE'), license, `${file} is missing the current license`)
  assert.equal(JSON.parse(unpack('package.json')).license, fileLicense, `${file} has incorrect license metadata`)
  dependencies[manifest.name] = `file:./${file}`
}
// A kit must contain only the versions referenced by its manifest.
const archives = new Set(Object.values(dependencies).map(path => path.slice('file:./'.length)))
for (const file of readdirSync(folder)) {
  if (/^inkworld-(?:core|runtime)-\d+\.\d+\.\d+\.tgz$/.test(file) && !archives.has(file)) {
    unlinkSync(join(folder, file))
  }
}
cpSync(join(root, 'skill'), join(folder, 'inkworld-engine'), { recursive: true })
const guide = readFileSync(join(root, 'docs/starter.md'), 'utf8')
writeFileSync(join(folder, 'README.md'), guide.replaceAll('](../skill/', '](inkworld-engine/').replaceAll('](../LICENSE)', '](LICENSE)'))
cpSync(join(root, 'LICENSE'), join(folder, 'LICENSE'))
for (const name of ['anonymous-model.mjs', 'benchmark-coalesce.mjs', 'benchmark-fork.mjs']) {
  cpSync(join(root, 'scripts', name), join(folder, name))
}
writeFileSync(join(folder, 'package.json'), JSON.stringify({
  name: 'inkworld-starter', private: true, type: 'module', license: fileLicense,
  engines: { node: '>=22.22.0' }, dependencies,
  scripts: {
    start: 'node --experimental-strip-types inkworld-engine/examples/08-角色视角与预览.ts',
    'check:branches': 'node benchmark-coalesce.mjs',
    'check:fork': 'node benchmark-fork.mjs',
  },
}, null, 2) + '\n')
console.log('SDK ready in build/sdk. Run npm install, then npm start inside the kit.')
