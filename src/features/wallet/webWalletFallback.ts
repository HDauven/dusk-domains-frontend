import {
  createWebPopupProviderDetail,
  ERROR_CODES,
  type DuskProfile,
  type DuskProvider,
  type DuskProviderDetail,
  type PopupBlockedContext,
} from '@dusk/connect'

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/u

/** Read a public Moonlight account balance in Lux directly from a Dusk node. */
export async function fetchDuskPublicBalance(
  nodeUrl: string,
  account: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const baseUrl = nodeUrl.trim()
  const key = account.trim()
  if (!baseUrl) throw new Error('No Dusk node URL is configured.')
  if (!BASE58_RE.test(key)) throw new Error('Dusk account is not valid base58.')

  const endpoint = new URL(`/on/account:${encodeURIComponent(key)}/status`, baseUrl)
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw new Error(`Dusk balance query failed with HTTP ${response.status}.`)
  const text = await response.text()
  // Read as text to keep full u64 precision for balances above 2^53 Lux.
  const match = /"balance"\s*:\s*"?(\d+)/u.exec(text)
  if (!match) throw new Error('The Dusk node gave no balance.')
  return match[1]!
}

function rpcError(code: number, message: string) {
  return Object.assign(new Error(message), { code })
}

function wrapPopupProviderWithNodeBalance(
  provider: DuskProvider,
  expectedChainId: string,
  nodeUrl: string,
  fetchImpl: typeof fetch,
): DuskProvider {
  const expected = expectedChainId.trim().toLowerCase()
  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'request') {
        const request: DuskProvider['request'] = async (args) => {
          if (args.method === 'dusk_getPublicBalance') {
            const profiles = await target.request<DuskProfile[]>({ method: 'dusk_profiles' })
            const account = Array.isArray(profiles) ? profiles[0]?.account : undefined
            if (!account) throw rpcError(ERROR_CODES.UNAUTHORIZED, 'Site is not connected to Dusk Wallet.')
            const chainId = await target.request<string | null>({ method: 'dusk_chainId' })
            if (expected && (typeof chainId !== 'string' || chainId.trim().toLowerCase() !== expected)) {
              throw rpcError(
                ERROR_CODES.DISCONNECTED,
                `Wallet is connected to ${chainId ?? 'an unknown network'}, expected ${expectedChainId}.`,
              )
            }
            const value = await fetchDuskPublicBalance(nodeUrl, account, fetchImpl)
            return { value } as never
          }
          return target.request(args)
        }
        return request
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export function createWebWalletFallback(options: {
  chainId: string
  nodeUrl: string
  connectUrl: string | null
  allowLocalHttp?: boolean
  onPopupBlocked?: (ctx: PopupBlockedContext) => Promise<Window | null> | Window | null
  fetchImpl?: typeof fetch
  windowRef?: Window
}): DuskProviderDetail | null {
  if (!options.connectUrl || (!options.windowRef && typeof globalThis.window === 'undefined')) return null
  try {
    const detail = createWebPopupProviderDetail({
      connectUrl: options.connectUrl,
      allowLocalHttp: Boolean(options.allowLocalHttp),
      ...(options.onPopupBlocked ? { onPopupBlocked: options.onPopupBlocked } : {}),
      ...(options.windowRef ? { windowRef: options.windowRef } : {}),
    })
    return {
      info: detail.info,
      provider: wrapPopupProviderWithNodeBalance(
        detail.provider,
        options.chainId,
        options.nodeUrl,
        options.fetchImpl ?? fetch,
      ),
    }
  } catch {
    return null
  }
}
