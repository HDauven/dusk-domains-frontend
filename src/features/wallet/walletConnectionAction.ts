import type { DuskConnectOptions } from '../../names/internal'
import { walletProviderChoices, type WalletConnectionStatus } from './walletStatus'
import type { DuskWalletLike } from './walletSessionTypes'

type RefreshWalletStatus = () => Promise<unknown>

const networkSwitchRefreshAttempts = 8
const networkSwitchRefreshDelayMs = 250

export type WalletConnectionActionArgs = {
  connectOptions?: DuskConnectOptions
  expectedChainId: string
  expectedNodeUrl?: string
  gesturePrepared?: boolean
  providerId?: string
  refreshWalletConnectionState: RefreshWalletStatus
  refreshWalletSessionState: RefreshWalletStatus
  wallet: DuskWalletLike
}

async function connectAndEnsureExpectedNetwork({
  connectOptions,
  expectedChainId,
  expectedNodeUrl,
  refreshWalletSessionState,
  wallet,
}: {
  connectOptions?: DuskConnectOptions
  expectedChainId: string
  expectedNodeUrl: string
  refreshWalletSessionState: RefreshWalletStatus
  wallet: DuskWalletLike
}) {
  if (!wallet.connect) throw new Error('No wallet found. Install or enable Dusk Wallet, then try again.')
  await wallet.connect(connectOptions)
  const connected = walletStatusFromUnknown(await refreshWalletSessionState())
  if (connected === 'wrong-network') {
    if (!wallet.switchChain) throw new Error('Switch your wallet to this app’s network, then try again.')
    await wallet.switchChain(expectedNodeUrl ? { nodeUrl: expectedNodeUrl } : { chainId: expectedChainId })
    if (await waitForExpectedWalletNetwork(refreshWalletSessionState) === 'wrong-network') {
      throw new Error('Your wallet is still on another network. Switch networks and try again.')
    }
  }
  return { openModal: false }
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
  if (providerId) {
    if (wallet.selectProvider) {
      await wallet.selectProvider(providerId)
    }
    return connectAndEnsureExpectedNetwork({
      connectOptions,
      expectedChainId,
      expectedNodeUrl,
      refreshWalletSessionState,
      wallet,
    })
  }

  const status = walletStatusFromUnknown(await refreshWalletConnectionState())

  if (status === 'wrong-network' && (expectedNodeUrl || expectedChainId) && wallet.switchChain) {
    await wallet.switchChain(expectedNodeUrl ? { nodeUrl: expectedNodeUrl } : { chainId: expectedChainId })
    if (await waitForExpectedWalletNetwork(refreshWalletSessionState) === 'wrong-network') throw new Error('Your wallet is still on another network. Switch networks and try again.')
    return { openModal: false }
  }

  if (status === 'wrong-network') throw new Error('Switch your wallet to this app’s network, then try again.')
  if (status === 'connected') return { openModal: true }
  if (status === 'missing' || !wallet.connect) throw new Error('No wallet found. Install or enable Dusk Wallet, then try again.')
  if ((!gesturePrepared || !wallet.state.providerId) && walletProviderChoices(wallet.state).length > 0) {
    return { openModal: true }
  }
  return connectAndEnsureExpectedNetwork({
    connectOptions,
    expectedChainId,
    expectedNodeUrl,
    refreshWalletSessionState,
    wallet,
  })
}

async function waitForExpectedWalletNetwork(refreshWalletSessionState: RefreshWalletStatus) {
  let lastStatus: WalletConnectionStatus | null = null

  for (let attempt = 0; attempt < networkSwitchRefreshAttempts; attempt += 1) {
    lastStatus = walletStatusFromUnknown(await refreshWalletSessionState())
    if (lastStatus && lastStatus !== 'wrong-network') return lastStatus
    if (attempt < networkSwitchRefreshAttempts - 1) {
      await delay(networkSwitchRefreshDelayMs)
    }
  }

  return lastStatus
}

function delay(ms: number) {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms)
  })
}

function walletStatusFromUnknown(value: unknown): WalletConnectionStatus | null {
  return typeof value === 'string' && walletStatuses.has(value as WalletConnectionStatus)
    ? value as WalletConnectionStatus
    : null
}

const walletStatuses = new Set<WalletConnectionStatus>([
  'detecting',
  'missing',
  'disconnected',
  'locked',
  'wrong-network',
  'connected',
])
