import { createWriteAccess } from './writeAccess'
import { useMemo, useState } from 'react'
import { useOperatorPause } from './useOperatorPause'
import { usePoolMarketplace } from './usePoolMarketplace'
import { DuskWallet, type PopupBlockedContext } from '@dusk/connect'
import { createWalletSession } from '../features/wallet/walletSession'
import { createWebWalletFallback } from '../features/wallet/webWalletFallback'
import { duskDomainsConnectOptions } from './appConstants'
import { createDuskNodeBlockHeightReader } from './duskNodeHeight'
import { createHealthyIndexerClient } from './indexerReadHelpers'
import {
  createDuskDomainsMarketplaceOnChainClient,
  createDuskDomainsOnChainClient,
  createDuskDomainsOnChainReadTransport,
  createDuskDomainsRuntimeConfig,
  type DuskDomainsRuntimeEnv,
} from '../names/internal'
import { canUseLiveDuskDomainsWrites, createDuskDomainsLiveApp } from './duskDomainsLiveApp'

export function useAppRuntime(env: DuskDomainsRuntimeEnv) {
  // A production build inlines import.meta.env as a new object at each use. Keying the
  // config on the env's values keeps it, and everything built from it, stable across
  // renders; keyed on identity, every render rebuilt the app and read the router again.
  const envKey = JSON.stringify(env)
  const runtimeConfig = useMemo(() => createDuskDomainsRuntimeConfig(JSON.parse(envKey) as DuskDomainsRuntimeEnv), [envKey])
  const recordSourceContractId = runtimeConfig.contracts.resolver.contractId
  // The indexer must report this site's network and contracts to be trusted.
  const indexerClient = useMemo(() => (
    runtimeConfig.indexerUrl ? createHealthyIndexerClient(runtimeConfig.indexerUrl, runtimeConfig) : null
  ), [runtimeConfig])
  const pause = useOperatorPause(indexerClient, `${runtimeConfig.chainId}:${runtimeConfig.contracts.directory.contractId}`)
  const getCurrentBlockHeight = useMemo(() => (
    createDuskNodeBlockHeightReader(runtimeConfig.nodeUrl)
  ), [runtimeConfig.nodeUrl])
  const [walletOpen, setWalletOpen] = useState(false)
  const [blockedPopup, setBlockedPopup] = useState<{ open: () => void; cancel: () => void } | null>(null)
  const { baseWallet, fallbackLifecycle } = useMemo(() => {
    const onPopupBlocked = (ctx: PopupBlockedContext) => new Promise<Window | null>((resolve) => {
      let settled = false
      const finish = (win: Window | null) => {
        if (settled) return
        settled = true
        ctx.signal.removeEventListener('abort', onAbort)
        setBlockedPopup(null)
        resolve(win)
      }
      const cancel = () => finish(null)
      const onAbort = () => finish(null)
      if (ctx.signal.aborted) {
        resolve(null)
        return
      }
      ctx.signal.addEventListener('abort', onAbort, { once: true })
      setBlockedPopup({
        open: () => {
          const win = ctx.open()
          if (win) finish(win)
        },
        cancel,
      })
    })
    const fallbackProvider = createWebWalletFallback({
      chainId: runtimeConfig.chainId,
      nodeUrl: runtimeConfig.nodeUrl,
      connectUrl: runtimeConfig.webWallet.connectUrl,
      allowLocalHttp: runtimeConfig.webWallet.allowLocalHttp,
      onPopupBlocked,
      lazyActivate: true,
    })
    return {
      baseWallet: new DuskWallet({
        autoRefresh: false,
        // Dusk Domains has no multi-provider picker UI; avoid letting a stale saved provider ID
        // block auto-selecting a single extension or the web wallet fallback after upgrades.
        rememberLastUsedProvider: false,
        ...(fallbackProvider ? { fallbackProvider } : {}),
      }),
      fallbackLifecycle: fallbackProvider
        ? { activate: fallbackProvider.activate, destroy: fallbackProvider.destroy }
        : undefined,
    }
  }, [runtimeConfig.chainId, runtimeConfig.nodeUrl, runtimeConfig.webWallet.allowLocalHttp, runtimeConfig.webWallet.connectUrl])
  const wallet = useMemo(() => createWalletSession(baseWallet, fallbackLifecycle), [baseWallet, fallbackLifecycle])
  const connectKit = useMemo(() => ({
    wallet,
    activate: wallet.activate,
    open: () => setWalletOpen(true),
    close: () => setWalletOpen(false),
    subscribe: wallet.subscribe.bind(wallet),
    destroy: wallet.destroy.bind(wallet),
  }), [wallet])
  const liveDuskDomainsApp = useMemo(() => (
    canUseLiveDuskDomainsWrites(runtimeConfig)
      ? createDuskDomainsLiveApp({ runtimeConfig, wallet: baseWallet, session: wallet, autoConnect: false }).names
      : null
  ), [runtimeConfig, baseWallet, wallet])
  const writeAccess = useMemo(() => createWriteAccess(runtimeConfig, liveDuskDomainsApp, pause), [runtimeConfig, liveDuskDomainsApp, pause])
  const onChainReadTransport = useMemo(() => (
    liveDuskDomainsApp
      ? createDuskDomainsOnChainReadTransport(liveDuskDomainsApp, runtimeConfig.contracts)
      : null
  ), [liveDuskDomainsApp, runtimeConfig.contracts])
  // The market new orders go to, read from the directory, and the markets whose orders the site still serves.
  const market = usePoolMarketplace(onChainReadTransport)
  const marketplaceContractId = market.preferred
  const configuredMarketplace = runtimeConfig.contracts.marketplace?.contractId
  const knownMarketplaces = useMemo(() => [...new Set([...market.known, ...(configuredMarketplace ? [configuredMarketplace] : [])])], [market.known, configuredMarketplace])
  const marketplaceOnChainClient = useMemo(() => {
    if (!onChainReadTransport || !runtimeConfig.contracts.marketplace) return null
    return createDuskDomainsMarketplaceOnChainClient(onChainReadTransport)
  }, [onChainReadTransport, runtimeConfig.contracts.marketplace])
  const duskDomainsOnChainClient = useMemo(() => {
    if (!onChainReadTransport) return null
    return createDuskDomainsOnChainClient({
      read: onChainReadTransport,
      currentBlockHeight: getCurrentBlockHeight,
    })
  }, [getCurrentBlockHeight, onChainReadTransport])
  return {
    writeAccess,
    pause,
    walletOpen,
    blockedPopup,
    connectKit,
    connectOptions: duskDomainsConnectOptions,
    duskDomainsOnChainClient,
    getCurrentBlockHeight,
    indexerClient,
    liveDuskDomainsApp,
    marketplaceContractId,
    knownMarketplaces,
    marketplaceOnChainClient,
    recordSourceContractId,
    runtimeConfig,
    wallet,
  }
}
