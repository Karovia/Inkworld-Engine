// The public benchmark must never silently fall back to an authenticated or paid route.
export const model = 'openai-fast'
export const endpoint = 'https://text.pollinations.ai/openai'

export async function verifyAnonymousModel() {
  const catalog = await fetch('https://text.pollinations.ai/models', {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  const entries = catalog.ok ? await catalog.json() : null
  if (!Array.isArray(entries) || !entries.some(item => item?.name === model && item.tier === 'anonymous')) {
    throw new Error('No anonymous model available. No prompt sent.')
  }
}

// Report a safe, actionable reason before the provider normalizes a failed fetch.
// The packaged checks allow only one attempt per operation.
export function verifyAnonymousTier(response) {
  if (response?.user_tier === 'anonymous') return
  const reason = 'Anonymous tier not confirmed. Stopping the benchmark.'
  console.error(reason)
  throw new Error(reason)
}
