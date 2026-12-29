// Default is an offline plan comparison. --live sends only the fictional fixture below.
// Pollinations Classic is an anonymous public service. Keep samples small and sequential.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { ChatCompletionsProvider, InkWorld } from '@inkworld/runtime'
import { model, endpoint, verifyAnonymousModel } from './anonymous-model.mjs'

const { values } = parseArgs({ options: { live: { type: 'boolean' }, routed: { type: 'boolean' } } })
const live = values.live ?? false
if (live) await verifyAnonymousModel()
const edition = live ? randomUUID().slice(0, 8) : 'dry-run'

// A fixed setting shared by every turn. The active guard changes at each gate.
const atlas = [
  ['东港', '海棠', '青铜', '燕子', '白瓷', '潮汐塔', '出海的木船需要在塔下把船旗换成白色。'],
  ['南堤', '白杨', '琥珀', '野鸭', '米酒', '绳桥', '涨潮时绳桥只许行人通过，运酒的车队在桥北过夜。'],
  ['西市', '乌桕', '白银', '斑鸠', '皮革', '天井', '皮匠在午钟响起之后收摊，入夜只有卖点心的摊贩。'],
  ['北山', '紫藤', '玛瑙', '苍鹰', '茶叶', '石亭', '守山人把刚摘的茶叶晾在石亭顶上，天亮前收好。'],
  ['花街', '玉兰', '红铜', '云雀', '丝绸', '戏台', '戏班在每月第一场雨后开戏，台下可以用丝线换门票。'],
  ['古井', '松树', '黄玉', '喜鹊', '石墨', '塔楼', '井水入冬结冰，书院只在晴天向学生发放墨锭。'],
  ['驿道', '桂花', '黑铁', '杜鹃', '药草', '马厩', '在驿道送信的骑手会在鞍下放一束新鲜的药草。'],
  ['渔村', '柳树', '珍珠', '白鹭', '海盐', '石滩', '晾网的人按月轮流看守盐仓，只接受村里长者的木印。'],
  ['石林', '山茶', '水晶', '鹧鸪', '木炭', '峡谷', '穿过峡谷的旅客会在出口留下一块画着来路的木炭。'],
  ['旧城', '木棉', '铁砂', '孔雀', '铜器', '钟楼', '钟楼每晚敲响三次，第三声之后就要收起所有工具。'],
  ['灯岛', '枫树', '珊瑚', '海鸥', '灯油', '礁石', '在岛上遇见大雾时，渔民会在礁石上点起三盏灯。'],
  ['云台', '银杏', '青玉', '灰鹤', '纸张', '藏书馆', '藏书馆凭借书签认人，借出的书稿只在春天收回。'],
  ['新坊', '榆树', '翡翠', '麻雀', '砚台', '磨坊', '磨坊旁的作坊把碎石碾成粉，掺入新制的方砚。'],
  ['高原', '白桦', '赤金', '雪雁', '羊毛', '风车', '初雪时长老会把第一匹织好的毛毯挂在风车上。'],
  ['河湾', '槐树', '碧玺', '翠鸟', '陶器', '堤坝', '每隔七天，窑工在堤坝下展出新烧好的陶罐。'],
  ['北苑', '梨树', '锡石', '画眉', '梨膏', '果园', '园丁每晚都要清点树上的红布条，记录当天的收成。'],
]
const guide = atlas.map(([place, tree, stone, bird, goods, landmark, detail]) =>
  `${place}。区树是${tree}，通行牌的材质是${stone}，徽记是一只${bird}。当地出产${goods}，主要地标是${landmark}。${detail}`).join('\n')
const cases = [
  ['东港', '材质', '青铜'], ['古井', '地标', '塔楼'], ['河湾', '区树', '槐树'],
  ['花街', '特产', '丝绸'], ['石林', '鸟类', '鹧鸪'],
]

