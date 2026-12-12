// @vitest-environment happy-dom
import { act, createElement, StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  DUSK_ANNOUNCE_PROVIDER_EVENT,
  DUSK_REQUEST_PROVIDER_EVENT,
  DUSK_SELECTED_PROVIDER_STORAGE_KEY,
  type DuskProvider,
  type DuskWalletState,
} from '@dusk/connect'
import { DEFAULT_WEB_WALLET_RDNS, POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION } from '@dusk/connect/popup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../../app/AppShell'
import { useAppRuntime } from '../../app/useAppRuntime'
import { useDuskDomainsAppModel } from '../../app/useDuskDomainsAppModel'
import { useDuskDomainWriter } from '../../app/useDuskDomainWriter'
import { userFacingTxMessage } from '../../components/status/txStatus'
import { POPUP_BLOCKED_CANCELLED_MESSAGE, POPUP_CLOSED_EARLY_MESSAGE } from '../../names/ui/errors'
import { useDuskWalletSession } from './useDuskWalletSession'

const VALID_ACCOUNT = '22xN6hPNXDVcYor5kQHJ8iuXZ1d2h3TPy9aKKaEA6LkWdxcA4rgJKy8VQoGCdsTU4i4njGBKadwarwdyqNCRuZm6sX1zFbjkq2CtZTgPV2JwSW6f815dkwA3o3J41PikytS2'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage?.clear()
  document.body.innerHTML = ''
})

function flushTimers() {
  return new Promise<void>((resolve) => setTimeout(resolve, 15))
}

