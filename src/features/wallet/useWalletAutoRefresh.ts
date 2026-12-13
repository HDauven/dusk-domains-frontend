import { useEffect } from 'react'
import type { DuskWalletState } from '../../names/internal'
import { walletChainIdOf, walletNetworkMatchesExpected, walletProfileOf, walletProviderDetected } from './walletStatus'

export function useWalletAutoRefresh({
  expectedChainId,
  expectedNodeUrl,
  refreshWalletSessionState,
  walletDiscoveryReady,
  walletState,
}: {
  expectedChainId?: string
  expectedNodeUrl?: string
  refreshWalletSessionState: () => Promise<unknown>
  walletDiscoveryReady: boolean
  walletState: DuskWalletState
}) {
  const providerDetected = walletProviderDetected(walletState)
  const selectedAccount = walletProfileOf(walletState)?.account ?? ''
  const walletChainId = walletChainIdOf(walletState)
  const wrongNetwork = !walletNetworkMatchesExpected(walletState, selectedAccount ? expectedChainId : '', expectedNodeUrl)
  const explicitlyDisconnected = Boolean((walletState as { explicitlyDisconnected?: boolean }).explicitlyDisconnected)

  useEffect(() => {
    if (!walletDiscoveryReady || !providerDetected || explicitlyDisconnected) return
    const intervalMs = wrongNetwork ? 1_000 : 10_000

    let cancelled = false
    const refresh = async () => {
      if (cancelled) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      try {
        await refreshWalletSessionState()
      } catch {
        // The next explicit wallet action will surface the provider error.
      }
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const handleFocus = () => {
      void refresh()
    }

    const intervalId = globalThis.setInterval(() => {
      void refresh()
    }, intervalMs)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    globalThis.addEventListener('focus', handleFocus)

    return () => {
      cancelled = true
      globalThis.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      globalThis.removeEventListener('focus', handleFocus)
    }
  }, [
    expectedChainId,
    expectedNodeUrl,
    explicitlyDisconnected,
    providerDetected,
    refreshWalletSessionState,
    wrongNetwork,
    walletDiscoveryReady,
    walletState.session.status,
    walletState.providers.length,
    walletChainId,
    walletState.selectedProvider?.uuid,
    selectedAccount,
  ])
}