function commonPrefix(a, b) {
  // Character overlap is a local diagnostic, not a provider cache measurement.
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

let lastEnd = 0
let retryAfter = 0
const modes = values.routed ? ['prefix'] : ['chat', 'prefix']
const report = { endpoint, model, live, edition, routed: !!values.routed, samples: [] }
const snapshots = []
for (const historyMode of modes) {
  let servedBy
  let tier
  const provider = new ChatCompletionsProvider({
    endpoint, model, temperature: 0, maxTokens: 60,
    ...(values.routed ? { promptCacheKey: 'inkworld-demo-' + edition } : {}),
    fetch: async (url, options) => {
      assert.ok(live)
      const response = await fetch(url, options)
      if (response.ok) {
        const raw = await response.clone().json()
        servedBy = raw.model
        tier = raw.user_tier
      } else {
        const header = response.headers.get('retry-after')
        const seconds = Number(header)
        const until = header ? Date.parse(header) : NaN
        retryAfter = Number.isFinite(seconds) ? seconds : Number.isFinite(until) ? (until - Date.now()) / 1000 : 0
      }
      return response
    },
  })
  const session = await InkWorld.open({
    provider, path: ':memory:', scanDepth: 1, historyMode, timeoutMs: 60000, maxRegenerations: 0, maxAttempts: 1,
  })
  try {
    session.lore.add({
      content: `雨港地方志 · ${edition}。你是守门人。查阅地方志，用中文只答所问的名词，省去标点、解释和格式。`,
      order: 1, hard: true, forbid: ['从未出现的禁词'],
    })
    session.lore.add({ content: guide, order: 50 })
    for (const [gate, field] of cases) {
      session.lore.add({ content: `本轮在${gate}当值，核对${field}。`, keys: [gate], order: 10 })
    }
    let previous = ''
    for (const [i, [gate, field, expected]] of cases.entries()) {
      const input = `${gate}的${field === '鸟类' ? '徽记是哪种鸟类' : field === '材质' ? '通行牌材质是什么' : field + '是什么'}？`
      const plan = session.preview(input)
      const lore = plan.selected.filter(item => item.source === 'lore').map(item => item.content)
      assert.equal(lore.length, 3)
      if (historyMode === 'chat' || values.routed) snapshots.push(lore)
      else assert.deepEqual(lore, snapshots[i])
      const serialized = JSON.stringify(plan.messages)
      const sample = {
        historyMode, turn: i + 1, input, expected,
        priorPrefixChars: commonPrefix(previous, serialized),
      }
      previous = serialized
      if (live) {
        let result
        for (let attempt = 1; ; attempt++) {
          if (lastEnd) await delay(Math.max(0, lastEnd + Math.max(47000, retryAfter * 1000) - Date.now()))
          retryAfter = 0
          try {
            result = await session.turn(input)
            break
          } catch (err) {
            if (!err.retryable || attempt >= 3 || retryAfter > 300) throw err
            console.error('Temporary request failure', err.status ?? err.code)
          } finally {
            lastEnd = Date.now()
          }
        }
        assert.deepEqual(result.plan, plan)
        const { promptTokens, cachedPromptTokens, completionTokens } = result.usage
        const { reusedForTurns } = session.previewCacheStats()
        Object.assign(sample, {
          servedBy, tier, reusedForTurns, reply: result.reply, matched: result.reply.includes(expected),
          promptTokens, cachedPromptTokens, completionTokens,
          modelMs: Math.round(result.timings.modelMs),
        })
      }
      report.samples.push(sample)
      console.error(JSON.stringify(sample))
    }
  } finally { await session.closeWhenIdle() }
}
if (live) {
  report.summary = modes.map(historyMode => {
    const group = report.samples.filter(row => row.historyMode === historyMode)
    const sum = key => group.reduce((n, row) => n + row[key], 0)
    const known = group.every(row => row.cachedPromptTokens !== null)
    return {
      historyMode, hits: group.filter(row => row.matched).length, turns: group.length,
      promptTokens: sum('promptTokens'), cachedPromptTokens: known ? sum('cachedPromptTokens') : null,
      tokenHitRate: known && sum('promptTokens') ? sum('cachedPromptTokens') / sum('promptTokens') : null,
      medianModelMs: group.map(row => row.modelMs).sort((a, b) => a - b)[Math.floor(group.length / 2)],
    }
  })
}
console.log(JSON.stringify(report, null, 2))
