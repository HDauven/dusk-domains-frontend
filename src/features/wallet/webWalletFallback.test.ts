// @vitest-environment happy-dom
import { isWebPopupProvider, type PopupBlockedContext } from '@dusk/connect'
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
import { createWebWalletFallback } from './webWalletFallback'

const mainnet = 'https://apps.dusk.network/wallet/connect.html'
const testnet = 'https://apps.testnet.dusk.network/wallet/connect.html'
const local = 'http://localhost:4311/wallet/connect.html'
const site = 'https://testnet.dusk.domains'

afterEach(() => { vi.restoreAllMocks() })

describe('runtimeWebWallet', () => {
  function config(chainId: string, url?: string, allowHttp = false) {
    return runtimeWebWallet({
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: url,
      VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP: String(allowHttp),
      VITE_DUSK_DOMAINS_SITE_URL: site,
    }, chainId)
  }

  it('requires an opt-in and permits loopback HTTP only in local development', () => {
    for (const chainId of ['dusk:0', 'dusk:1', 'dusk:2', 'dusk:3']) {
      expect(config(chainId)).toEqual({ connectUrl: null, allowLocalHttp: false })
    }
    expect(config('dusk:1', 'off')).toEqual({ connectUrl: null, allowLocalHttp: false })
    expect(config('dusk:1', mainnet)).toEqual({ connectUrl: mainnet, allowLocalHttp: false })
    expect(config('dusk:2', testnet)).toEqual({ connectUrl: testnet, allowLocalHttp: false })
    expect(config('dusk:0', local, true)).toEqual({ connectUrl: local, allowLocalHttp: true })
    expect(config('dusk:0', local).connectUrl).toBeNull()
    expect(config('dusk:0', 'http://example.com/connect.html', true).connectUrl).toBeNull()
    for (const chain of ['dusk:1', 'dusk:2']) expect(config(chain, local, true).connectUrl).toBeNull()
  })

  it('rejects mismatched hosts, malformed, root, decorated and same-origin URLs', () => {
    expect(config('dusk:1', testnet).connectUrl).toBeNull()
    for (const url of [
      mainnet, 'invalid', 'https://apps.testnet.dusk.network/', testnet + '?src=domains',
      testnet + '#top', site + '/connect.html', 'https://user:pass@example.com/connect.html',
    ]) expect(config('dusk:2', url).connectUrl, url).toBeNull()
  })
})

describe('createWebWalletFallback', () => {
  it('skips disabled, invalid and same-origin endpoints', () => {
    const windowRef = { location: { origin: site } } as Window
    for (const connectUrl of [null, 'invalid', site + '/connect.html']) {
      expect(createWebWalletFallback({ connectUrl, windowRef })).toBeNull()
    }
  })

  it('registers a web provider without idle listeners and forwards blocked requests', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    vi.spyOn(window, 'open').mockReturnValue(null)
    const blocked = Promise.withResolvers<PopupBlockedContext>()
    const detail = createWebWalletFallback({
      connectUrl: testnet,
      onPopupBlocked: ctx => { blocked.resolve(ctx); return new Promise(() => {}) },
    })!
    expect(detail.info.transport).toBe('web')
    expect(isWebPopupProvider(detail.provider)).toBe(true)
    expect(add.mock.calls.some(([event]) => event === 'message')).toBe(false)
    const pending = detail.provider.request({ method: 'dusk_requestProfiles' })
    const ctx = await blocked.promise
    expect(ctx).toMatchObject({ connectUrl: testnet, method: 'dusk_requestProfiles' })
    detail.provider.destroy()
    expect(ctx.signal.aborted).toBe(true)
    await expect(pending).rejects.toMatchObject({ data: { reason: 'provider_destroyed' } })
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
