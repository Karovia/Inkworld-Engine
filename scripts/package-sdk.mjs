// 构建一个可以直接在项目外安装的本地 SDK 包，完全不触发 npm publish。
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const folder = join(root, 'build', 'sdk')
mkdirSync(folder, { recursive: true })
const dependencies = {}
for (const name of ['core', 'runtime']) {
  const cwd = join(root, 'packages', name)
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  execFileSync('pnpm', ['pack', '--pack-destination', folder], { cwd, stdio: 'inherit' })
  dependencies[manifest.name] = `file:./inkworld-${name}-${manifest.version}.tgz`
}
cpSync(join(root, 'skill'), join(folder, 'inkworld-engine'), { recursive: true })
const guide = readFileSync(join(root, 'docs/starter.md'), 'utf8')
writeFileSync(join(folder, 'README.md'), guide.replaceAll('](../skill/', '](inkworld-engine/'))
cpSync(join(root, 'LICENSE'), join(folder, 'LICENSE'))
writeFileSync(join(folder, 'package.json'), JSON.stringify({
  name: 'inkworld-starter', private: true, type: 'module',
  engines: { node: '>=22.22.0' }, dependencies,
  scripts: { start: 'node --experimental-strip-types inkworld-engine/examples/08-角色视角与预览.ts' },
}, null, 2) + '\n')
console.log('SDK ready in build/sdk. Run npm install, then npm start inside the kit.')
