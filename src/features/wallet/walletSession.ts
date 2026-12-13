import {
  type DuskWallet,
  isDuskError,
  type ConnectOptions,
  type DuskProvider,
  type DuskProfile,
  type DuskWalletState,
  type SwitchChainParams,
} from '@dusk/connect'
import { clearClaimOwner, rememberClaimOwner } from './claimOwner'

export class WalletSessionChangedError extends Error {
  constructor() {
    super('The wallet session changed. Connect your wallet and try again.')
  }
}

export type WalletSessionState = DuskWalletState & { explicitlyDisconnected: boolean; generation: number }

export function createWalletSession(wallet: DuskWallet) {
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

  const state = (): WalletSessionState => ({
    ...current,
    session: explicitlyDisconnected ? { status: 'disconnected' } : current.session,
    explicitlyDisconnected,
    generation,
  })
  const publish = () => listeners.forEach(listener => listener(state()))

  const refresh = (fresh = false): Promise<WalletSessionState> => {
    if (activeRefresh) {
      queuedRefresh ||= fresh
      return activeRefresh
    }
    activeRefresh = Promise.resolve().then(async () => {
      do {
        queuedRefresh = false
        const started = generation
        const refreshed = await wallet.refresh()
        if (started === generation && !destroyed) {
          current = refreshed
          clearClaimOwner()
          if (!explicitlyDisconnected) rememberClaimOwner(current)
          publish()
        }
      } while (queuedRefresh && !destroyed)
      return state()
    }).finally(() => { activeRefresh = null })
    return activeRefresh
  }

  const isSameProfileShieldedEnrichment = (payload: unknown): boolean => {
    if (inFlightShieldedRequest <= 0 || explicitlyDisconnected || current.session.status !== 'connected') return false
    const first = Array.isArray(payload) ? payload[0] as Partial<DuskProfile> : null
    if (!first || typeof first !== 'object') return false
    return first.account === current.session.profile.account
      && first.profileId === current.session.profile.profileId
      && typeof first.shieldedAddress === 'string'
      && first.shieldedAddress.trim().length > 0
  }

  const onProviderEvent = () => {
    generation++
    clearClaimOwner()
    current = {
      ...wallet.state,
      session: wallet.state.session.status === 'locked' ? wallet.state.session : { status: 'disconnected' },
    }
    publish()
    void refresh(true).catch(() => {})
  }
  const onProfilesChanged = (payload: unknown) => {
    if (!isSameProfileShieldedEnrichment(payload)) return onProviderEvent()
    current = wallet.state
    publish()
  }
  const handler = (event: string) => event === 'profilesChanged' ? onProfilesChanged : onProviderEvent
  const detach = () => events.forEach(event => provider?.off(event, handler(event)))

  const unsubscribe = wallet.subscribe((next) => {
    if (wallet.provider !== provider) {
      detach()
      provider = wallet.provider
      events.forEach(event => provider?.on(event, handler(event)))
      return onProviderEvent()
    }
    // Publish discovery changes immediately, but only expose profiles after session checks.
    current = { ...next, session: current.session }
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
      return await read()
    } finally {
      checkSession()
    }
  }

  return {
    get state() { return state() },
    discoverProviders: () => wallet.discoverProviders(),
    prepareGesture: ({ providerId }: { providerId?: string } = {}) => wallet.prepareProviderGesture(providerId),
    closePreparedPopup: (providerId?: string) => wallet.closePreparedPopup(providerId),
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
        const sessionChanged = isDuskError(error, 'session_changed')
        if (sessionChanged) await refresh(true).catch(() => {})
        if (attempt === connectionAttempt) explicitlyDisconnected = wasDisconnected
        clearClaimOwner()
        publish()
        if (sessionChanged) {
          if (attempt === connectionAttempt && !destroyed && current.session.status !== 'connected') {
            throw new Error('Unlock your wallet and try again.', { cause: error })
          }
          throw new WalletSessionChangedError()
        }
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
    requestShieldedAddress: () => readForSession(async () => {
      inFlightShieldedRequest++
      try {
        return (await wallet.requestShieldedAddress()).address
      } finally {
        inFlightShieldedRequest--
      }
    }),
    switchChain: (params: SwitchChainParams) => wallet.ensureChain(params),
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
      detach()
      listeners.clear()
      wallet.destroy()
    },
  }
}
