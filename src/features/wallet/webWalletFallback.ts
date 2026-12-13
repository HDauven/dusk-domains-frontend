import { createWebPopupProvider, type WebPopupProviderOptions } from '@dusk/connect'

export function createWebWalletFallback({ connectUrl, ...options }: {
  connectUrl: string | null
} & Pick<WebPopupProviderOptions, 'allowLocalHttp' | 'onPopupBlocked' | 'windowRef'>) {
  if (!connectUrl) return null
  try {
    const provider = createWebPopupProvider({ ...options, connectUrl })
    return { info: provider.info, provider }
  } catch {
    return null
  }
}
