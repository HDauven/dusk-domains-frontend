import type { DuskConnectOptions } from '../../names/internal'
import { walletProviderChoices, type WalletConnectionStatus } from './walletStatus'
import type { DuskWalletLike } from './walletSessionTypes'

type RefreshWalletStatus = () => Promise<WalletConnectionStatus>

const networkSwitchRefreshAttempts = 8
const networkSwitchRefreshDelayMs = 250

type WalletConnectionActionArgs = {
  connectOptions?: DuskConnectOptions
  expectedChainId: string
  expectedNodeUrl?: string
  gesturePrepared?: boolean
  providerId?: string
  refreshWalletConnectionState: RefreshWalletStatus
  refreshWalletSessionState: RefreshWalletStatus
  wallet: DuskWalletLike
}

export async function performWalletConnectionAction({
  connectOptions,
  expectedChainId,
  expectedNodeUrl = '',
  gesturePrepared = false,
  providerId,
  refreshWalletConnectionState,
  refreshWalletSessionState,
  wallet,
}: WalletConnectionActionArgs) {
  // Explicit choices must reach connect in the original click, before any async discovery.
  let status = providerId ? 'disconnected' : await refreshWalletConnectionState()
  if (status === 'connected') {
    if (gesturePrepared) wallet.closePreparedPopup?.()
    return { openModal: true }
  }
  if (status !== 'wrong-network') {
    if (status === 'missing' || !wallet.connect) {
      if (gesturePrepared) wallet.closePreparedPopup?.()
      throw new Error('No wallet found. Install or enable Dusk Wallet, then try again.')
    }
    if (!providerId && (!gesturePrepared || !wallet.state.selectedProvider) && walletProviderChoices(wallet.state).length) {
      if (gesturePrepared) wallet.closePreparedPopup?.()
      return { openModal: true }
    }
    await wallet.connect(providerId ? { ...connectOptions, providerId } : connectOptions)
    status = await refreshWalletSessionState()
    // Web popups spend their user gesture on connect; keep the dialog open on "Switch network"
    // so the user's click opens the switch popup without hitting the browser popup blocker.
    if (status === 'wrong-network' && wallet.state.selectedProvider?.transport === 'web') {
      return { openModal: true }
    }
  }
  if (status === 'wrong-network') {
    if (!wallet.switchChain || (!expectedNodeUrl && !expectedChainId)) throw new Error('Switch your wallet to this app’s network, then try again.')
    await wallet.switchChain(expectedNodeUrl ? { nodeUrl: expectedNodeUrl } : { chainId: expectedChainId })
    for (let attempt = 0; attempt < networkSwitchRefreshAttempts; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, networkSwitchRefreshDelayMs))
      if (await refreshWalletSessionState() !== 'wrong-network') return { openModal: false }
    }
    throw new Error('Your wallet is still on another network. Switch networks and try again.')
  }
  return { openModal: false }
}
