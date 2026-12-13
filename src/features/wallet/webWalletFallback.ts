import {
  createWebPopupProviderDetail,
  type DuskProviderDetail,
  type DuskWebPopupProvider,
  type PopupBlockedContext,
} from '@dusk/connect'
import { resolveWalletConnectUrl } from '@dusk/connect/popup'

export type WebWalletFallbackHandle = DuskProviderDetail & {
  activate: () => void
  destroy: () => void
}

/**
 * Create a standalone Dusk Web Wallet popup provider detail when configured.
 * `@dusk/connect@0.5.0` attaches the popup `window` `"message"` listener only while a popup
 * session is open and handles `dusk_getPublicBalance` / `dusk_estimateGas` via `DuskWallet({ nodeUrl })`,
 * so no StrictMode wrapper or custom RPC proxy is needed here.
 */
export function createWebWalletFallback(options: {
  connectUrl: string | null
  allowLocalHttp?: boolean
  onPopupBlocked?: (ctx: PopupBlockedContext) => Promise<Window | null> | Window | null
  windowRef?: Window
}): WebWalletFallbackHandle | null {
  const targetWin = options.windowRef ?? (typeof globalThis.window === 'undefined' ? undefined : globalThis.window)
  if (!options.connectUrl || !targetWin) return null

  let resolved: { connectUrl: string; walletOrigin: string }
  try {
    const rawOrigin = targetWin.location?.origin
    resolved = resolveWalletConnectUrl(options.connectUrl, {
      allowLocalHttp: Boolean(options.allowLocalHttp),
      ...(typeof rawOrigin === 'string' && rawOrigin !== 'null' ? { selfOrigin: rawOrigin } : {}),
    })
  } catch {
    return null
  }

  const detail = createWebPopupProviderDetail({
    connectUrl: resolved.connectUrl,
    allowLocalHttp: Boolean(options.allowLocalHttp),
    ...(options.onPopupBlocked ? { onPopupBlocked: options.onPopupBlocked } : {}),
    windowRef: targetWin,
  })
  const popupProvider = detail.provider as DuskWebPopupProvider

  return {
    info: detail.info,
    provider: popupProvider,
    activate: () => {},
    destroy: () => popupProvider.destroy(),
  }
}
