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
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppShell } from '../../app/AppShell'
import { useAppRuntime } from '../../app/useAppRuntime'
import { useDuskDomainsAppModel } from '../../app/useDuskDomainsAppModel'
import { useDuskDomainWriter } from '../../app/useDuskDomainWriter'
import { userFacingTxMessage } from '../../components/status/txStatus'
import { WalletDialog } from '../../components/wallet/WalletDialog'
import { POPUP_BLOCKED_CANCELLED_MESSAGE, POPUP_CLOSED_EARLY_MESSAGE } from '../../names/ui/errors'
import { useDuskWalletSession } from './useDuskWalletSession'
import { walletConnectionStatus, walletProfileOf, walletProviderChoices } from './walletStatus'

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
    const announceListeners = new Set<(event: unknown) => void>()
    const realAdd = window.addEventListener.bind(window)
    const realRemove = window.removeEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.add(listener as (e: unknown) => void)
      if (type === DUSK_ANNOUNCE_PROVIDER_EVENT && typeof listener === 'function') announceListeners.add(listener as (e: unknown) => void)
      return realAdd(type, listener, options)
    })
    vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'message' && typeof listener === 'function') messageListeners.delete(listener as (e: unknown) => void)
      if (type === DUSK_ANNOUNCE_PROVIDER_EVENT && typeof listener === 'function') announceListeners.delete(listener as (e: unknown) => void)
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
            walletStatus: session.walletState.session.status === 'connected' ? 'connected' : 'disconnected',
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

      // StrictMode rendered twice; zero message listeners while idle and exactly ONE discovery listener.
      expect(messageListeners.size).toBe(0)
      expect(announceListeners.size).toBe(1)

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
      expect(walletProfileOf(latestSession.walletState)?.account).toBe(VALID_ACCOUNT)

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
    expect(announceListeners.size).toBe(0)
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

  it('supports multi-transport coexistence: chooser for unauthorized extension + web wallet, silent reconnect + post-disconnect chooser for authorized extension, locked unlock, and unmatched saved preference recovery', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    const env = {
      VITE_DUSK_DOMAINS_CHAIN_ID: 'dusk:2',
      VITE_DUSK_DOMAINS_NODE_URL: 'https://testnet.nodes.dusk.network',
      VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: 'https://apps.testnet.dusk.network/wallet/connect.html',
    }

    // Scenario 1: 1 unauthorized extension + configured Web Wallet -> WalletDialog shows both choices;
    // picking Web Wallet prepares its gesture synchronously by providerId before selectProvider and connect.
    const extUuid = '11111111-1111-4111-8111-111111111111'
    let extAuthorized = false
    let extProfiles: Array<{ account: string; profileId: string }> = []
    const extListeners = new Map<string, Set<(payload?: unknown) => void>>()
    const emitExt = (event: string, payload?: unknown) => extListeners.get(event)?.forEach((fn) => fn(payload))
    const extProvider = {
      isDusk: true,
      get isAuthorized() { return extAuthorized },
      get profiles() { return extProfiles },
      chainId: 'dusk:2',
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'dusk_chainId') return 'dusk:2'
        if (method === 'dusk_profiles') return extProfiles
        if (method === 'dusk_disconnect') {
          extAuthorized = false
          extProfiles = []
          emitExt('disconnect')
          return true
        }
        return null
      }) as DuskProvider['request'],
      on(event: string, fn: (payload?: unknown) => void) {
        let set = extListeners.get(event)
        if (!set) { set = new Set(); extListeners.set(event, set) }
        set.add(fn)
      },
      off(event: string, fn: (payload?: unknown) => void) {
        extListeners.get(event)?.delete(fn)
      },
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
    try {

    let latestRuntime!: ReturnType<typeof useAppRuntime>
    let latestSession!: ReturnType<typeof useDuskWalletSession>
    function Harness() {
      const runtime = useAppRuntime(env)
      const session = useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => {
        latestRuntime = runtime
        latestSession = session
      })
      const status = walletConnectionStatus(session.walletState, session.walletDiscoveryReady, 'dusk:2', '')
      const choices = session.walletDiscoveryReady ? walletProviderChoices(session.walletState) : []
      return createElement(WalletDialog, {
        open: runtime.walletOpen,
        busy: session.walletBusy,
        error: session.walletError,
        status,
        address: walletProfileOf(session.walletState)?.account ?? '',
        choices,
        preferredMissing: Boolean(session.walletState.preferredProviderMissing),
        onClose: runtime.connectKit.close,
        onConnect: () => void session.handleOpenWalletConnection(),
        onSelectProvider: (id) => void session.handleSelectWalletProvider(id),
        onDisconnect: () => void session.handleDisconnectWallet(),
        onReferrals: () => {},
      })
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(Harness))
        await flushTimers()
      })
      const deadline1 = Date.now() + 4000
      while (!latestSession.walletDiscoveryReady && Date.now() < deadline1) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession.walletState.providers.map((p) => [p.name, p.transport])).toEqual([
        ['Dusk Wallet', 'extension'],
        ['Dusk Web Wallet', 'web'],
      ])

      const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
      await act(async () => {
        await latestSession.handleOpenWalletConnection()
      })
      // Opening the chooser must NOT open a popup or prompt the extension.
      expect(openSpy).not.toHaveBeenCalled()
      expect(host.textContent).toContain('Choose a wallet')
      expect(host.textContent).toContain('Dusk Wallet')
      expect(host.textContent).toContain('Browser extension')
      expect(host.textContent).toContain('Dusk Web Wallet')
      expect(host.textContent).toContain('Web wallet')

      // Choosing Web Wallet prepares its gesture SYNCHRONOUSLY inside click before awaiting anything,
      // and duplicate clicks while busy are ignored.
      const order: string[] = []
      const origPrepare = latestRuntime.wallet.prepareGesture.bind(latestRuntime.wallet)
      vi.spyOn(latestRuntime.wallet, 'prepareGesture').mockImplementation((opts) => {
        order.push(`prepare:${opts?.providerId ?? ''}`)
        return origPrepare(opts)
      })
      const webChoice = latestSession.walletState.providers.find((p) => p.rdns === DEFAULT_WEB_WALLET_RDNS)!
      let resolveConnect!: (profiles: Array<{ account: string; profileId: string }>) => void
      const connectPromise = new Promise<Array<{ account: string; profileId: string }>>((resolve) => {
        resolveConnect = resolve
      })
      vi.spyOn(latestRuntime.wallet, 'connect').mockImplementation(async (opts) => {
        order.push(`connect:${opts?.providerId ?? ''}`)
        return connectPromise
      })
      const webBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Dusk Web Wallet'))!
      await act(async () => {
        webBtn.click()
        // Synchronous assertion BEFORE yielding any microtask/timer!
        expect(order[0]).toBe(`prepare:${webChoice.uuid}`)
        expect(openSpy).toHaveBeenCalledTimes(1)
        // Second click while busy must be ignored (no second prepareGesture or connect).
        void latestSession.handleSelectWalletProvider(webChoice.uuid)
        expect(order.filter((item) => item.startsWith('prepare:'))).toHaveLength(1)
      })
      resolveConnect([{ account: VALID_ACCOUNT, profileId: 'primary' }])
      await act(async () => {
        await flushTimers()
      })
      expect(order).toEqual([`prepare:${webChoice.uuid}`, `connect:${webChoice.uuid}`])
      expect(openSpy).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }

    // Scenario 2: 1 authorized returning extension + Web Wallet -> reconnects silently,
    // and after Disconnect, Connect opens the chooser with both wallets.
    window.localStorage.clear()
    extAuthorized = true
    extProfiles = [{ account: VALID_ACCOUNT, profileId: 'primary' }]
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    const root2 = createRoot(host2)
    try {
      await act(async () => {
        root2.render(createElement(Harness))
        await flushTimers()
      })
      const deadline2 = Date.now() + 4000
      while ((!latestSession.walletDiscoveryReady || latestSession.walletState.session.status === 'disconnected') && Date.now() < deadline2) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession.walletState.selectedProvider?.uuid).toBe(extUuid)
      expect(walletProfileOf(latestSession.walletState)?.account).toBe(VALID_ACCOUNT)

      await act(async () => {
        await latestRuntime.wallet.disconnect()
        await flushTimers()
      })
      await act(async () => {
        await latestSession.handleOpenWalletConnection()
      })
      expect(host2.textContent).toContain('Choose a wallet')
      expect(host2.textContent).toContain('Dusk Web Wallet')
    } finally {
      await act(async () => {
        root2.unmount()
        await flushTimers()
      })
    }

    // Scenario 3: 1 locked returning extension + Web Wallet -> status is 'locked', no chooser shown.
    window.localStorage.clear()
    extAuthorized = true
    extProfiles = []
    const host3 = document.createElement('div')
    document.body.appendChild(host3)
    const root3 = createRoot(host3)
    try {
      await act(async () => {
        root3.render(createElement(Harness))
        await flushTimers()
      })
      const deadline3 = Date.now() + 4000
      while ((!latestSession.walletDiscoveryReady || latestSession.walletState.session.status === 'disconnected') && Date.now() < deadline3) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession.walletState.selectedProvider?.uuid).toBe(extUuid)
      expect(walletConnectionStatus(latestSession.walletState, true, 'dusk:2', '')).toBe('locked')
      expect(walletProviderChoices(latestSession.walletState)).toEqual([])
    } finally {
      await act(async () => {
        root3.unmount()
        await flushTimers()
      })
    }
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
    }

    // Scenario 4: Stale saved preference with 2 remaining wallets (extension + Web Wallet) ->
    // still explains the previous wallet isn't available!
    window.localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ version: 1, rdns: 'com.gone.wallet' }))
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
    extAuthorized = false
    extProfiles = []
    let latestRuntime4!: ReturnType<typeof useAppRuntime>
    let latestSession4!: ReturnType<typeof useDuskWalletSession>
    function Harness4() {
      const runtime = useAppRuntime(env)
      const session = useDuskWalletSession(runtime.connectKit, runtime.connectOptions, 'dusk:2', '')
      useEffect(() => {
        latestRuntime4 = runtime
        latestSession4 = session
      })
      const status = walletConnectionStatus(session.walletState, session.walletDiscoveryReady, 'dusk:2', '')
      const choices = session.walletDiscoveryReady ? walletProviderChoices(session.walletState) : []
      return createElement(WalletDialog, {
        open: runtime.walletOpen,
        busy: session.walletBusy,
        error: session.walletError,
        status,
        address: walletProfileOf(session.walletState)?.account ?? '',
        choices,
        preferredMissing: Boolean(session.walletState.preferredProviderMissing),
        onClose: runtime.connectKit.close,
        onConnect: () => void session.handleOpenWalletConnection(),
        onSelectProvider: (id) => void session.handleSelectWalletProvider(id),
        onDisconnect: () => void session.handleDisconnectWallet(),
        onReferrals: () => {},
      })
    }
    const host4 = document.createElement('div')
    document.body.appendChild(host4)
    const root4 = createRoot(host4)
    try {
      await act(async () => {
        root4.render(createElement(Harness4))
        await flushTimers()
      })
      const deadline4 = Date.now() + 4000
      while (!latestSession4.walletDiscoveryReady && Date.now() < deadline4) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession4.walletState.selectedProvider).toBeNull()
      expect(latestSession4.walletState.providers).toHaveLength(2)
      expect(latestSession4.walletState.preferredProviderMissing).toBe(true)
      await act(async () => {
        await latestSession4.handleOpenWalletConnection()
      })
      expect(host4.textContent).toContain('Your previous wallet isn’t available. Choose a wallet to continue.')
      expect(host4.textContent).toContain('Dusk Wallet')
      expect(host4.textContent).toContain('Dusk Web Wallet')
      void latestRuntime4
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
      await act(async () => {
        root4.unmount()
        await flushTimers()
      })
    }

    // Scenario 5: Delayed inpage.js DUSK_PROVIDER_STATE hydration through real createWalletSession:
    // (a) unlocked returning extension with saved preference hydrates atomically when DUSK_PROVIDER_STATE arrives,
    // (b) locked returning extension with saved preference transitions immediately to 'locked' (Unlock wallet).
    window.localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ version: 1, rdns: 'network.dusk.wallet' }))
    extAuthorized = false
    extProfiles = [{ account: VALID_ACCOUNT, profileId: 'primary' }]
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
    const host5 = document.createElement('div')
    document.body.appendChild(host5)
    const root5 = createRoot(host5)
    try {
      await act(async () => {
        root5.render(createElement(Harness4))
        await flushTimers()
      })
      await act(async () => {
        extAuthorized = true
        emitExt('connect', { chainId: 'dusk:2' })
        await flushTimers()
      })
      const deadline5 = Date.now() + 4000
      while ((!latestSession4.walletDiscoveryReady || latestSession4.walletState.session.status === 'disconnected') && Date.now() < deadline5) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession4.walletState.selectedProvider?.uuid).toBe(extUuid)
      expect(latestSession4.walletState.session.status).toBe('connected')
      expect(walletProfileOf(latestSession4.walletState)?.account).toBe(VALID_ACCOUNT)
      expect(walletProviderChoices(latestSession4.walletState)).toEqual([])
    } finally {
      await act(async () => {
        root5.unmount()
        await flushTimers()
      })
    }

    // (b) Saved preference + locked extension whose DUSK_PROVIDER_STATE hydrates via atomic connect event.
    window.localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ version: 1, rdns: 'network.dusk.wallet' }))
    extAuthorized = false
    extProfiles = []
    const host6 = document.createElement('div')
    document.body.appendChild(host6)
    const root6 = createRoot(host6)
    try {
      await act(async () => {
        root6.render(createElement(Harness4))
        await flushTimers()
      })
      const deadline6a = Date.now() + 4000
      while (!latestSession4.walletDiscoveryReady && Date.now() < deadline6a) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestSession4.walletState.selectedProvider?.uuid).toBe(extUuid)
      expect(latestSession4.walletState.session.status).toBe('disconnected')
      // Simulate atomic inpage.js DUSK_PROVIDER_STATE push emitting connect when background hydrates.
      await act(async () => {
        extAuthorized = true
        emitExt('connect', { chainId: 'dusk:2' })
        await flushTimers()
      })
      expect(latestSession4.walletState.session.status).toBe('locked')
      expect(walletConnectionStatus(latestSession4.walletState, true, 'dusk:2', '')).toBe('locked')
      expect(walletProviderChoices(latestSession4.walletState)).toEqual([])
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
      await act(async () => {
        root6.unmount()
        await flushTimers()
      })
    }
  })

  it('wires choices, preferredMissing, serialized disconnect, and post-cancel focus recovery through production useDuskDomainsAppModel + AppShell', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    window.localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ version: 1, rdns: 'com.removed.wallet' }))

    let ext1Authorized = false
    let rejectNextExt1 = true
    let triggerExt1Reject: (() => void) | null = null
    let releaseDisconnect: (() => void) | null = null
    const ext1 = {
      isDusk: true,
      get isAuthorized() { return ext1Authorized },
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'dusk_chainId') return 'dusk:2'
        if (method === 'dusk_profiles') return ext1Authorized ? [{ account: VALID_ACCOUNT, profileId: 'primary' }] : []
        if (method === 'dusk_requestProfiles') {
          if (rejectNextExt1) {
            rejectNextExt1 = false
            await new Promise<void>((resolve) => { triggerExt1Reject = resolve })
            throw Object.assign(new Error('User rejected the request'), { code: 4001 })
          }
          ext1Authorized = true
          return [{ account: VALID_ACCOUNT, profileId: 'primary' }]
        }
        if (method === 'dusk_disconnect') {
          await new Promise<void>((resolve) => { releaseDisconnect = resolve })
          ext1Authorized = false
          return true
        }
        return null
      }) as DuskProvider['request'],
      on() {},
      off() {},
    } as unknown as DuskProvider
    const ext2 = {
      isDusk: true,
      isAuthorized: false,
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === 'dusk_chainId') return 'dusk:2'
        if (method === 'dusk_profiles') return []
        if (method === 'dusk_requestProfiles') return [{ account: VALID_ACCOUNT, profileId: 'secondary' }]
        return null
      }) as DuskProvider['request'],
      on() {},
      off() {},
    } as unknown as DuskProvider

    const announce = () => {
      window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, {
        detail: { info: { uuid: 'aaaa1111-1111-4111-8111-111111111111', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', icon: '' }, provider: ext1 },
      }))
      window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, {
        detail: { info: { uuid: 'bbbb2222-2222-4222-8222-222222222222', name: 'Piewallet', rdns: 'com.piewallet', icon: '' }, provider: ext2 },
      }))
    }
    window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)

    let latestModel!: ReturnType<typeof useDuskDomainsAppModel>
    function ProdApp() {
      const model = useDuskDomainsAppModel()
      useEffect(() => { latestModel = model })
      return createElement(AppShell, { ...model.shellProps, children: null })
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(createElement(ProdApp))
        await flushTimers()
      })
      const deadline = Date.now() + 4000
      while (latestModel.shellProps.wallet.walletDialog.choices.length < 2 && Date.now() < deadline) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      expect(latestModel.shellProps.wallet.walletDialog.preferredMissing).toBe(true)

      // Open chooser via production TopBar callback -> shows stale preference copy + both extensions.
      await act(async () => {
        latestModel.shellProps.wallet.onOpenWallet()
        await flushTimers()
      })
      const dialog = host.querySelector('dialog.wallet-dialog')!
      expect(dialog.textContent).toContain('Your previous wallet isn’t available. Choose a wallet to continue.')
      expect(dialog.textContent).toContain('Browser extension · network.dusk.wallet')
      expect(dialog.textContent).toContain('Browser extension · com.piewallet')

      // First click rejects: while busy, simulate browser dropping focus out of the disabled button to body,
      // then reject and confirm Dialog recovers focus back inside the dialog.
      const duskBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes('Dusk Wallet'))!
      duskBtn.focus()
      await act(async () => {
        duskBtn.click()
        await flushTimers()
      })
      expect(triggerExt1Reject).not.toBeNull()
      expect(latestModel.shellProps.wallet.walletDialog.busy).toBe(true)
      document.body.tabIndex = -1
      document.body.focus()
      expect(dialog.contains(document.activeElement)).toBe(false)
      await act(async () => {
        triggerExt1Reject!()
        await flushTimers()
      })
      expect(dialog.textContent).toContain('The wallet request was rejected.')
      expect(dialog.contains(document.activeElement)).toBe(true)

      // Second click connects via production onSelectProvider wiring.
      const duskBtn2 = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes('Dusk Wallet'))!
      await act(async () => {
        duskBtn2.click()
        await flushTimers()
      })
      expect(latestModel.shellProps.wallet.walletStatus).toBe('connected')

      // Open connected dialog and wait for its refresh to finish before clicking Disconnect.
      await act(async () => {
        latestModel.shellProps.wallet.onOpenWallet()
        await flushTimers()
      })
      const readyToDisconnect = Date.now() + 4000
      while (latestModel.shellProps.wallet.walletDialog.busy && Date.now() < readyToDisconnect) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 30)) })
      }
      const connectedDialog = host.querySelector('dialog.wallet-dialog')!
      const disconnectBtn = [...connectedDialog.querySelectorAll('button')].find((b) => b.textContent === 'Disconnect')!
      expect(disconnectBtn.disabled).toBe(false)
      await act(async () => {
        disconnectBtn.click()
        await flushTimers()
      })
      expect(releaseDisconnect).not.toBeNull()
      expect(latestModel.shellProps.wallet.walletDialog.busy).toBe(true)
      const pieCallsBefore = (ext2.request as ReturnType<typeof vi.fn>).mock.calls.length
      await act(async () => {
        latestModel.shellProps.wallet.walletDialog.onSelectProvider('bbbb2222-2222-4222-8222-222222222222')
        await flushTimers()
      })
      expect((ext2.request as ReturnType<typeof vi.fn>).mock.calls.length).toBe(pieCallsBefore)

      releaseDisconnect!()
      await act(async () => {
        await flushTimers()
      })
      expect(latestModel.shellProps.wallet.walletDialog.busy).toBe(false)
      expect(latestModel.shellProps.wallet.walletDialog.open).toBe(false)
      expect(latestModel.shellProps.wallet.walletDialog.error).toBe('')
    } finally {
      window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
      await act(async () => {
        root.unmount()
        await flushTimers()
      })
    }
  })

  it('renders clean transport labels in WalletDialog and disambiguates duplicate transports with rdns', () => {
    const markup = renderToStaticMarkup(createElement(WalletDialog, {
      open: true,
      busy: false,
      error: '',
      status: 'disconnected',
      address: '',
      choices: [
        { uuid: 'ext-1', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', icon: '', transport: 'extension' },
        { uuid: 'ext-2', name: 'Piewallet', rdns: 'com.piewallet', icon: '', transport: 'extension' },
        { uuid: 'web-1', name: 'Dusk Web Wallet', rdns: DEFAULT_WEB_WALLET_RDNS, icon: '', transport: 'web' },
        { uuid: 'mob-1', name: 'Dusk Mobile', rdns: 'network.dusk.mobile', icon: '', transport: 'mobile' },
      ],
      onClose: () => {},
      onConnect: () => {},
      onSelectProvider: () => {},
      onDisconnect: () => {},
      onReferrals: () => {},
    }))
    expect(markup).toContain('Browser extension · network.dusk.wallet')
    expect(markup).toContain('Browser extension · com.piewallet')
    expect(markup).toContain('Web wallet')
    expect(markup).toContain('Mobile wallet')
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
      expect(latestRuntime.wallet.state.providers).toEqual([])
      expect(latestRuntime.wallet.state.selectedProvider).toBeNull()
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
    const webInfo = { uuid: 'p1', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', icon: '', transport: 'web' as const }
    const initialState: DuskWalletState = {
      ready: true,
      providers: [webInfo],
      selectedProvider: webInfo,
      preferredProviderMissing: false,
      session: { status: 'disconnected' },
      capabilities: null,
    }
    const wallet = {
      state: initialState,
      ready: vi.fn(async () => {}),
      discoverProviders: vi.fn(),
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
    const connectedProfile = { account: VALID_ACCOUNT, profileId: 'primary' }
    wallet.state = {
      ...wallet.state,
      session: {
        status: 'connected',
        profile: connectedProfile,
        profiles: [connectedProfile],
        network: { chainId: 'dusk:2' },
      },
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
    ['plain user rejection', 4001, 1, undefined, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['popup_blocked_cancelled', 4001, 1, { reason: 'popup_blocked_cancelled' }, POPUP_BLOCKED_CANCELLED_MESSAGE, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['popup_blocked', 4900, 1, { reason: 'popup_blocked' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['coop_or_popup_closed', 4900, 1, { reason: 'coop_or_popup_closed' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['coop_or_handshake_timeout', 4900, 1, { reason: 'coop_or_handshake_timeout' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['popup_closed', 4001, 1, { reason: 'popup_closed' }, POPUP_CLOSED_EARLY_MESSAGE, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['wallet_closed', 4001, 1, { reason: 'wallet_closed' }, POPUP_CLOSED_EARLY_MESSAGE, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['popup_reloaded', 4900, 1, { reason: 'popup_reloaded' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['opener_unreachable', 4900, 1, { reason: 'opener_unreachable' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['explicit sent:false', -32603, 1, { sent: false }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['REQUEST_PENDING', -32002, 1, undefined, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['popup expected-network/account 4100 refusal (custom web RDNS)', 4100, 1, undefined, null, 'com.custom.web-wallet', 'web'],
    ['extension 4100 refusal stays conservative even with web RDNS', 4100, 0, undefined, null, DEFAULT_WEB_WALLET_RDNS, 'extension'],
    ['outcome_unknown', 4900, 0, { reason: 'outcome_unknown' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
    ['request_timeout', 4900, 0, { reason: 'request_timeout' }, null, DEFAULT_WEB_WALLET_RDNS, 'web'],
  ] as const)('for %s (code %i), invokes onNotBroadcast %i time(s) and preserves popup tx message', async (label, code, expectedCalls, data, expectedRejectedMessage, rdns, transport) => {
    const selectedProvider = {
      uuid: 'p1',
      name: transport === 'web' ? 'Dusk Web Wallet' : 'Dusk Wallet',
      rdns,
      icon: '',
      transport,
    }
    const profile = { account: VALID_ACCOUNT, profileId: 'primary' }
    const wallet = {
      state: {
        ready: true,
        providers: [selectedProvider],
        selectedProvider,
        preferredProviderMissing: false,
        explicitlyDisconnected: false,
        generation: 1,
        session: {
          status: 'connected' as const,
          profile,
          profiles: [profile] as const,
          network: { chainId: 'dusk:2' },
        },
        capabilities: null,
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
