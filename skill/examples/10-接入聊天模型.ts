// 默认拦截请求，运行示例不会联网。实际集成时替换 endpoint 和 model，移除 fetch，
// 凭据从宿主的服务端配置传入 apiKey；不要把密钥塞进浏览器或存档。
import assert from 'node:assert/strict'
import { ChatCompletionsProvider, InkWorld } from '@inkworld/runtime'

const provider = new ChatCompletionsProvider({
  endpoint: 'http://127.0.0.1:8080/v1/chat/completions',
  model: 'local-narrator',
  fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.equal(body.messages.at(-1).content, '我走进雨中')
    return Response.json({ choices: [{ message: { content: '灯火在积水中摇曳。' } }] })
  },
})
const session = await InkWorld.open({ path: ':memory:', provider, maxAttempts: 2 })
try {
  session.lore.add({ content: '故事发生在雨季的港口。' })
  const result = await session.turn('我走进雨中', { signal: AbortSignal.timeout(5000) })
  console.log(result.reply, result.usage)
} finally {
  session.close()
}
