import type { DuskWalletState } from '../../names/internal'

export type WalletConnectionStatus = 'detecting' | 'missing' | 'disconnected' | 'locked' | 'wrong-network' | 'connected'

export type WalletSessionModel = {
  status: WalletConnectionStatus
  selectedAddress: string
  canSign: boolean
  expectedChainId: string
  walletChainId: string
  authorized: boolean
  providerDetected: boolean
  locked: boolean
}

export function walletChainIdOf(state: DuskWalletState): string {
  return state.session.status === 'disconnected' ? '' : normalizeChainId(state.session.network?.chainId ?? '')
}

export function walletNodeUrlOf(state: DuskWalletState): string {
  return state.session.status === 'disconnected' ? '' : normalizeWalletNodeUrl(state.session.network?.nodeUrl)
}

export function walletProfileOf(state: DuskWalletState) {
  return state.session.status === 'connected' ? state.session.profile : null
}

export function deriveWalletSessionModel(
  state: DuskWalletState,
  discoveryReady: boolean,
  expectedChainId = '',
  expectedNodeUrl = '',
): WalletSessionModel {
  const status = walletConnectionStatus(state, discoveryReady, expectedChainId, expectedNodeUrl)
  const selectedAccount = walletProfileOf(state)?.account ?? ''
  const selectedAddress = status === 'connected' || status === 'wrong-network' ? selectedAccount : ''

  return {
    status,
    selectedAddress,
    canSign: status === 'connected' && walletCanSign(state, selectedAddress),
    expectedChainId: normalizeChainId(expectedChainId),
    walletChainId: walletChainIdOf(state),
    authorized: state.session.status !== 'disconnected',
    providerDetected: walletProviderDetected(state),
    locked: status === 'locked',
  }
}

export function walletConnectionStatus(
  state: DuskWalletState,
  discoveryReady: boolean,
  expectedChainId = '',
  expectedNodeUrl = '',
): WalletConnectionStatus {
  if (!discoveryReady) return 'detecting'
  if (!walletProviderDetected(state)) return 'missing'
  if (state.session.status === 'disconnected') return 'disconnected'
  if (state.session.status === 'locked') return 'locked'
  return walletNetworkMatchesExpected(state, expectedChainId, expectedNodeUrl) ? 'connected' : 'wrong-network'
}

export {
  walletActionLabel,
  walletActionTitle,
  walletBlockedActionCopy,
  walletRequiredHeading,
  walletRequiredIntro,
  walletSetupActionCopy,
  walletSetupActionTitle,
} from './walletCopy'

export function walletCanSign(state: DuskWalletState, selectedAddress: string) {
  return Boolean(selectedAddress && state.session.status === 'connected' && state.session.profile.account === selectedAddress)
}

export function walletProviderDetected(state: DuskWalletState) {
  return Boolean(state.selectedProvider || state.providers.length > 0)
}

export function walletProviderChoices({ session, providers, selectedProvider }: DuskWalletState) {
  return session.status === 'disconnected' && (providers.length > 1 || !selectedProvider) ? providers : []
}

export function walletNetworkMatchesExpected(state: DuskWalletState, expectedChainId = '', expectedNodeUrl = '') {
  const chain = walletChainIdOf(state)
  const expectedChain = normalizeChainId(expectedChainId)
  if (chain && expectedChain && chain !== expectedChain) return false
  const currentNode = walletNodeUrlOf(state)
  const expectedNode = normalizeWalletNodeUrl(expectedNodeUrl)
  return !currentNode || !expectedNode || currentNode === expectedNode
}

export function normalizeWalletNodeUrl(value: string | null | undefined) {
  try {
    const url = new URL(value ?? '')
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/u, '')}`
  } catch {
    return ''
  }
}

function normalizeChainId(chainId: string) {
  return chainId.trim().toLowerCase()
}
