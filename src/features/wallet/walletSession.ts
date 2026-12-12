import { DuskWallet, isWebPopupProvider, type ConnectOptions, type DuskProvider, type DuskWalletState, type PrepareFromGestureOptions, type RequestShieldedAddressParams, type SwitchChainParams } from '@dusk/connect'
import { WalletSessionChangedError } from './sessionWriteWallet'
import { clearClaimOwner, rememberClaimOwner } from './claimOwner'

export type WalletSessionState = DuskWalletState & { explicitlyDisconnected: boolean; generation: number }

const connectErrorReason = (error: unknown) =>
  (error as { data?: { reason?: unknown } } | null)?.data?.reason
const isConnectSessionChanged = (error: unknown) => connectErrorReason(error) === 'session_changed'
const isConnectRefreshRace = (error: unknown) => {
  const reason = connectErrorReason(error)
  return reason === 'session_changed' || reason === 'network_changed'
}

// Only current refreshes publish connected profiles. Provider events invalidate
// the snapshot immediately, independently of responses still in flight.
const MAX_REFRESH_RACE_RETRIES = 8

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

  const state = (): WalletSessionState => {
    return explicitlyDisconnected || !current.authorized
      ? { ...current, explicitlyDisconnected, generation, authorized: false, profiles: [], accounts: [], selectedProfile: null, selectedAddress: null }
      : { ...current, explicitlyDisconnected, generation }
  }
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
          if (!isConnectRefreshRace(error) || raceRetries >= MAX_REFRESH_RACE_RETRIES) throw error
          raceRetries++
          if (!destroyed) queuedRefresh = true
        }
      } while (queuedRefresh && !destroyed)
      return state()
    }).finally(() => { activeRefresh = null })
    return activeRefresh
  }
  const isSameProfileShieldedEnrichment = (payload: unknown): payload is DuskWalletState['profiles'] => {
    if (inFlightShieldedRequest <= 0 || explicitlyDisconnected || !current.authorized || !current.selectedProfile) return false
    if (!Array.isArray(payload) || payload.length === 0) return false
    const first = payload[0] as { account?: unknown; profileId?: unknown; shieldedAddress?: unknown } | null
    if (!first || typeof first !== 'object') return false
    return first.account === current.selectedProfile.account
      && first.profileId === current.selectedProfile.profileId
      && typeof first.shieldedAddress === 'string'
      && first.shieldedAddress.trim().length > 0
  }
  const eventHandlers = new Map<(typeof events)[number], (payload?: unknown) => void>()
  const onProviderEvent = (event?: (typeof events)[number], payload?: unknown) => {
    if (event === 'profilesChanged' && isSameProfileShieldedEnrichment(payload)) {
      current = {
        ...current,
        profiles: payload,
        accounts: payload.map(profile => profile.account),
        selectedProfile: payload[0] ?? current.selectedProfile,
        selectedAddress: payload[0]?.account ?? current.selectedAddress,
      }
      publish()
      return
    }
    generation++
    clearClaimOwner()
    // Events can revoke a session immediately; only a completed read can restore it.
    current = { ...wallet.state, profiles: [], accounts: [], selectedProfile: null, selectedAddress: null }
    publish()
    void refresh(true).catch(() => {})
  }
  for (const event of events) {
    eventHandlers.set(event, (payload?: unknown) => onProviderEvent(event, payload))
  }
  const unsubscribe = wallet.subscribe(() => {
    const providerChanged = wallet.provider !== provider
    if (providerChanged) {
      events.forEach(event => provider?.off?.(event, eventHandlers.get(event)!))
      provider = wallet.provider
      events.forEach(event => provider?.on?.(event, eventHandlers.get(event)!))
      onProviderEvent()
    }
    const becameAuthorizedSilently = !providerChanged && Boolean(provider) && !explicitlyDisconnected && !current.authorized && wallet.state.authorized
    const { installed, availableProviders, providerId, providerInfo, preferredProviderMissing } = wallet.state
    current = { ...current, installed, availableProviders, providerId, providerInfo, preferredProviderMissing }
    publish()
    if (becameAuthorizedSilently) {
      void refresh(true).catch(() => {})
    }
  })
  const readForSession = async <T>(read: () => Promise<T>) => {
    const started = generation
    const startedProvider = wallet.provider
    const account = current.selectedProfile?.account
    const profileId = current.selectedProfile?.profileId
    const chainId = current.chainId
    if (explicitlyDisconnected) throw new Error('Connect your wallet and try again.')
    const checkSession = () => {
      if (started !== generation || startedProvider !== wallet.provider || explicitlyDisconnected || destroyed
        || current.selectedProfile?.account !== account || current.selectedProfile?.profileId !== profileId || current.chainId !== chainId) {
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
    ready: () => wallet.ready(),
    discoverProviders: (options?: { timeoutMs?: number }) => wallet.discoverProviders(options),
    async selectProvider(providerId: string) {
      const nextState = await wallet.selectProvider(providerId)
      if (!destroyed && wallet.state.providerId === nextState.providerId) {
        current = nextState
        publish()
      }
      return state()
    },
    prepareGesture: (options?: PrepareFromGestureOptions & { providerId?: string | null }) => {
      const { providerId, ...prepOpts } = options ?? {}
      if (typeof wallet.prepareProviderGesture === 'function') {
        return wallet.prepareProviderGesture(providerId, prepOpts)
      }
      return isWebPopupProvider(wallet.provider) ? wallet.provider.prepareFromGesture(prepOpts) : false
    },
    refresh: () => refresh(),
    async connect(options?: ConnectOptions) {
      const attempt = ++connectionAttempt
      const wasDisconnected = explicitlyDisconnected
      const connectingProvider = wallet.provider
      generation++
      clearClaimOwner()
      current = { ...current, profiles: [], accounts: [], selectedProfile: null, selectedAddress: null }
      publish()
      try {
        const approved = await wallet.connect(options)
        await refresh(true)
        if (attempt !== connectionAttempt || wallet.provider !== connectingProvider || destroyed) throw new WalletSessionChangedError()
        if (!current.authorized || !current.selectedProfile) throw new Error('Unlock your wallet and try again.')
        if (!approved.some(profile => profile.account === current.selectedProfile?.account && profile.profileId === current.selectedProfile?.profileId)) {
          throw new WalletSessionChangedError()
        }
        explicitlyDisconnected = false
        rememberClaimOwner(current)
        publish()
      } catch (error) {
        if (isConnectSessionChanged(error)) {
          await refresh(true).catch(() => {})
          if (attempt === connectionAttempt) explicitlyDisconnected = wasDisconnected
          clearClaimOwner()
          publish()
          if (attempt === connectionAttempt && wallet.provider === connectingProvider && !destroyed && (!current.authorized || !current.selectedProfile)) {
            throw new Error('Unlock your wallet and try again.', { cause: error })
          }
          throw new WalletSessionChangedError()
        }
        if (attempt === connectionAttempt) explicitlyDisconnected = wasDisconnected
        clearClaimOwner()
        publish()
        throw error
      }
      return state().profiles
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
        return await wallet.requestShieldedAddress(params)
      } finally {
        inFlightShieldedRequest--
      }
    }),
    switchChain: (params: SwitchChainParams) => wallet.switchChain(params),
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