describe('web wallet runtime, gesture, popup-blocked dialog, and StrictMode cleanup', () => {
  it('passes fallbackProvider only when configured, recovers via PopupBlockedDialog, calls prepareGesture, and leaks zero listeners in StrictMode', async () => {
    const messageListeners = new Set<(event: unknown) => void>()
    const realAdd = window.addEventListener.bind(window)
    const realRemove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.add(listener as (e: unknown) => void)
      return realAdd(type, listener, options)
    })
    vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.delete(listener as (e: unknown) => void)
      return realRemove(type, listener, options)
    })

    const dispatchPopupMessage = (popup: unknown, data: unknown) => {
      const ev = {
        origin: 'https://apps.testnet.dusk.network',
        source: popup,
        data: JSON.stringify(data),
        ports: [],
      }
      for (const fn of [...messageListeners]) fn(ev)
    }

    const fakePopup = {
      closed: false,
      close() { this.closed = true },
      focus() {},
      postMessage(raw: string) {
        const msg = JSON.parse(raw) as { type: string; sessionId: string; requestId: string; boot: string }
        if (msg.type === 'REQ') {
          queueMicrotask(() => {
            dispatchPopupMessage(fakePopup, {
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
        }
      },
    }

    let allowPopup = false
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => {
      if (!allowPopup) return null
      fakePopup.closed = false
      // Real browser navigation emits READY on a later macrotask after createSessionFromPopup binds session.
      setTimeout(() => {
        dispatchPopupMessage(fakePopup, {
          protocol: POPUP_PROTOCOL_ID,
          v: POPUP_PROTOCOL_VERSION,
          type: 'READY',
          boot: 'b'.repeat(32),
        })
      }, 0)
      return fakePopup as unknown as Window
    })

    // Avoid external network calls from background pool-marketplace discovery during the wallet UI test.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    let latestSession!: ReturnType<typeof useDuskWalletSession>
    const env = {
      VITE_DUSK_DOMAINS_CHAIN_ID: 'dusk:2',
      VITE_DUSK_DOMAINS_NODE_URL: 'https://testnet.nodes.dusk.network',
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
    }

    function Harness() {
      const runtime = useAppRuntime(env)
      const session = useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => {
        latestSession = session
      })
      return createElement(
        AppShell,
        {
          launchLinks: { support: null, abuse: null, security: null, status: null },
          network: { label: 'Testnet', tone: 'testnet' },
          runtimeNotice: null,
          skyNames: [],
          navigation: {
            mainView: 'search',
            onMainViewChange: () => {},
            onOpenName: () => {},
            onSearchHome: () => {},
            pendingReservationCount: 0,
            searching: false,
          },
          wallet: {
            blockedPopup: runtime.blockedPopup,
            onOpenWallet: () => void session.handleOpenWalletConnection(),
            walletState: session.walletState,
            walletStatus: session.walletState.authorized ? 'connected' : 'disconnected',
          },
          children: null,
        },
      )
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(createElement(StrictMode, null, createElement(Harness)))
        await flushTimers()
      })

      // StrictMode rendered twice; exactly ONE message listener is active.
      expect(messageListeners.size).toBe(1)

      // Clicking immediately during startup discovery awaits ready() and connects rather than saying "No wallet found".
      let connectPromise!: Promise<void>
      await act(async () => {
        connectPromise = latestSession.handleOpenWalletConnection()
      })

      // Flush React updates inside act() until discovery + blocked-popup dialog renders.
      const deadline = Date.now() + 4000
      while (!host.textContent?.includes('Continue in Dusk Wallet') && Date.now() < deadline) {
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 40))
        })
      }
      expect(host.textContent).toContain('Continue in Dusk Wallet')

      // Allow retry click to open the real window and complete connection.
      allowPopup = true
      const continueBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Continue in Dusk Wallet'))!
      expect(continueBtn).toBeDefined()
      await act(async () => {
        continueBtn.click()
        await connectPromise
      })

      expect(latestSession.walletError).toBe('')
      expect(latestSession.walletState.selectedAddress).toBe(VALID_ACCOUNT)

      // Clicking Connect again while already connected does NOT open a popup.
      const opensBeforeConnectedClick = openSpy.mock.calls.length
      await act(async () => {
        await latestSession.handleOpenWalletConnection()
      })
      expect(openSpy.mock.calls.length).toBe(opensBeforeConnectedClick)
    } finally {
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }
    expect(messageListeners.size).toBe(0)
  })

  it('clears the PopupBlockedDialog when the provider aborts onPopupBlocked (timeout or destroy)', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    let latestRuntime!: ReturnType<typeof useAppRuntime>
    let latestSession!: ReturnType<typeof useDuskWalletSession>
    const env = {
      VITE_DUSK_DOMAINS_CHAIN_ID: 'dusk:2',
      VITE_DUSK_DOMAINS_NODE_URL: 'https://testnet.nodes.dusk.network',
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
    }
    function Harness() {
      const runtime = useAppRuntime(env)
      const session = useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => {
        latestRuntime = runtime
        latestSession = session
      })
      return null
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(Harness))
        await flushTimers()
      })
      let connectPromise!: Promise<void>
      await act(async () => {
        connectPromise = latestSession.handleOpenWalletConnection()
      })
      const deadline = Date.now() + 4000
      while (!latestRuntime.blockedPopup && Date.now() < deadline) {
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 40))
        })
      }
      expect(latestRuntime.blockedPopup).not.toBeNull()

      // Destroying the wallet aborts ctx.signal and must clear blockedPopup state via the abort listener.
      await act(async () => {
        latestRuntime.connectKit.destroy()
        await connectPromise
        await flushTimers()
      })
      expect(latestRuntime.blockedPopup).toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }
  })

  it('ignores stale saved provider UUIDs so a single extension or fallback still auto-selects after upgrade', async () => {
    window.localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, 'obsolete-020-uuid')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    const extUuid = '11111111-1111-4111-8111-111111111111'
    const extProvider = {
      isDusk: true,
      isAuthorized: false,
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'dusk_chainId') return 'dusk:2'
        if (method === 'dusk_profiles') return []
        return null
      }) as DuskProvider['request'],
      on() {},
      off() {},
    } as unknown as DuskProvider
    const announce = () => {
      window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, {
        detail: {
          info: { uuid: extUuid, name: 'Dusk Wallet', rdns: 'network.dusk.wallet', icon: '' },
          provider: extProvider,
        },
      }))
    }
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)

    let latestRuntime!: ReturnType<typeof useAppRuntime>
    const env = {
      VITE_DUSK_DOMAINS_CHAIN_ID: 'dusk:2',
      VITE_DUSK_DOMAINS_NODE_URL: 'https://testnet.nodes.dusk.network',
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
    }
    function Harness() {
      const runtime = useAppRuntime(env)
      useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => { latestRuntime = runtime })
      return null
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(Harness))
        await flushTimers()
      })
      await act(async () => {
        await latestRuntime.wallet.ready()
        await flushTimers()
      })
      expect(latestRuntime.wallet.state.providerId).toBe(extUuid)
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }

    // With no extension announced and a stale saved provider ID, the web wallet fallback still auto-selects.
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    const root2 = createRoot(host2)
    try {
      await act(async () => {
        root2.render(createElement(Harness))
        await flushTimers()
      })
      await act(async () => {
        await latestRuntime.wallet.ready()
        await flushTimers()
      })
      expect(latestRuntime.wallet.state.providerInfo?.rdns).toBe('network.dusk.web-wallet')
    } finally {
      await act(async () => {
        root2.unmount()
        await flushTimers()
      })
    }
  })

  it('maps wallet disconnect errors through userFacingErrorMessage in useDuskDomainsAppModel', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    const extProvider = {
      isDusk: true,
      isAuthorized: true,
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'dusk_chainId') return 'dusk:2'
        if (method === 'dusk_profiles') return [{ account: VALID_ACCOUNT, profileId: 'primary' }]
        if (method === 'dusk_disconnect') {
          throw Object.assign(new Error('raw disconnect failure'), { code: 4001, data: { reason: 'popup_blocked_cancelled' } })
        }
        return null
      }) as DuskProvider['request'],
      on() {},
      off() {},
    } as unknown as DuskProvider
    const announce = () => {
      window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, {
        detail: {
          info: { uuid: '22222222-2222-4222-8222-222222222222', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', icon: '' },
          provider: extProvider,
        },
      }))
    }
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)

    let model!: ReturnType<typeof useDuskDomainsAppModel>
    function Probe() {
      model = useDuskDomainsAppModel()
      return null
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(Probe))
        await flushTimers()
      })
      const deadline = Date.now() + 4000
      while (model.shellProps.wallet.walletStatus !== 'connected' && Date.now() < deadline) {
        await act(async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 40))
        })
      }
      expect(model.shellProps.wallet.walletStatus).toBe('connected')
      expect(model.shellProps.wallet.blockedPopup).toBeNull()

      await act(async () => {
        model.shellProps.wallet.walletDialog.onDisconnect()
        await flushTimers()
      })
      expect(model.shellProps.wallet.walletDialog.error).toBe(POPUP_BLOCKED_CANCELLED_MESSAGE)
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }
  })

  it('registers zero fallback providers or window listeners when VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL is unset', async () => {
    const messageListeners = new Set<(event: unknown) => void>()
    const realAdd = window.addEventListener.bind(window)
    const realRemove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.add(listener as (e: unknown) => void)
      return realAdd(type, listener, options)
    })
    vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.delete(listener as (e: unknown) => void)
      return realRemove(type, listener, options)
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    let latestRuntime!: ReturnType<typeof useAppRuntime>
    const env = {
      VITE_DUSK_DOMAINS_CHAIN_ID: 'dusk:2',
      VITE_DUSK_DOMAINS_NODE_URL: 'https://testnet.nodes.dusk.network',
    }
    function Harness() {
      const runtime = useAppRuntime(env)
      useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => { latestRuntime = runtime })
      return null
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(Harness))
        await flushTimers()
      })
      await act(async () => {
        await latestRuntime.wallet.ready()
        await flushTimers()
      })
      expect(latestRuntime.runtimeConfig.webWallet.connectUrl).toBeNull()
      expect(latestRuntime.wallet.state.installed).toBe(false)
      expect(messageListeners.size).toBe(0)
    } finally {
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }
  })

  it('calls prepareGesture synchronously on click when disconnected and discovery is ready, and skips when connected', async () => {
    const prepareGesture = vi.fn(() => true)
    const initialState: DuskWalletState = {
      installed: true,
      authorized: false,
      accounts: [],
      profiles: [],
      chainId: 'dusk:2',
      selectedAddress: null,
      selectedProfile: null,
      availableProviders: [{ uuid: 'p1', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', icon: '' }],
      providerId: 'p1',
      providerInfo: { uuid: 'p1', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', icon: '' },
      node: null,
      capabilities: null,
      lastUpdated: 0,
    }
    const wallet = {
      state: initialState,
      ready: vi.fn(async () => {}),
      discoverProviders: vi.fn(async () => []),
      refresh: vi.fn(async () => {}),
      connect: vi.fn(async () => [{ account: VALID_ACCOUNT, profileId: 'primary' }]),
      prepareGesture,
    }
    const connectKit = {
      wallet,
      open: vi.fn(),
      close: vi.fn(),
      destroy: vi.fn(),
      subscribe: () => () => {},
    }

    let latest!: ReturnType<typeof useDuskWalletSession>
    function Probe() {
      const s = useDuskWalletSession(connectKit as never, undefined, 'dusk:2', '')
      useEffect(() => { latest = s })
      return null
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(Probe))
      await flushTimers()
    })

    await act(async () => {
      await latest.handleOpenWalletConnection()
    })
    expect(prepareGesture).toHaveBeenCalledTimes(1)

    // Once connected, clicking wallet control opens the modal without preparing a popup gesture.
    wallet.state = {
      ...wallet.state,
      authorized: true,
      accounts: [VALID_ACCOUNT],
      profiles: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
      selectedAddress: VALID_ACCOUNT,
      selectedProfile: { account: VALID_ACCOUNT, profileId: 'primary' },
    }
    await act(async () => {
      await latest.handleOpenWalletConnection()
    })
    expect(prepareGesture).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
      await flushTimers()
    })
  })
})

