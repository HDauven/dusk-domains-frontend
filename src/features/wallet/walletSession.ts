import {
  DuskWallet,
  isDuskError,
  isWebPopupProvider,
  type ConnectOptions,
  type DuskProvider,
  type DuskWalletState,
  type PrepareFromGestureOptions,
  type RequestShieldedAddressParams,
  type SwitchChainParams,
} from '@dusk/connect'
import { clearClaimOwner, rememberClaimOwner } from './claimOwner'

export class WalletSessionChangedError extends Error {
  constructor() {
    super('The wallet session changed. Connect your wallet and try again.')
  }
}

export type WalletSessionState = DuskWalletState & { explicitlyDisconnected: boolean; generation: number }

const MAX_REFRESH_RACE_RETRIES = 8

const isRefreshRace = (error: unknown) =>
  isDuskError(error, 'session_changed') || isDuskError(error, 'network_changed')

const disconnectedStateOf = (base: DuskWalletState, explicitlyDisconnected: boolean, generation: number): WalletSessionState => ({
  ...base,
  session: { status: 'disconnected' },
  explicitlyDisconnected,
  generation,
})

export function createWalletSession(
  wallet = new DuskWallet({ autoRefresh: false }),
  lifecycle: { activate?: () => void; destroy?: () => void } = {},
) {
  clearClaimOwner()
  let explicitlyDisconnected = false
  let destroyed = false
  let generation = 0
  let connectionAttempt = 0
  let inFlightShieldedRequest = 0
  let current = wallet.state
  let activeRefresh: Promise<WalletSessionState> | null = null
  let queuedRefresh = false
  let provider: DuskProvider | null = null
  const listeners = new Set<(state: WalletSessionState) => void>()
  const events = ['connect', 'disconnect', 'accountsChanged', 'profilesChanged', 'chainChanged', 'duskNodeChanged', 'lock'] as const

  const state = (): WalletSessionState => (
    explicitlyDisconnected || current.session.status === 'disconnected'
      ? disconnectedStateOf(current, explicitlyDisconnected, generation)
      : { ...current, explicitlyDisconnected, generation }
  )
  const publish = () => listeners.forEach(listener => listener(state()))

  const refresh = (fresh = false): Promise<WalletSessionState> => {
    if (activeRefresh) {
      queuedRefresh ||= fresh
      return activeRefresh
    }
    activeRefresh = Promise.resolve().then(async () => {
      let raceRetries = 0
      do {
        queuedRefresh = false
        const started = generation
        try {
          const refreshed = await wallet.refresh()
          if (started === generation && !destroyed) {
            raceRetries = 0
            current = refreshed
            clearClaimOwner()
            if (!explicitlyDisconnected) rememberClaimOwner(current)
            publish()
          } else if (queuedRefresh && !destroyed) {
            if (raceRetries >= MAX_REFRESH_RACE_RETRIES) break
            raceRetries++
          }
        } catch (error) {
          if (!isRefreshRace(error) || raceRetries >= MAX_REFRESH_RACE_RETRIES) throw error
          raceRetries++
          if (!destroyed) queuedRefresh = true
        }
      } while (queuedRefresh && !destroyed)
      return state()
    }).finally(() => { activeRefresh = null })
    return activeRefresh
  }

  const isSameProfileShieldedEnrichment = (payload: unknown): boolean => {
    if (inFlightShieldedRequest <= 0 || explicitlyDisconnected || current.session.status !== 'connected') return false
    if (!Array.isArray(payload) || payload.length === 0) return false
    const first = payload[0] as { account?: unknown; profileId?: unknown; shieldedAddress?: unknown } | null
    if (!first || typeof first !== 'object') return false
    return first.account === current.session.profile.account
      && first.profileId === current.session.profile.profileId
      && typeof first.shieldedAddress === 'string'
      && first.shieldedAddress.trim().length > 0
  }

  const eventHandlers = new Map<(typeof events)[number], (payload?: unknown) => void>()
  const onProviderEvent = (event?: (typeof events)[number], payload?: unknown) => {
    if (event === 'profilesChanged' && isSameProfileShieldedEnrichment(payload)) {
      current = wallet.state
      publish()
      return
    }
    generation++
    clearClaimOwner()
    current = {
      ...wallet.state,
      session: wallet.state.session.status === 'locked' ? wallet.state.session : { status: 'disconnected' },
    }
    publish()
    void refresh(true).catch(() => {})
  }
  for (const event of events) {
    eventHandlers.set(event, (payload?: unknown) => onProviderEvent(event, payload))
  }

  const unsubscribe = wallet.subscribe((next) => {
    const providerChanged = wallet.provider !== provider
    if (providerChanged) {
      events.forEach(event => provider?.off?.(event, eventHandlers.get(event)!))
      provider = wallet.provider
      events.forEach(event => provider?.on?.(event, eventHandlers.get(event)!))
      onProviderEvent()
    }
    current = {
      ...current,
      ready: next.ready,
      providers: next.providers,
      selectedProvider: next.selectedProvider,
      preferredProviderMissing: next.preferredProviderMissing,
      capabilities: next.capabilities,
    }
    publish()
  })

  const readForSession = async <T>(read: () => Promise<T>) => {
    const started = generation
    const startedProvider = wallet.provider
    const profile = current.session.status === 'connected' ? current.session.profile : null
    const chainId = current.session.status === 'disconnected' ? null : current.session.network?.chainId ?? null
    if (explicitlyDisconnected) throw new Error('Connect your wallet and try again.')
    const checkSession = () => {
      const nextProfile = current.session.status === 'connected' ? current.session.profile : null
      const nextChain = current.session.status === 'disconnected' ? null : current.session.network?.chainId ?? null
      if (started !== generation || startedProvider !== wallet.provider || explicitlyDisconnected || destroyed
        || nextProfile?.account !== profile?.account || nextProfile?.profileId !== profile?.profileId || nextChain !== chainId) {
        throw new WalletSessionChangedError()
      }
    }
    try {
      const result = await read()
      checkSession()
      return result
    } catch (error) {
      checkSession()
      throw error
    }
  }

  return {
    get state() { return state() },
    activate: () => { if (!destroyed) lifecycle.activate?.() },
    ready: async () => { await Promise.resolve(); return state() },
    discoverProviders: () => wallet.discoverProviders(),
    async selectProvider(providerId: string) {
      wallet.selectProvider(providerId)
      if (!destroyed) {
        current = wallet.state
        publish()
      }
      return state()
    },
    prepareGesture: (options?: PrepareFromGestureOptions & { providerId?: string | null }) => {
      const { providerId, ...prepOpts } = options ?? {}
      if (typeof wallet.prepareProviderGesture === 'function') {
        return wallet.prepareProviderGesture(providerId ?? undefined, prepOpts)
      }
      return isWebPopupProvider(wallet.provider) ? wallet.provider.prepareFromGesture(prepOpts) : false
    },
    refresh: () => refresh(),
    async connect(options?: ConnectOptions) {
      const attempt = ++connectionAttempt
      const wasDisconnected = explicitlyDisconnected
      const connectingProvider = options?.providerId ? undefined : wallet.provider
      generation++
      clearClaimOwner()
      current = { ...current, session: { status: 'disconnected' } }
      publish()
      try {
        const approved = await wallet.connect(options)
        const selectedAfterConnect = wallet.provider
        await refresh(true)
        if (
          attempt !== connectionAttempt
          || (connectingProvider !== undefined && selectedAfterConnect !== connectingProvider)
          || wallet.provider !== selectedAfterConnect
          || destroyed
        ) {
          throw new WalletSessionChangedError()
        }
        if (current.session.status !== 'connected') {
          throw new Error('Unlock your wallet and try again.')
        }
        const connectedProfile = current.session.profile
        if (!approved.some(p => p.account === connectedProfile.account && p.profileId === connectedProfile.profileId)) {
          throw new WalletSessionChangedError()
        }
        explicitlyDisconnected = false
        rememberClaimOwner(current)
        publish()
      } catch (error) {
        if (isDuskError(error, 'session_changed')) {
          await refresh(true).catch(() => {})
          if (attempt === connectionAttempt) explicitlyDisconnected = wasDisconnected
          clearClaimOwner()
          publish()
          if (attempt === connectionAttempt && !destroyed && current.session.status !== 'connected') {
            throw new Error('Unlock your wallet and try again.', { cause: error })
          }
          throw new WalletSessionChangedError()
        }
        if (attempt === connectionAttempt) explicitlyDisconnected = wasDisconnected
        clearClaimOwner()
        publish()
        throw error
      }
      const next = state()
      return next.session.status === 'connected' ? [...next.session.profiles] : []
    },
    async disconnect() {
      connectionAttempt++
      explicitlyDisconnected = true
      generation++
      clearClaimOwner()
      publish()
      return wallet.disconnect()
    },
    getPublicBalance: () => readForSession(() => wallet.getPublicBalance()),
    requestShieldedAddress: (params?: RequestShieldedAddressParams) => readForSession(async () => {
      inFlightShieldedRequest++
      try {
        const res = await wallet.requestShieldedAddress(params)
        return res.address
      } finally {
        inFlightShieldedRequest--
      }
    }),
    switchChain: (params: SwitchChainParams) => wallet.switchNetwork(params),
    subscribe(listener: (state: WalletSessionState) => void) {
      listeners.add(listener)
      listener(state())
      return () => { listeners.delete(listener) }
    },
    destroy() {
      connectionAttempt++
      destroyed = true
      generation++
      unsubscribe()
      events.forEach(event => provider?.off?.(event, eventHandlers.get(event)!))
      listeners.clear()
      wallet.destroy()
      lifecycle.destroy?.()
    },
  }
}
