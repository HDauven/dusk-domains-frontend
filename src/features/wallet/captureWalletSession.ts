import type { DuskWalletLike } from './walletSessionTypes'

// Capture values from the immutable wallet snapshot. Generation also detects A → B → A.
export function captureWalletSession(wallet: Pick<DuskWalletLike, 'state'>, includeGeneration = true) {
  const { session, selectedProvider, generation } = wallet.state
  const account = session.status === 'connected' ? session.profile.account : undefined
  const profileId = session.status === 'connected' ? session.profile.profileId : undefined
  const chainId = session.status === 'disconnected' ? null : session.network?.chainId ?? null
  const providerId = selectedProvider?.uuid ?? null
  return () => {
    const state = wallet.state
    const nextAccount = state.session.status === 'connected' ? state.session.profile.account : undefined
    const nextProfileId = state.session.status === 'connected' ? state.session.profile.profileId : undefined
    const nextChainId = state.session.status === 'disconnected' ? null : state.session.network?.chainId ?? null
    return Boolean(
      account
      && state.session.status === 'connected'
      && !state.explicitlyDisconnected
      && nextAccount === account
      && nextProfileId === profileId
      && (state.selectedProvider?.uuid ?? null) === providerId
      && nextChainId === chainId
      && (!includeGeneration || state.generation === generation),
    )
  }
}
