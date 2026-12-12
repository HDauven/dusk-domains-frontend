import {
  accountToHex,
  createWebPopupProviderDetail,
  ERROR_CODES,
  type DuskProfile,
  type DuskProvider,
  type DuskProviderDetail,
  type DuskProviderInfo,
  type DuskRpcRequest,
  type DuskWebPopupProvider,
  type GasPriceResult,
  type PopupBlockedContext,
  type PrepareFromGestureOptions,
} from '@dusk/connect'
import {
  DEFAULT_WEB_WALLET_NAME,
  DEFAULT_WEB_WALLET_RDNS,
  resolveWalletConnectUrl,
} from '@dusk/connect/popup'
import { lux, parseJson } from '@duskdomains/sdk'

const WEB_POPUP_BRAND = Symbol.for('dusk.connect.webPopupProvider')
const BALANCE_ERROR_MESSAGE = 'Could not read the wallet public balance.'
const GAS_PRICE_ERROR_MESSAGE = 'Could not read the network gas price.'

function parseU64Lux(raw: unknown, errorMessage: string): string {
  const text = typeof raw === 'bigint'
    ? raw.toString()
    : typeof raw === 'number' && Number.isSafeInteger(raw)
      ? String(raw)
      : typeof raw === 'string'
        ? raw
        : null
  if (text === null) throw new Error(errorMessage)
  try {
    return lux(text)
  } catch {
    throw new Error(errorMessage)
  }
}

function parseJsonObject(text: string, errorMessage: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = parseJson(text, { canonicalIntegers: true })
  } catch {
    throw new Error(errorMessage)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(errorMessage)
  }
  return parsed as Record<string, unknown>
}

/** Read a public Moonlight account balance in Lux directly from a Dusk node. */
export async function fetchDuskPublicBalance(
  nodeUrl: string,
  account: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const baseUrl = nodeUrl.trim()
  const key = account.trim()
  if (!baseUrl) throw new Error(BALANCE_ERROR_MESSAGE)
  try {
    accountToHex(key)
  } catch {
    throw new Error('Dusk account is not valid.')
  }

  const endpoint = new URL(`/on/account:${encodeURIComponent(key)}/status`, baseUrl)
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  })
  if (!response.ok) throw new Error(BALANCE_ERROR_MESSAGE)
  const body = parseJsonObject(await response.text(), BALANCE_ERROR_MESSAGE)
  if (!Object.hasOwn(body, 'balance')) throw new Error(BALANCE_ERROR_MESSAGE)
  return parseU64Lux(body.balance, BALANCE_ERROR_MESSAGE)
}

/** Read mempool gas-price statistics in Lux directly from a Dusk node. */
export async function fetchDuskGasPrice(
  nodeUrl: string,
  params?: { maxTransactions?: number },
  fetchImpl: typeof fetch = fetch,
): Promise<GasPriceResult> {
  const baseUrl = nodeUrl.trim()
  if (!baseUrl) throw new Error(GAS_PRICE_ERROR_MESSAGE)

  const maxTransactions = typeof params?.maxTransactions === 'number'
    && Number.isFinite(params.maxTransactions)
    && params.maxTransactions > 0
    ? Math.floor(params.maxTransactions)
    : null
  const endpoint = new URL('/on/blocks/gas-price', baseUrl)
  const response = await fetchImpl(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json' },
    ...(maxTransactions !== null ? { body: String(maxTransactions) } : {}),
  })
  if (!response.ok) throw new Error(GAS_PRICE_ERROR_MESSAGE)
  const body = parseJsonObject(await response.text(), GAS_PRICE_ERROR_MESSAGE)
  return {
    average: parseU64Lux(body.average, GAS_PRICE_ERROR_MESSAGE),
    max: parseU64Lux(body.max, GAS_PRICE_ERROR_MESSAGE),
    median: parseU64Lux(body.median, GAS_PRICE_ERROR_MESSAGE),
    min: parseU64Lux(body.min, GAS_PRICE_ERROR_MESSAGE),
  }
}

