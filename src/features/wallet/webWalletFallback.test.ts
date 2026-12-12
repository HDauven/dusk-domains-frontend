// @vitest-environment happy-dom
import { DuskWallet, isWebPopupProvider, type DuskProvider } from '@dusk/connect'
import { POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION } from '@dusk/connect/popup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { txStatusCopy, userFacingTxMessage } from '../../components/status/txStatus'
import { runtimeWebWallet } from '../../names/runtimeEnv'
import {
  isWalletLockedMessage,
  OUTCOME_UNKNOWN_MESSAGE,
  POPUP_BLOCKED_CANCELLED_MESSAGE,
  POPUP_BLOCKED_MESSAGE,
  POPUP_CLOSED_EARLY_MESSAGE,
  POPUP_HANDSHAKE_TIMEOUT_MESSAGE,
  POPUP_OPENER_UNREACHABLE_MESSAGE,
  POPUP_REQUEST_PENDING_MESSAGE,
  POPUP_REQUEST_TIMEOUT_MESSAGE,
  userFacingErrorMessage,
} from '../../names/ui/errors'
import { createWalletSession } from './walletSession'
import { createWebWalletFallback, fetchDuskGasPrice, fetchDuskPublicBalance } from './webWalletFallback'

const VALID_ACCOUNT = '22xN6hPNXDVcYor5kQHJ8iuXZ1d2h3TPy9aKKaEA6LkWdxcA4rgJKy8VQoGCdsTU4i4njGBKadwarwdyqNCRuZm6sX1zFbjkq2CtZTgPV2JwSW6f815dkwA3o3J41PikytS2'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fetchDuskPublicBalance', () => {
  it('reads u64 public balances from the Dusk node without losing precision', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"balance":18446744073709551615,"nonce":4}', { status: 200 }))
    const value = await fetchDuskPublicBalance(
      'https://testnet.nodes.dusk.network',
      VALID_ACCOUNT,
      fetchImpl as unknown as typeof fetch,
    )
    expect(value).toBe('18446744073709551615')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe(
      `https://testnet.nodes.dusk.network/on/account:${VALID_ACCOUNT}/status`,
    )
  })

  it('rejects partial decimals, scientific notation, truncated/nested JSON, invalid accounts, HTTP errors, and overflow', async () => {
    for (const body of [
      '{"balance":12.5,"nonce":1}',
      '{"balance":1e9,"nonce":1}',
      '{"balance":-5}',
      '{"balance":"12abc"}',
      '{"balance":18446744073709551616}',
      '{"balance":100',
      '{"nested":{"balance":100},"balance":12.5}',
      '{"nested":{"balance":100},"balance":"12.5"}',
      '{"balance":1,"balance":2}',
      '{"nonce":1}',
    ]) {
      const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }))
      await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', VALID_ACCOUNT, fetchImpl as unknown as typeof fetch))
        .rejects.toThrow('Could not read the wallet public balance.')
    }

    const okFetch = vi.fn(async () => new Response('{"balance":1}', { status: 200 }))
    for (const badAccount of ['not-valid-0OIl', 'abc']) {
      await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', badAccount, okFetch as unknown as typeof fetch))
        .rejects.toThrow('Dusk account is not valid.')
    }
    expect(okFetch).not.toHaveBeenCalled()

    // Non-2xx status must reject even if the body happens to contain a valid balance payload.
    const failFetch = vi.fn(async () => new Response('{"balance":100}', { status: 503 }))
    await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', VALID_ACCOUNT, failFetch as unknown as typeof fetch))
      .rejects.toThrow('Could not read the wallet public balance.')
  })
})

