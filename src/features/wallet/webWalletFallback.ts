import { createWebPopupProviderDetail, type DuskWebPopupProviderDetail, type WebPopupProviderOptions } from '@dusk/connect'

export function createWebWalletFallback({ connectUrl, ...options }: {
  connectUrl: string | null
} & Pick<WebPopupProviderOptions, 'allowLocalHttp' | 'onPopupBlocked' | 'windowRef'>): DuskWebPopupProviderDetail | null {
  if (!connectUrl) return null
  try {
    return createWebPopupProviderDetail({ ...options, connectUrl })
  } catch {
    return null
  }
}