describe('useDuskDomainWriter pre-dispatch vs outcome_unknown onNotBroadcast handling', () => {
  it.each([
    ['plain user rejection', 4001, 1, undefined, null, DEFAULT_WEB_WALLET_RDNS],
    ['popup_blocked_cancelled', 4001, 1, { reason: 'popup_blocked_cancelled' }, POPUP_BLOCKED_CANCELLED_MESSAGE, DEFAULT_WEB_WALLET_RDNS],
    ['popup_blocked', 4900, 1, { reason: 'popup_blocked' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['coop_or_popup_closed', 4900, 1, { reason: 'coop_or_popup_closed' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['coop_or_handshake_timeout', 4900, 1, { reason: 'coop_or_handshake_timeout' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['popup_closed', 4001, 1, { reason: 'popup_closed' }, POPUP_CLOSED_EARLY_MESSAGE, DEFAULT_WEB_WALLET_RDNS],
    ['wallet_closed', 4001, 1, { reason: 'wallet_closed' }, POPUP_CLOSED_EARLY_MESSAGE, DEFAULT_WEB_WALLET_RDNS],
    ['popup_reloaded', 4900, 1, { reason: 'popup_reloaded' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['opener_unreachable', 4900, 1, { reason: 'opener_unreachable' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['explicit sent:false', -32603, 1, { sent: false }, null, DEFAULT_WEB_WALLET_RDNS],
    ['REQUEST_PENDING', -32002, 1, undefined, null, DEFAULT_WEB_WALLET_RDNS],
    ['popup expected-network/account 4100 refusal', 4100, 1, undefined, null, DEFAULT_WEB_WALLET_RDNS],
    ['extension 4100 refusal stays conservative', 4100, 0, undefined, null, 'network.dusk.wallet'],
    ['outcome_unknown', 4900, 0, { reason: 'outcome_unknown' }, null, DEFAULT_WEB_WALLET_RDNS],
    ['request_timeout', 4900, 0, { reason: 'request_timeout' }, null, DEFAULT_WEB_WALLET_RDNS],
  ])('for %s (code %i), invokes onNotBroadcast %i time(s) and preserves popup tx message', async (label, code, expectedCalls, data, expectedRejectedMessage, rdns) => {
    const wallet = {
      state: {
        installed: true,
        authorized: true,
        explicitlyDisconnected: false,
        generation: 1,
        chainId: 'dusk:2',
        accounts: [VALID_ACCOUNT],
        profiles: [{ account: VALID_ACCOUNT, profileId: 'primary' }],
        selectedAddress: VALID_ACCOUNT,
        selectedProfile: { account: VALID_ACCOUNT, profileId: 'primary' },
        availableProviders: [],
        providerId: 'p1',
        providerInfo: { uuid: 'p1', name: rdns === DEFAULT_WEB_WALLET_RDNS ? 'Dusk Web Wallet' : 'Dusk Wallet', rdns, icon: '' },
        node: null,
      },
    }
    const liveDuskDomainsApp = {
      chainId: 'dusk:2',
      readContract: vi.fn(),
      prepareIntent: vi.fn(async () => ({
        role: 'store',
        contractId: '0x' + '11'.repeat(32),
        functionName: 'commit',
        args: {},
        deposit: '0',
        gasLimit: 5_000_000n,
      })),
      prepareContractCall: vi.fn(async () => ({
        chainId: 'dusk:2',
        contractId: '0x' + '11'.repeat(32),
        fnName: 'commit',
        fnArgs: '0x',
        deposit: '0',
        gas: { limit: '5000000', price: '1' },
        display: { action: 'commit', arguments: '', depositLux: '0', maximumGasCostLux: '5000000' },
      })),
      writeContract: vi.fn(async () => {
        throw Object.assign(new Error(label), { code, ...(data ? { data } : {}) })
      }),
    }

    let writer!: ReturnType<typeof useDuskDomainWriter>
    function Probe() {
      const w = useDuskDomainWriter({
        wallet: wallet as never,
        chainId: 'dusk:2',
        writeAccess: { readOnly: false, canRegister: true, reason: () => null } as never,
        contracts: { store: { contractId: '0x' + '11'.repeat(32), driverUrl: '/d.wasm', name: 'store', methodSigs: {} } } as never,
        liveDuskDomainsApp: liveDuskDomainsApp as never,
      })
      useEffect(() => { writer = w })
      return null
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(Probe))
    })

    const onNotBroadcast = vi.fn()
    let outcome!: Awaited<ReturnType<typeof writer>>
    await act(async () => {
      outcome = await writer(
        'northstar.dusk',
        { contract: 'store', functionName: 'commit', args: [] } as never,
        { onNotBroadcast },
      )
    })

    expect(onNotBroadcast).toHaveBeenCalledTimes(expectedCalls)
    if (expectedRejectedMessage) {
      expect(outcome.status).toBe('rejected')
      expect(userFacingTxMessage(outcome)).toBe(expectedRejectedMessage)
    }

    await act(async () => {
      root.unmount()
    })
  })
})