describe('fetchDuskGasPrice', () => {
  it('reads u64 mempool gas-price stats from the node and rejects malformed or HTTP-error responses', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"average":2,"max":18446744073709551615,"median":3,"min":1}', { status: 200 }))
    await expect(fetchDuskGasPrice('https://testnet.nodes.dusk.network', { maxTransactions: 50 }, fetchImpl as unknown as typeof fetch))
      .resolves.toEqual({ average: '2', max: '18446744073709551615', median: '3', min: '1' })
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe('https://testnet.nodes.dusk.network/on/blocks/gas-price')
    expect((fetchImpl.mock.calls[0] as unknown[])[1]).toMatchObject({ method: 'POST', body: '50' })

    const badStatus = vi.fn(async () => new Response('{"average":1,"max":1,"median":1,"min":1}', { status: 502 }))
    await expect(fetchDuskGasPrice('https://testnet.nodes.dusk.network', undefined, badStatus as unknown as typeof fetch))
      .rejects.toThrow('Could not read the network gas price.')

    const badBody = vi.fn(async () => new Response('{"average":1.5,"max":1,"median":1,"min":1}', { status: 200 }))
    await expect(fetchDuskGasPrice('https://testnet.nodes.dusk.network', undefined, badBody as unknown as typeof fetch))
      .rejects.toThrow('Could not read the network gas price.')
  })
})

describe('runtimeWebWallet', () => {
  it('defaults to off unless VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL is configured', () => {
    for (const chainId of ['dusk:0', 'dusk:1', 'dusk:2', 'dusk:3']) {
      expect(runtimeWebWallet({}, chainId)).toEqual({ connectUrl: null, allowLocalHttp: false })
    }
    expect(runtimeWebWallet({ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'off' }, 'dusk:1')).toEqual({
      connectUrl: null,
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.dusk.network/wallet/connect.html',
      VITE_DUSK_DOMAINS_SITE_URL: 'https://dusk.domains',
    }, 'dusk:1')).toEqual({
      connectUrl: 'https://apps.dusk.network/wallet/connect.html',
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
      VITE_DUSK_DOMAINS_SITE_URL: 'https://testnet.dusk.domains',
    }, 'dusk:2')).toEqual({
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      allowLocalHttp: false,
    })
  })

  it('rejects mismatched network hosts, root paths, query/fragment, same-origin, credentials, and disallowed HTTP', () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html' }, 'dusk:1'],
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.dusk.network/wallet/connect.html' }, 'dusk:2'],
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/' }, 'dusk:2'],
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html?src=domains' }, 'dusk:2'],
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html#top' }, 'dusk:2'],
      [{
        VITE_DUSK_DOMAINS_SITE_URL: 'https://testnet.dusk.domains',
        VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://testnet.dusk.domains/wallet/connect.html',
      }, 'dusk:2'],
      [{ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://user:pass@apps.dusk.network/wallet/connect.html' }, 'dusk:1'],
      [{
        VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://localhost:4311/wallet/connect.html',
        VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
      }, 'dusk:1'],
      [{
        VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://localhost:4311/wallet/connect.html',
        VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
      }, 'dusk:2'],
      [{
        VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://example.com/wallet/connect.html',
        VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
      }, 'dusk:0'],
    ]
    for (const [env, chainId] of cases) {
      expect(runtimeWebWallet(env, chainId).connectUrl).toBeNull()
    }
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://localhost:4311/wallet/connect.html',
      VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
    }, 'dusk:0')).toEqual({
      connectUrl: 'http://localhost:4311/wallet/connect.html',
      allowLocalHttp: true,
    })
  })
})

