import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import {
  userFacingErrorMessage,
  type DuskWalletState,
} from '../../names/internal'
import type { DuskConnectKitLike } from './walletSessionTypes'

export function useWalletBootstrap({
  connectKit,
  setWalletDiscoveryReady,
  setWalletError,
  setWalletState,
}: {
  connectKit: DuskConnectKitLike
  setWalletDiscoveryReady: Dispatch<SetStateAction<boolean>>
  setWalletError: Dispatch<SetStateAction<string>>
  setWalletState: Dispatch<SetStateAction<DuskWalletState>>
}) {
  const activeKit = useRef<DuskConnectKitLike | null>(null)

  useEffect(() => {
    let mounted = true
    activeKit.current = connectKit
    const { wallet } = connectKit
    const unsubscribe = connectKit.subscribe((nextState) => {
      globalThis.queueMicrotask(() => {
        if (mounted) setWalletState(nextState)
      })
    })
    async function discover() {
      try {
        wallet.discoverProviders()
        await wallet.refresh()
      } catch (error) {
        if (mounted) setWalletError(userFacingErrorMessage(error))
      } finally {
        if (mounted) {
          setWalletState(wallet.state)
          setWalletDiscoveryReady(true)
        }
      }
    }
    void discover()

    return () => {
      mounted = false
      unsubscribe()
      activeKit.current = null
      // StrictMode immediately remounts the same kit. A replaced kit still needs cleanup.
      queueMicrotask(() => { if (activeKit.current !== connectKit) connectKit.destroy() })
    }
  }, [connectKit, setWalletDiscoveryReady, setWalletError, setWalletState])
}
