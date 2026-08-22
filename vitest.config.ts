import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// 测试始终打在 TS 源码上；dist 只服务 node 直接消费（skill 示例）
const here = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@inkworld/core': `${here}packages/core/src/index.ts`,
      '@inkworld/runtime': `${here}packages/runtime/src/index.ts`,
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
  },
})