describe('createWebWalletFallback', () => {
  it('preserves web popup provider identity and fails closed on dusk_getPublicBalance when disconnected', async () => {
    const detail = createWebWalletFallback({
      chainId: 'dusk:2',
      nodeUrl: 'https://testnet.nodes.dusk.network',
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
    })
    expect(detail).not.toBeNull()
    expect(detail!.info.transport).toBe('web')
    expect(isWebPopupProvider(detail!.provider)).toBe(true)
    await expect(detail!.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({
      code: 4100,
    })
    await expect(detail!.provider.request({ method: 'dusk_estimateGas', params: {} })).rejects.toMatchObject({
      code: 4900,
    })
    detail!.destroy()

    // Unactivated lazy provider also fails closed on balance and gas estimation without calling the node.
    const lazyFetch = vi.fn()
    const lazy = createWebWalletFallback({
      chainId: 'dusk:2',
      nodeUrl: 'https://testnet.nodes.dusk.network',
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      fetchImpl: lazyFetch as unknown as typeof fetch,
      lazyActivate: true,
    })!
    await expect(lazy.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({ code: 4100 })
    await expect(lazy.provider.request({ method: 'dusk_estimateGas', params: {} })).rejects.toMatchObject({ code: 4100 })
    expect(lazyFetch).not.toHaveBeenCalled()
    lazy.destroy()
  })

  it('defers window listener registration under lazyActivate and aborts pending blocked popups on destroy', async () => {
    const listeners = new Set<(event: unknown) => void>()
    const hostWin = {
      location: { origin: 'https://testnet.dusk.domains' },
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') listeners.add(fn)
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') listeners.delete(fn)
      },
      open: vi.fn(() => null),
    } as unknown as Window

    let aborted = false
    const onPopupBlocked = vi.fn((ctx: { signal: AbortSignal }) => new Promise<Window | null>((resolve) => {
      ctx.signal.addEventListener('abort', () => {
        aborted = true
        resolve(null)
      }, { once: true })
    }))

    const detail = createWebWalletFallback({
      chainId: 'dusk:2',
      nodeUrl: 'https://testnet.nodes.dusk.network',
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      onPopupBlocked,
      windowRef: hostWin,
      lazyActivate: true,
    })!

    // No listener registered until activate() runs.
    expect(listeners.size).toBe(0)
    detail.activate()
    detail.activate()
    expect(listeners.size).toBe(1)

    const pending = detail.provider.request({ method: 'dusk_requestProfiles' })
    await vi.waitFor(() => expect(onPopupBlocked).toHaveBeenCalledTimes(1))

    detail.destroy()
    expect(listeners.size).toBe(0)
    expect(aborted).toBe(true)
    await expect(pending).rejects.toMatchObject({ data: { reason: 'provider_destroyed' } })
  })

  it('answers dusk_getPublicBalance and dusk_estimateGas from the node on the expected chain and rejects wrong or null chain', async () => {
    const fetchImpl = vi.fn(async (url: URL | string) => {
      if (String(url).endsWith('/on/blocks/gas-price')) {
        return new Response('{"average":2,"max":5,"median":3,"min":1}', { status: 200 })
      }
      return new Response('{"balance":42000000000,"nonce":1}', { status: 200 })
    })
    const messageListeners = new Set<(event: unknown) => void>()
    const dispatchMsg = (data: unknown) => {
      const event = {
        origin: 'https://apps.testnet.dusk.network',
        source: fakePopup,
        data: JSON.stringify(data),
        ports: [],
      }
      for (const fn of [...messageListeners]) fn(event)
    }
    const fakePopup = {
      closed: false,
      close() { this.closed = true },
      focus() {},
      postMessage(raw: string) {
        const msg = JSON.parse(raw) as { type: string; sessionId: string; requestId: string; boot: string }
        if (msg.type === 'REQ') {
          queueMicrotask(() => {
            dispatchMsg({
              protocol: POPUP_PROTOCOL_ID,
              v: POPUP_PROTOCOL_VERSION,
              type: 'RES',
              boot: msg.boot,
              sessionId: msg.sessionId,
              requestId: msg.requestId,
              ok: true,
              result: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
              state: {
                authorized: true,
                chainId: returnedChainId,
                profiles: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
              },
            })
          })
        }
      },
    }
    let returnedChainId: string | null = 'dusk:2'
    const openSpy = vi.fn(() => {
      fakePopup.closed = false
      queueMicrotask(() => {
        dispatchMsg({
          protocol: POPUP_PROTOCOL_ID,
          v: POPUP_PROTOCOL_VERSION,
          type: 'READY',
          boot: 'a'.repeat(32),
        })
      })
      return fakePopup as unknown as Window
    })
    const hostWin = {
      location: { origin: 'https://testnet.dusk.domains' },
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') messageListeners.add(fn)
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') messageListeners.delete(fn)
      },
      open: openSpy,
    } as unknown as Window

    const detail = createWebWalletFallback({
      chainId: 'dusk:2',
      nodeUrl: 'https://testnet.nodes.dusk.network',
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      windowRef: hostWin,
    })!

    try {
      await detail.provider.request({ method: 'dusk_requestProfiles' })
      expect(openSpy).toHaveBeenCalledTimes(1)

      await expect(detail.provider.request({ method: 'dusk_getPublicBalance' })).resolves.toEqual({
        value: '42000000000',
      })
      await expect(detail.provider.request({ method: 'dusk_estimateGas', params: {} })).resolves.toEqual({
        average: '2',
        max: '5',
        median: '3',
        min: '1',
      })
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(fetchImpl).toHaveBeenCalledTimes(2)

      returnedChainId = 'dusk:1'
      await detail.provider.request({ method: 'dusk_requestProfiles' })
      await expect(detail.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({
        code: 4900,
      })
      await expect(detail.provider.request({ method: 'dusk_estimateGas', params: {} })).rejects.toMatchObject({
        code: 4900,
      })

      returnedChainId = null
      await detail.provider.request({ method: 'dusk_requestProfiles' })
      await expect(detail.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({
        code: 4900,
      })
      await expect(detail.provider.request({ method: 'dusk_estimateGas', params: {} })).rejects.toMatchObject({
        code: 4900,
      })
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    } finally {
      detail.destroy()
    }
  })
})

describe('walletSession shielded-address enrichment and refresh race cap', () => {
  it('keeps the first shielded-address approval when profilesChanged only adds shieldedAddress to the active profile', async () => {
    const handlers = new Map<string, Set<(payload?: unknown) => void>>()
    const emit = (event: string, payload?: unknown) => handlers.get(event)?.forEach(fn => fn(payload))
    let profiles: Array<{ account: string; profileId: string; shieldedAddress?: string }> = [
      { account: 'A', profileId: 'primary' },
    ]
    const provider: DuskProvider = {
      isDusk: true,
      isAuthorized: true,
      async request<T>({ method }: { method: string }): Promise<T> {
        if (method === 'dusk_chainId') return 'dusk:2' as T
        if (method === 'dusk_profiles') return profiles as T
        if (method === 'dusk_getCapabilities') return null as T
        if (method === 'dusk_requestShieldedAddress') {
          profiles = [{ account: 'A', profileId: 'primary', shieldedAddress: '3vShielded1' }]
          emit('profilesChanged', profiles)
          return { address: '3vShielded1', account: 'A', profileId: 'primary' } as T
        }
        return null as T
      },
      on(event, fn) {
        let set = handlers.get(event)
        if (!set) { set = new Set(); handlers.set(event, set) }
        set.add(fn)
      },
      off(event, fn) { handlers.get(event)?.delete(fn) },
    }
    const base = new DuskWallet({ provider, autoRefresh: false, rememberLastUsedProvider: false })
    const session = createWalletSession(base)
    try {
      await session.refresh()
      const genBefore = session.state.generation
      await expect(session.requestShieldedAddress({ account: 'A' })).resolves.toBe('3vShielded1')
      expect(session.state.generation).toBe(genBefore)
      expect(session.state.selectedProfile?.shieldedAddress).toBe('3vShielded1')

      // Unsolicited profilesChanged with a shieldedAddress (no request in flight) still invalidates.
      emit('profilesChanged', [{ account: 'A', profileId: 'primary', shieldedAddress: '3vUnsolicited' }])
      expect(session.state.generation).toBeGreaterThan(genBefore)
      await session.refresh()

      // Each identity/enrichment guard must reject when violated during an in-flight shielded request:
      // 1) Different account EVEN WITH a shieldedAddress
      // 2) Same account with different profileId WITH a shieldedAddress
      // 3) Same account and profileId WITHOUT a shieldedAddress
      // 4) Same account and profileId with a whitespace-only shieldedAddress
      const origRequest = provider.request
      const invalidCases: Array<Array<{ account: string; profileId: string; shieldedAddress?: string }>> = [
        [{ account: 'B', profileId: 'primary', shieldedAddress: '3vOtherAccount' }],
        [{ account: 'A', profileId: 'secondary', shieldedAddress: '3vOtherProfile' }],
        [{ account: 'A', profileId: 'primary' }],
        [{ account: 'A', profileId: 'primary', shieldedAddress: '   ' }],
      ]
      for (const nextProfiles of invalidCases) {
        profiles = [{ account: 'A', profileId: 'primary' }]
        provider.request = origRequest
        // Drain any event-triggered refresh from the prior iteration, then refresh cleanly to {A, primary}.
        await session.refresh()
        await session.refresh()
        expect(session.state.selectedProfile).toEqual({ account: 'A', profileId: 'primary' })
        const genCase = session.state.generation
        provider.request = async <T>(args: { method: string }): Promise<T> => {
          if (args.method === 'dusk_requestShieldedAddress') {
            profiles = nextProfiles
            emit('profilesChanged', nextProfiles)
            return { address: '3vInvalid', account: nextProfiles[0]!.account, profileId: nextProfiles[0]!.profileId } as T
          }
          return origRequest(args)
        }
        await expect(session.requestShieldedAddress({ account: 'A' })).rejects.toThrow('wallet session changed')
        expect(session.state.generation).toBeGreaterThan(genCase)
      }
    } finally {
      session.destroy()
    }
  })

  it('keeps the first shielded-address approval through the real web popup fallback provider', async () => {
    const messageListeners = new Set<(event: unknown) => void>()
    const dispatchMsg = (data: unknown) => {
      const event = {
        origin: 'https://apps.testnet.dusk.network',
        source: fakePopup,
        data: JSON.stringify(data),
        ports: [],
      }
      for (const fn of [...messageListeners]) fn(event)
    }
    const fakePopup = {
      closed: false,
      close() { this.closed = true },
      focus() {},
      postMessage(raw: string) {
        const msg = JSON.parse(raw) as { type: string; method?: string; sessionId: string; requestId: string; boot: string }
        if (msg.type === 'REQ' && msg.method === 'dusk_requestProfiles') {
          queueMicrotask(() => {
            dispatchMsg({
              protocol: POPUP_PROTOCOL_ID,
              v: POPUP_PROTOCOL_VERSION,
              type: 'RES',
              boot: msg.boot,
              sessionId: msg.sessionId,
              requestId: msg.requestId,
              ok: true,
              result: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
              state: {
                authorized: true,
                chainId: 'dusk:2',
                profiles: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
              },
            })
          })
        } else if (msg.type === 'REQ' && msg.method === 'dusk_requestShieldedAddress') {
          queueMicrotask(() => {
            dispatchMsg({
              protocol: POPUP_PROTOCOL_ID,
              v: POPUP_PROTOCOL_VERSION,
              type: 'RES',
              boot: msg.boot,
              sessionId: msg.sessionId,
              requestId: msg.requestId,
              ok: true,
              result: { address: '3vPopupShielded', account: VALID_ACCOUNT, profileId: 'primary' },
              state: {
                authorized: true,
                chainId: 'dusk:2',
                profiles: [{ account: VALID_ACCOUNT, profileId: 'primary', shieldedAddress: '3vPopupShielded' }],
              },
            })
          })
        }
      },
    }
    const hostWin = {
      location: { origin: 'https://testnet.dusk.domains' },
      addEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') messageListeners.add(fn)
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        if (type === 'message') messageListeners.delete(fn)
      },
      open: vi.fn(() => {
        fakePopup.closed = false
        setTimeout(() => {
          dispatchMsg({
            protocol: POPUP_PROTOCOL_ID,
            v: POPUP_PROTOCOL_VERSION,
            type: 'READY',
            boot: 'c'.repeat(32),
          })
        }, 0)
        return fakePopup as unknown as Window
      }),
    } as unknown as Window

    const fallback = createWebWalletFallback({
      chainId: 'dusk:2',
      nodeUrl: 'https://testnet.nodes.dusk.network',
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      windowRef: hostWin,
    })!
    const base = new DuskWallet({
      provider: fallback.provider,
      providerInfo: fallback.info,
      autoRefresh: false,
      rememberLastUsedProvider: false,
    })
    const session = createWalletSession(base, { destroy: fallback.destroy })
    try {
      // session.prepareGesture() must delegate directly to the web popup provider.
      expect(session.prepareGesture()).toBe(true)
      expect(hostWin.open).toHaveBeenCalledTimes(1)
      await session.connect()
      const genAfterConnect = session.state.generation
      await expect(session.requestShieldedAddress({ account: VALID_ACCOUNT })).resolves.toBe('3vPopupShielded')
      expect(session.state.generation).toBe(genAfterConnect)
      expect(session.state.selectedProfile?.shieldedAddress).toBe('3vPopupShielded')
    } finally {
      session.destroy()
    }
  })

  it('caps consecutive and mixed (network_changed + stale-snapshot) refresh races', async () => {
    let calls = 0
    const fakeBase = {
      state: {
        installed: true,
        authorized: false,
        accounts: [],
        profiles: [],
        chainId: null,
        selectedAddress: null,
        selectedProfile: null,
        availableProviders: [],
        providerId: null,
        providerInfo: null,
        node: null,
      },
      provider: null,
      subscribe: () => () => {},
      ready: async () => {},
      discoverProviders: async () => [],
      refresh: async () => {
        calls++
        throw Object.assign(new Error('Wallet session changed during request'), { data: { reason: 'session_changed' } })
      },
      destroy: () => {},
    } as unknown as DuskWallet
    const session = createWalletSession(fakeBase)
    await expect(session.refresh()).rejects.toThrow('Wallet session changed during request')
    expect(calls).toBe(9)
    session.destroy()

    // Mixed race: alternating network_changed throws and stale/invalidated reads must stay bounded.
    const handlers = new Map<string, Set<(payload?: unknown) => void>>()
    const emit = (event: string, payload?: unknown) => handlers.get(event)?.forEach(fn => fn(payload))
    let mixedCalls = 0
    const provider: DuskProvider = {
      isDusk: true,
      isAuthorized: true,
      async request<T>({ method }: { method: string }): Promise<T> {
        if (method === 'dusk_chainId') return 'dusk:2' as T
        if (method === 'dusk_profiles') return [{ account: 'A', profileId: 'primary' }] as T
        return null as T
      },
      on(event, fn) {
        let set = handlers.get(event)
        if (!set) { set = new Set(); handlers.set(event, set) }
        set.add(fn)
      },
      off(event, fn) { handlers.get(event)?.delete(fn) },
    }
    const base = new DuskWallet({ provider, autoRefresh: false, rememberLastUsedProvider: false })
    vi.spyOn(base, 'refresh').mockImplementation(async () => {
      mixedCalls++
      if (mixedCalls % 2 === 1) {
        throw Object.assign(new Error('Wallet network changed during refresh'), { data: { reason: 'network_changed' } })
      }
      emit('chainChanged', `dusk:${mixedCalls}`)
      return base.state
    })
    const mixedSession = createWalletSession(base)
    try {
      await expect(mixedSession.refresh()).rejects.toThrow('Wallet network changed during refresh')
      expect(mixedCalls).toBe(9)
    } finally {
      mixedSession.destroy()
    }

    // Stale-only race: continuous invalidations without thrown errors also cap at 9 reads and recover later.
    const staleHandlers = new Map<string, Set<(payload?: unknown) => void>>()
    const emitStale = (event: string, payload?: unknown) => staleHandlers.get(event)?.forEach(fn => fn(payload))
    let staleCalls = 0
    let keepInvalidating = true
    const staleProvider: DuskProvider = {
      isDusk: true,
      isAuthorized: true,
      async request<T>({ method }: { method: string }): Promise<T> {
        if (method === 'dusk_chainId') return 'dusk:2' as T
        if (method === 'dusk_profiles') return [{ account: 'A', profileId: 'primary' }] as T
        return null as T
      },
      on(event, fn) {
        let set = staleHandlers.get(event)
        if (!set) { set = new Set(); staleHandlers.set(event, set) }
        set.add(fn)
      },
      off(event, fn) { staleHandlers.get(event)?.delete(fn) },
    }
    const staleBase = new DuskWallet({ provider: staleProvider, autoRefresh: false, rememberLastUsedProvider: false })
    vi.spyOn(staleBase, 'refresh').mockImplementation(async () => {
      staleCalls++
      if (keepInvalidating) emitStale('chainChanged', `dusk:${staleCalls}`)
      return {
        ...staleBase.state,
        authorized: true,
        chainId: 'dusk:2',
        profiles: [{ account: 'A', profileId: 'primary' }],
        accounts: ['A'],
        selectedProfile: { account: 'A', profileId: 'primary' },
        selectedAddress: 'A',
      }
    })
    const staleSession = createWalletSession(staleBase)
    try {
      await staleSession.refresh()
      expect(staleCalls).toBe(9)
      expect(staleSession.state.selectedAddress).toBeNull()
      keepInvalidating = false
      await staleSession.refresh()
      expect(staleSession.state.selectedAddress).toBe('A')
    } finally {
      staleSession.destroy()
    }
  })
})

describe('web wallet user-facing error mapping through userFacingTxMessage', () => {
  it('preserves all popup error messages for both failed and rejected statuses', () => {
    expect(isWalletLockedMessage(POPUP_BLOCKED_MESSAGE)).toBe(false)
    const cases: Array<[Record<string, unknown>, string, 'failed' | 'rejected']> = [
      [{ data: { reason: 'outcome_unknown' } }, OUTCOME_UNKNOWN_MESSAGE, 'failed'],
      [{ code: 4001, data: { reason: 'popup_blocked_cancelled' } }, POPUP_BLOCKED_CANCELLED_MESSAGE, 'rejected'],
      [{ data: { reason: 'popup_blocked' } }, POPUP_BLOCKED_MESSAGE, 'failed'],
      [{ data: { reason: 'coop_or_popup_closed' } }, POPUP_CLOSED_EARLY_MESSAGE, 'failed'],
      [{ code: 4001, data: { reason: 'popup_closed' } }, POPUP_CLOSED_EARLY_MESSAGE, 'rejected'],
      [{ code: 4001, data: { reason: 'wallet_closed' } }, POPUP_CLOSED_EARLY_MESSAGE, 'rejected'],
      [{ data: { reason: 'popup_reloaded' } }, POPUP_CLOSED_EARLY_MESSAGE, 'failed'],
      [{ data: { reason: 'coop_or_handshake_timeout' } }, POPUP_HANDSHAKE_TIMEOUT_MESSAGE, 'failed'],
      [{ data: { reason: 'request_timeout' } }, POPUP_REQUEST_TIMEOUT_MESSAGE, 'failed'],
      [{ data: { reason: 'opener_unreachable' } }, POPUP_OPENER_UNREACHABLE_MESSAGE, 'failed'],
      [{ code: -32002 }, POPUP_REQUEST_PENDING_MESSAGE, 'failed'],
    ]
    for (const [props, expected, status] of cases) {
      const formatted = userFacingErrorMessage(Object.assign(new Error('raw popup error'), props))
      expect(formatted).toBe(expected)
      const txShown = userFacingTxMessage({
        status,
        context: { title: 'northstar.dusk', description: '', fields: [] },
        message: formatted,
      })
      expect(txShown).toBe(expected)
      if (status === 'rejected') {
        expect(txStatusCopy(status, formatted)).toBe('Request cancelled')
      }
    }
    expect(txStatusCopy('rejected', 'User rejected the request')).toBe('Approval rejected')
    expect(userFacingTxMessage({
      status: 'rejected',
      context: { title: 'northstar.dusk', description: '', fields: [] },
      message: 'User rejected the request',
    })).toBe('The wallet request was rejected.')
  })
})
