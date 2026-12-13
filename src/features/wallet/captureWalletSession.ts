import type { DuskWalletLike } from './walletSessionTypes'

// Capture values from the immutable wallet snapshot. Generation also detects A → B → A.
export function captureWalletSession(wallet: Pick<DuskWalletLike, 'state'>, includeGeneration = true) {
  const { session, selectedProvider, generation } = wallet.state
  if (session.status !== 'connected' || !session.profile.account) return () => false
  const { account, profileId } = session.profile
  const providerId = selectedProvider?.uuid
  const chainId = session.network?.chainId
  return () => {
    const state = wallet.state
    return state.session.status === 'connected'
      && !state.explicitlyDisconnected
      && state.session.profile.account === account
      && state.session.profile.profileId === profileId
      && state.selectedProvider?.uuid === providerId
      && state.session.network?.chainId === chainId
      && (!includeGeneration || state.generation === generation)
  }
}
