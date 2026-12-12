// @vitest-environment happy-dom
import { isWebPopupProvider, type DuskProvider } from '@dusk/connect'
import { POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION } from '@dusk/connect/popup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runtimeWebWallet } from '../../names/runtimeEnv'
import { userFacingErrorMessage } from '../../names/ui/errors'
import { createWebWalletFallback, fetchDuskPublicBalance } from './webWalletFallback'

const VALID_ACCOUNT = '22xN6hPNXDVcYor5kQHJ8iuXZ1d2h3TPy9aKKaEA6LkWdxcA4rgJKy8VQoGCdsTU4i4njGBKadwarwdyqNCRuZm6sX1zFbjkq2CtZTgPV2JwSW6f815dkwA3o3J41PikytS2'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fetchDuskPublicBalance', () => {
  it('reads u64 public balances from the Dusk node without losing precision', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"balance":1844674407370955161,"nonce":4}', { status: 200 }))
    const value = await fetchDuskPublicBalance(
      'https://testnet.nodes.dusk.network',
      VALID_ACCOUNT,
      fetchImpl as unknown as typeof fetch,
    )
    expect(value).toBe('1844674407370955161')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe(
      `https://testnet.nodes.dusk.network/on/account:${VALID_ACCOUNT}/status`,
    )
  })

  it('rejects invalid accounts, HTTP errors, and missing balance fields', async () => {
    const okFetch = vi.fn(async () => new Response('{"nonce":1}', { status: 200 }))
    await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', 'not-valid-0OIl', okFetch as unknown as typeof fetch))
      .rejects.toThrow('not valid base58')
    await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', VALID_ACCOUNT, okFetch as unknown as typeof fetch))
      .rejects.toThrow('gave no balance')

    const failFetch = vi.fn(async () => new Response('down', { status: 503 }))
    await expect(fetchDuskPublicBalance('https://testnet.nodes.dusk.network', VALID_ACCOUNT, failFetch as unknown as typeof fetch))
      .rejects.toThrow('HTTP 503')
  })
})

describe('runtimeWebWallet', () => {
  it('selects hosted Dusk Web Wallet defaults per network and allows explicit opt-out', () => {
    expect(runtimeWebWallet({}, 'dusk:1')).toEqual({
      connectUrl: 'https://apps.dusk.network/wallet/connect.html',
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({}, 'dusk:2')).toEqual({
      connectUrl: 'https://apps.testnet.dusk.network/wallet/connect.html',
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({}, 'dusk:3')).toEqual({
      connectUrl: 'https://apps.devnet.dusk.network/wallet/connect.html',
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({}, 'dusk:0')).toEqual({
      connectUrl: null,
      allowLocalHttp: false,
    })
    expect(runtimeWebWallet({ VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'off' }, 'dusk:1')).toEqual({
      connectUrl: null,
      allowLocalHttp: false,
    })
  })

  it('rejects testnet/devnet hosts on mainnet, credentials, and non-loopback HTTP', () => {
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
    }, 'dusk:1').connectUrl).toBeNull()
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://user:pass@apps.dusk.network/wallet/connect.html',
    }, 'dusk:1').connectUrl).toBeNull()
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://localhost:4311/wallet/connect.html',
      VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
    }, 'dusk:1')).toEqual({ connectUrl: null, allowLocalHttp: false })
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://example.com/wallet/connect.html',
      VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
    }, 'dusk:2').connectUrl).toBeNull()
    expect(runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'http://localhost:4311/wallet/connect.html',
      VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: 'true',
    }, 'dusk:2')).toEqual({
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
    expect(isWebPopupProvider(detail!.provider)).toBe(true)
    await expect(detail!.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({
      code: 4100,
    })
    ;(detail!.provider as DuskProvider & { destroy?: () => void }).destroy?.()
  })

  it('answers dusk_getPublicBalance from the node once authorized on the expected chain and rejects wrong chain', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"balance":42000000000,"nonce":1}', { status: 200 }))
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
    let returnedChainId = 'dusk:2'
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

      // Matching chain reads public balance directly from the Dusk node with zero extra popup.
      await expect(detail.provider.request({ method: 'dusk_getPublicBalance' })).resolves.toEqual({
        value: '42000000000',
      })
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(fetchImpl).toHaveBeenCalledTimes(1)

      // Re-authorizing on the wrong chain fails closed on balance read.
      returnedChainId = 'dusk:1'
      await detail.provider.request({ method: 'dusk_requestProfiles' })
      await expect(detail.provider.request({ method: 'dusk_getPublicBalance' })).rejects.toMatchObject({
        code: 4900,
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      ;(detail.provider as DuskProvider & { destroy?: () => void }).destroy?.()
    }
  })
})

describe('web wallet user-facing error mapping', () => {
  it('maps outcome_unknown, popup_blocked_cancelled, and popup_blocked cleanly', () => {
    expect(userFacingErrorMessage(Object.assign(new Error('closed'), { data: { reason: 'outcome_unknown' } })))
      .toContain('Check your wallet activity')
    expect(userFacingErrorMessage(Object.assign(new Error('cancelled'), { data: { reason: 'popup_blocked_cancelled' } })))
      .toBe('Cancelled. Dusk Wallet wasn’t opened.')
    expect(userFacingErrorMessage(Object.assign(new Error('blocked'), { data: { reason: 'popup_blocked' } })))
      .toContain('blocked the Dusk Wallet window')
  })
})
