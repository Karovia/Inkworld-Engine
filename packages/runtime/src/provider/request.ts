import { InkWorldError } from '@inkworld/core'

export class ProviderError extends InkWorldError {
  constructor(message: string, readonly retryable: boolean, readonly status?: number) {
    super(message, 'PROVIDER_ERROR')
    this.name = 'ProviderError'
  }
}

export function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new InkWorldError('本轮已取消。', 'TURN_ABORTED')
}

/** 即使第三方 provider 没有响应 signal，也能结束等待；迟到的结果不会再落库。 */
export async function requestWithTimeout<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  checkCancellation(signal)
  const controller = new AbortController()
  const abort = () => controller.abort(new InkWorldError('本轮已取消。', 'TURN_ABORTED'))
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(
    new InkWorldError(`模型请求超过 ${timeoutMs} 毫秒。`, 'PROVIDER_TIMEOUT'),
  ), timeoutMs)
  try {
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    return await Promise.race([aborted, call(controller.signal)])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export function checkTimeout(timeoutMs: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new InkWorldError('timeoutMs 必须是 1 至 2147483647 的整数（毫秒）。', 'INVALID_TIMEOUT')
  }
}
