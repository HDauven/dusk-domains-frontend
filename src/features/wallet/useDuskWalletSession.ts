import { useCallback, useRef, useState } from 'react'
import {
  type DuskConnectOptions,
  userFacingErrorMessage,
} from '../../names/internal'
import { useWalletAutoRefresh } from './useWalletAutoRefresh'
import { useWalletBootstrap } from './useWalletBootstrap'
import { useWalletErrorListeners } from './useWalletErrorListeners'
import { performWalletConnectionAction } from './walletConnectionAction'
import { walletConnectionStatus, walletProviderChoices } from './walletStatus'
import type { DuskConnectKitLike, DuskWalletLike } from './walletSessionTypes'

export function useDuskWalletSession(
  connectKit: DuskConnectKitLike,
  connectOptions?: DuskConnectOptions,
  expectedChainId = '',
  expectedNodeUrl = '',
) {
  const wallet = connectKit.wallet
  const [walletState, setWalletState] = useState<DuskWalletLike['state']>(() => wallet.state)
  const busy = useRef(false)
  const [walletBusy, setWalletBusy] = useState(false)
  const [walletError, setWalletError] = useState('')
  const [walletDiscoveryReady, setWalletDiscoveryReady] = useState(false)
  const [walletDiscoveryRefreshing, setWalletDiscoveryRefreshing] = useState(false)

  const refreshWalletSessionState = useCallback(async () => {
    try {
      await wallet.refresh()
    } finally {
      setWalletState(wallet.state)
      setWalletDiscoveryReady(true)
    }

    return walletConnectionStatus(wallet.state, true, expectedChainId, expectedNodeUrl)
  }, [expectedChainId, expectedNodeUrl, wallet])

  const refreshWalletConnectionState = useCallback(async (timeoutMs = 400) => {
    try {
      await wallet.ready()
      await wallet.discoverProviders({ timeoutMs })
    } finally {
      await refreshWalletSessionState()
    }

    return walletConnectionStatus(wallet.state, true, expectedChainId, expectedNodeUrl)
  }, [expectedChainId, expectedNodeUrl, refreshWalletSessionState, wallet])

  useWalletBootstrap({
    connectKit,
    setWalletDiscoveryReady,
    setWalletError,
    setWalletState,
    wallet,
  })

  useWalletErrorListeners({
    refreshWalletSessionState,
    setWalletDiscoveryReady,
    setWalletError,
    setWalletState,
    wallet,
  })

  useWalletAutoRefresh({
    expectedChainId,
    expectedNodeUrl,
    refreshWalletSessionState,
    walletDiscoveryReady,
    walletState,
  })

  const runWalletConnectionAction = useCallback(async (options: {
    gesturePrepared?: boolean
    providerId?: string
  } = {}) => {
    busy.current = true
    setWalletBusy(true)
    setWalletError('')
    connectKit.open()
    let openModal = true
    try {
      const result = await performWalletConnectionAction({
        connectOptions,
        expectedChainId,
        expectedNodeUrl,
        gesturePrepared: options.gesturePrepared,
        providerId: options.providerId,
        refreshWalletConnectionState,
        refreshWalletSessionState,
        wallet,
      })
      openModal = result.openModal
    } catch (error) {
      openModal = true
      setWalletError(userFacingErrorMessage(error))
    } finally {
      busy.current = false
      setWalletBusy(false)
      if (!openModal) connectKit.close?.()
    }
  }, [connectKit, connectOptions, expectedChainId, expectedNodeUrl, refreshWalletConnectionState, refreshWalletSessionState, wallet])

  const handleOpenWalletConnection = useCallback(async () => {
    if (busy.current) return
    const currentStatus = walletConnectionStatus(wallet.state, walletDiscoveryReady, expectedChainId, expectedNodeUrl)
    if (
      walletDiscoveryReady
      && currentStatus !== 'connected'
      && currentStatus !== 'missing'
      && walletProviderChoices(wallet.state).length > 0
    ) {
      setWalletError('')
      connectKit.open()
      return
    }
    const gesturePrepared = walletDiscoveryReady && currentStatus !== 'connected' && currentStatus !== 'missing'
      ? Boolean(wallet.prepareGesture?.())
      : false
    await runWalletConnectionAction({ gesturePrepared })
  }, [connectKit, expectedChainId, expectedNodeUrl, runWalletConnectionAction, wallet, walletDiscoveryReady])

  const handleSelectWalletProvider = useCallback(async (providerId: string) => {
    if (busy.current) return
    // Synchronous inside the click handler so Safari/iOS/Firefox preserve transient user activation.
    const gesturePrepared = Boolean(wallet.prepareGesture?.({ providerId }))
    await runWalletConnectionAction({ gesturePrepared, providerId })
  }, [runWalletConnectionAction, wallet])

  const handleDisconnectWallet = useCallback(async () => {
    if (busy.current || !wallet.disconnect) return
    wallet.prepareGesture?.()
    busy.current = true
    setWalletBusy(true)
    setWalletError('')
    let disconnected = false
    try {
      await wallet.disconnect()
      disconnected = true
    } catch (error) {
      setWalletError(userFacingErrorMessage(error, 'Could not disconnect. Try again.'))
    } finally {
      busy.current = false
      setWalletBusy(false)
      if (disconnected) connectKit.close?.()
    }
  }, [connectKit, wallet])

  const handleRefreshWalletProviders = useCallback(async () => {
    setWalletDiscoveryRefreshing(true)
    setWalletError('')
    try {
      await refreshWalletConnectionState(1500)
    } catch (error) {
      setWalletError(userFacingErrorMessage(error))
      setWalletState(wallet.state)
      setWalletDiscoveryReady(true)
    } finally {
      setWalletDiscoveryRefreshing(false)
    }
  }, [refreshWalletConnectionState, wallet])

  return {
    walletBusy,
    handleDisconnectWallet,
    handleOpenWalletConnection,
    handleRefreshWalletProviders,
    handleSelectWalletProvider,
    refreshWalletConnectionState,
    refreshWalletSessionState,
    setWalletError,
    walletDiscoveryReady,
    walletDiscoveryRefreshing,
    walletError,
    walletState,
  }
}
