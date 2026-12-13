import type { DuskConnectOptions, DuskProfile, DuskWalletState, SwitchChainParams } from '../../names/internal'

export type DuskWalletLike = {
  state: DuskWalletState & { explicitlyDisconnected?: boolean; generation?: number }
  connect?: (options?: DuskConnectOptions) => Promise<DuskProfile[]>
  disconnect?: () => Promise<unknown>
  switchChain?: (params: SwitchChainParams) => Promise<unknown>
  refresh: () => Promise<unknown>
  discoverProviders: () => void
  prepareGesture?: (options?: { providerId?: string }) => boolean
  closePreparedPopup?: (providerId?: string) => void
}

export type DuskConnectKitLike = {
  wallet: DuskWalletLike
  close?: () => void
  open: () => void
  destroy: () => void
  subscribe: (listener: (state: DuskWalletState) => void) => () => void
}