function rpcError(code: number, message: string, data?: Record<string, unknown>) {
  return Object.assign(new Error(message), { code, ...(data ? { data } : {}) })
}

export type WebWalletFallbackHandle = DuskProviderDetail & {
  activate: () => void
  destroy: () => void
}

type ProviderEventListener = (...args: unknown[]) => void

function createFallbackInfo(): DuskProviderInfo {
  const uuid = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `dusk-web-wallet-${Math.random().toString(16).slice(2)}`
  return Object.freeze({
    uuid,
    name: DEFAULT_WEB_WALLET_NAME,
    icon: '',
    rdns: DEFAULT_WEB_WALLET_RDNS,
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
  /** Defer instantiating the popup listener until `activate()` runs (avoids StrictMode render leaks). */
  lazyActivate?: boolean
}): WebWalletFallbackHandle | null {
  const targetWin = options.windowRef ?? (typeof globalThis.window === 'undefined' ? undefined : globalThis.window)
  if (!options.connectUrl || !targetWin) return null

  let resolved: { connectUrl: string; walletOrigin: string }
  try {
    const rawOrigin = targetWin.location?.origin
    resolved = resolveWalletConnectUrl(options.connectUrl, {
      allowLocalHttp: Boolean(options.allowLocalHttp),
      ...(typeof rawOrigin === 'string' && rawOrigin !== 'null' ? { selfOrigin: rawOrigin } : {}),
    })
  } catch {
    return null
  }

  const expected = options.chainId.trim().toLowerCase()
  const fetchImpl = options.fetchImpl ?? fetch
  const info = createFallbackInfo()
  const bufferedListeners = new Map<string, Set<ProviderEventListener>>()
  const bufferedOnce = new Map<string, Set<ProviderEventListener>>()
  let inner: DuskWebPopupProvider | null = null
  let destroyed = false

  const activate = () => {
    if (destroyed || inner) return
    const detail = createWebPopupProviderDetail({
      connectUrl: resolved.connectUrl,
      allowLocalHttp: Boolean(options.allowLocalHttp),
      providerInfo: info,
      ...(options.onPopupBlocked ? { onPopupBlocked: options.onPopupBlocked } : {}),
      windowRef: targetWin,
    })
    inner = detail.provider as DuskWebPopupProvider
    for (const [event, handlers] of bufferedListeners) {
      for (const fn of handlers) inner.on?.(event, fn)
    }
    bufferedListeners.clear()
    for (const [event, handlers] of bufferedOnce) {
      for (const fn of handlers) inner.once?.(event, fn)
    }
    bufferedOnce.clear()
  }

  const destroy = () => {
    destroyed = true
    bufferedListeners.clear()
    bufferedOnce.clear()
    if (inner) {
      const current = inner
      inner = null
      current.destroy()
    }
  }

  if (!options.lazyActivate) activate()

  const request: DuskProvider['request'] = async <T = unknown>(args: DuskRpcRequest): Promise<T> => {
    if (destroyed) {
      throw rpcError(ERROR_CODES.DISCONNECTED, 'Dusk Web Wallet provider has been destroyed', { reason: 'provider_destroyed' })
    }
    const method = typeof args?.method === 'string' ? args.method.trim() : ''
    if (!inner) {
      if (method === 'dusk_getCapabilities') return { provider: 'dusk-web-popup' } as T
      if (method === 'dusk_chainId') return null as T
      if (method === 'dusk_profiles') return [] as T
      if (method === 'dusk_getPublicBalance') {
        throw rpcError(ERROR_CODES.UNAUTHORIZED, 'Site is not connected to Dusk Wallet.')
      }
      if (method === 'dusk_estimateGas') {
        return fetchDuskGasPrice(options.nodeUrl, args.params as { maxTransactions?: number } | undefined, fetchImpl) as Promise<T>
      }
      throw rpcError(ERROR_CODES.DISCONNECTED, 'Dusk Web Wallet provider is not active yet', { reason: 'provider_not_ready' })
    }
    if (method === 'dusk_getPublicBalance') {
      const profiles = await inner.request<DuskProfile[]>({ method: 'dusk_profiles' })
      const account = Array.isArray(profiles) ? profiles[0]?.account : undefined
      if (!account) throw rpcError(ERROR_CODES.UNAUTHORIZED, 'Site is not connected to Dusk Wallet.')
      const chainId = await inner.request<string | null>({ method: 'dusk_chainId' })
      if (expected && (typeof chainId !== 'string' || chainId.trim().toLowerCase() !== expected)) {
        throw rpcError(
          ERROR_CODES.DISCONNECTED,
          `Wallet is connected to ${chainId ?? 'an unknown network'}, expected ${options.chainId}.`,
        )
      }
      const value = await fetchDuskPublicBalance(options.nodeUrl, account, fetchImpl)
      return { value } as T
    }
    if (method === 'dusk_estimateGas') {
      const chainId = await inner.request<string | null>({ method: 'dusk_chainId' })
      if (expected && chainId !== null && chainId.trim().toLowerCase() !== expected) {
        throw rpcError(
          ERROR_CODES.DISCONNECTED,
          `Wallet is connected to ${chainId}, expected ${options.chainId}.`,
        )
      }
      return fetchDuskGasPrice(options.nodeUrl, args.params as { maxTransactions?: number } | undefined, fetchImpl) as Promise<T>
    }
    return inner.request<T>(args)
  }

  const addBuffered = (map: Map<string, Set<ProviderEventListener>>, event: string, fn: ProviderEventListener) => {
    let set = map.get(event)
    if (!set) { set = new Set(); map.set(event, set) }
    set.add(fn)
  }

  const baseProvider: DuskProvider & {
    readonly walletOrigin: string
    readonly connectUrl: string
    readonly info: DuskProviderInfo
    readonly isBusy: boolean
    prepareFromGesture(prepOpts?: PrepareFromGestureOptions): boolean
    destroy(): void
  } = {
    isDusk: true,
    walletOrigin: resolved.walletOrigin,
    connectUrl: resolved.connectUrl,
    info,
    request,
    on(event: string, listener: ProviderEventListener) {
      if (destroyed) return
      if (inner) inner.on?.(event, listener)
      else addBuffered(bufferedListeners, event, listener)
    },
    once(event: string, listener: ProviderEventListener) {
      if (destroyed) return
      if (inner) inner.once?.(event, listener)
      else addBuffered(bufferedOnce, event, listener)
    },
    off(event: string, listener: ProviderEventListener) {
      bufferedListeners.get(event)?.delete(listener)
      bufferedOnce.get(event)?.delete(listener)
      inner?.off?.(event, listener)
    },
    removeListener(event: string, listener: ProviderEventListener) {
      bufferedListeners.get(event)?.delete(listener)
      bufferedOnce.get(event)?.delete(listener)
      inner?.removeListener?.(event, listener)
    },
    removeAllListeners(event?: string) {
      if (event) {
        bufferedListeners.delete(event)
        bufferedOnce.delete(event)
      } else {
        bufferedListeners.clear()
        bufferedOnce.clear()
      }
      inner?.removeAllListeners?.(event)
    },
    isConnected: () => !destroyed,
    get chainId() { return inner?.chainId ?? null },
    get profiles() { return inner?.profiles ?? [] },
    get isAuthorized() { return Boolean(inner?.isAuthorized) },
    get isBusy() { return Boolean(inner?.isBusy) },
    prepareFromGesture(prepOpts?: PrepareFromGestureOptions) {
      if (destroyed || !inner) return false
      return inner.prepareFromGesture(prepOpts)
    },
    destroy,
  }
  const provider = Object.defineProperty(baseProvider, WEB_POPUP_BRAND, {
    value: true,
    enumerable: false,
    configurable: false,
  }) as DuskWebPopupProvider

  return { info, provider, activate, destroy }
}
