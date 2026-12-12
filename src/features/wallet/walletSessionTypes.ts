import type { DuskConnectOptions, DuskProfile, DuskWalletState, SwitchChainParams } from '../../names/internal'

export type DuskWalletLike = {
  state: DuskWalletState & { explicitlyDisconnected?: boolean; generation?: number }
  connect?: (options?: DuskConnectOptions) => Promise<DuskProfile[]>
  disconnect?: () => Promise<unknown>
  requestShieldedAddress?: (params?: { account?: string; reason?: string; label?: string }) => Promise<string>
  switchChain?: (params: SwitchChainParams) => Promise<unknown>
  ready: () => Promise<unknown>
  refresh: () => Promise<unknown>
  discoverProviders: (options?: { timeoutMs?: number }) => Promise<unknown>
  selectProvider?: (providerId: string) => Promise<unknown>
  prepareGesture?: (options?: { keepOpenForFlow?: boolean; providerId?: string | null }) => boolean
}

export type DuskConnectKitLike = {
  wallet: DuskWalletLike
  activate?: () => void
  close?: () => void
  open: () => void
  destroy: () => void
  subscribe: (listener: (state: DuskWalletState) => void) => () => void
}
