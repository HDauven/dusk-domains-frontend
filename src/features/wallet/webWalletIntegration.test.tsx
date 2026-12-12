// @vitest-environment happy-dom
import { act, createElement, StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import type { DuskWalletState } from '@dusk/connect'
import { POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION } from '@dusk/connect/popup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppRuntime } from '../../app/useAppRuntime'
import { useDuskDomainWriter } from '../../app/useDuskDomainWriter'
import { PopupBlockedDialog } from '../../components/wallet/WalletDialog'
import { useDuskWalletSession } from './useDuskWalletSession'

const VALID_ACCOUNT = '22xN6hPNXDVcYor5kQHJ8iuXZ1d2h3TPy9aKKaEA6LkWdxcA4rgJKy8VQoGCdsTU4i4njGBKadwarwdyqNCRuZm6sX1zFbjkq2CtZTgPV2JwSW6f815dkwA3o3J41PikytS2'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.restoreAllMocks()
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
      return runtime.blockedPopup
        ? createElement(PopupBlockedDialog, {
            open: true,
            onOpen: runtime.blockedPopup.open,
            onCancel: runtime.blockedPopup.cancel,
          })
        : null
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
    ['popup_blocked_cancelled', 4001, 1],
    ['popup_blocked', 4900, 1],
    ['coop_or_popup_closed', 4900, 1],
    ['coop_or_handshake_timeout', 4900, 1],
    ['popup_closed', 4900, 1],
    ['wallet_closed', 4900, 1],
    ['popup_reloaded', 4900, 1],
    ['outcome_unknown', 4900, 0],
    ['request_timeout', 4900, 0],
  ])('for reason %s (code %i), invokes onNotBroadcast %i time(s)', async (reason, code, expectedCalls) => {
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
        providerInfo: null,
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
        throw Object.assign(new Error(reason), { code, data: { reason } })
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
    await act(async () => {
      await writer(
        'northstar.dusk',
        { contract: 'store', functionName: 'commit', args: [] } as never,
        { onNotBroadcast },
      )
    })

    expect(onNotBroadcast).toHaveBeenCalledTimes(expectedCalls)

    await act(async () => {
      root.unmount()
    })
  })
})
