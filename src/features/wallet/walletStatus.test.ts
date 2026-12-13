import { describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { useWalletAutoRefresh } from './useWalletAutoRefresh'
import type { DuskWalletState } from '../../names/internal'
import {
  deriveWalletSessionModel,
  walletActionLabel,
  walletActionTitle,
  walletBlockedActionCopy,
  walletCanSign,
  walletConnectionStatus,
  walletRequiredHeading,
  walletRequiredIntro,
} from './walletStatus'

vi.mock('react', () => ({ useEffect: vi.fn() }))

function WalletPolling(props: Parameters<typeof useWalletAutoRefresh>[0]) {
  useWalletAutoRefresh(props)
}

const DEFAULT_PROVIDER = {
  icon: '',
  name: 'Dusk Wallet',
  rdns: 'network.dusk.wallet',
  transport: 'extension' as const,
  uuid: 'dusk-wallet',
}

function walletState(overrides: Partial<DuskWalletState> = {}): DuskWalletState {
  return {
    capabilities: null,
    preferredProviderMissing: false,
    providers: [DEFAULT_PROVIDER],
    ready: true,
    selectedProvider: DEFAULT_PROVIDER,
    session: { status: 'disconnected' },
    ...overrides,
  }
}

describe('wallet status', () => {
  it('treats authorized empty profiles as locked, not signing-ready', () => {
    const state = walletState({ session: { status: 'locked', network: null } })

    expect(walletConnectionStatus(state, true)).toBe('locked')
    expect(walletCanSign(state, '')).toBe(false)
    expect(deriveWalletSessionModel(state, true)).toMatchObject({
      authorized: true,
      canSign: false,
      locked: true,
      selectedAddress: '',
      status: 'locked',
    })
  })

  it('requires a visible profile before enabling signing flows', () => {
    const selectedAddress = 'dusk1account'
    const profile = { account: selectedAddress, profileId: 'primary' }
    const state = walletState({
      session: {
        status: 'connected',
        profile,
        profiles: [profile],
        network: { chainId: 'dusk:3' },
      },
    })

    expect(walletConnectionStatus(state, true, 'dusk:3')).toBe('connected')
    expect(walletCanSign(state, selectedAddress)).toBe(true)
    expect(deriveWalletSessionModel(state, true, 'dusk:3')).toMatchObject({
      authorized: true,
      canSign: true,
      expectedChainId: 'dusk:3',
      locked: false,
      selectedAddress,
      status: 'connected',
      walletChainId: 'dusk:3',
    })
  })

  it('keeps the address visible but blocks signing on the wrong network', () => {
    const selectedAddress = 'dusk1account'
    const profile = { account: selectedAddress, profileId: 'primary' }
    const state = walletState({
      session: {
        status: 'connected',
        profile,
        profiles: [profile],
        network: { chainId: 'dusk:3' },
      },
    })

    expect(walletConnectionStatus(state, true, 'dusk:0')).toBe('wrong-network')
    expect(deriveWalletSessionModel(state, true, 'dusk:0')).toMatchObject({
      authorized: true,
      canSign: false,
      expectedChainId: 'dusk:0',
      locked: false,
      selectedAddress,
      status: 'wrong-network',
      walletChainId: 'dusk:3',
    })
  })

  it('treats the default localnet node as wrong when this app uses its local proxy', () => {
    const selectedAddress = 'dusk1account'
    const profile = { account: selectedAddress, profileId: 'primary' }
    const state = walletState({
      session: {
        status: 'connected',
        profile,
        profiles: [profile],
        network: { chainId: 'dusk:0', networkName: 'Localnet', nodeUrl: 'http://127.0.0.1:8080/' },
      },
    })

    expect(walletConnectionStatus(state, true, 'dusk:0', 'http://127.0.0.1:18181/')).toBe('wrong-network')
    expect(walletConnectionStatus({
      ...state,
      session: {
        status: 'connected',
        profile,
        profiles: [profile],
        network: { chainId: 'dusk:0', networkName: 'Localnet', nodeUrl: 'http://127.0.0.1:18181/' },
      },
    }, true, 'dusk:0', 'http://127.0.0.1:18181/')).toBe('connected')
  })

  it('does not expose a stale selected address while detecting or locked', () => {
    const selectedAddress = 'dusk1previous'
    const profile = { account: selectedAddress, profileId: 'primary' }
    const state = walletState({
      session: {
        status: 'connected',
        profile,
        profiles: [profile],
        network: null,
      },
    })

    expect(deriveWalletSessionModel(state, false)).toMatchObject({
      canSign: false,
      selectedAddress: '',
      status: 'detecting',
    })
    expect(deriveWalletSessionModel({ ...state, session: { status: 'locked', network: null } }, true)).toMatchObject({
      canSign: false,
      selectedAddress: '',
      status: 'locked',
    })
  })

  it('preserves polling intervals for missing accounts, providers and normalized networks', () => {
    const interval = vi.spyOn(globalThis, 'setInterval').mockReturnValue(0 as never)
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('addEventListener', vi.fn())
    vi.stubGlobal('removeEventListener', vi.fn())
    const profile = { account: 'account', profileId: 'primary' }
    const connected = (network: { chainId: string; networkName?: string; nodeUrl?: string } | null) => ({
      session: { status: 'connected' as const, profile, profiles: [profile] as const, network },
    })
    const locked = (network: { chainId: string; networkName?: string; nodeUrl?: string } | null) => ({
      session: { status: 'locked' as const, network },
    })
    const node = (nodeUrl: string) => ({ chainId: 'dusk:0', networkName: 'Localnet', nodeUrl })
    const cases: [Partial<DuskWalletState>, number | null][] = [
      [connected({ chainId: ' DUSK:0 ' }), 10_000],
      [connected({ chainId: 'dusk:3' }), 1_000],
      [locked({ chainId: 'dusk:3' }), 10_000],
      [connected(node('HTTP://LOCALHOST:18181///?ignored#fragment')), 10_000],
      [locked(node('http://localhost:8080/')), 1_000],
      [connected(node('invalid')), 10_000],
      // A dropped authorization keeps being checked; a disconnect the user chose does not.
      [{ session: { status: 'disconnected' } }, 10_000],
      [{ session: { status: 'disconnected' }, explicitlyDisconnected: true } as Partial<DuskWalletState>, null],
      [{ providers: [], selectedProvider: null, session: { status: 'disconnected' } }, null],
    ]
    try {
      for (const [overrides, expected] of cases) {
        interval.mockClear()
        WalletPolling({
          walletState: walletState({ ...connected({ chainId: 'dusk:0' }), ...overrides }),
          walletDiscoveryReady: true,
          expectedChainId: 'dusk:0',
          expectedNodeUrl: 'http://localhost:18181/',
          refreshWalletSessionState: vi.fn(),
        })
        const cleanup = vi.mocked(useEffect).mock.lastCall![0]()
        try {
          expect(interval.mock.lastCall?.[1] ?? null).toBe(expected)
        } finally { cleanup?.() }
      }
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('uses precise wallet-required copy for setup prompts', () => {
    expect(walletRequiredHeading('missing')).toBe('Wallet required')
    expect(walletRequiredIntro('missing', 'Create your referral link.')).toBe('Install or enable Dusk Wallet to continue.')
    expect(walletRequiredHeading('detecting')).toBe('Checking wallet')
    expect(walletRequiredIntro('detecting', 'Create your referral link.')).toBe('Checking for Dusk Wallet.')
    expect(walletRequiredHeading('disconnected')).toBe('Connect wallet')
    expect(walletRequiredIntro('disconnected', 'Create your referral link.')).toBe('Connect Dusk Wallet to continue.')
    expect(walletRequiredHeading('locked')).toBe('Wallet locked')
    expect(walletRequiredIntro('locked', 'Create your referral link.')).toBe('Unlock Dusk Wallet to continue.')
    expect(walletRequiredHeading('wrong-network')).toBe('Wrong network')
    expect(walletRequiredIntro('wrong-network', 'Create your referral link.')).toBe('Switch Dusk Wallet to this app network.')
    expect(walletRequiredHeading('connected')).toBe('Ready')
    expect(walletRequiredIntro('connected', 'Create your referral link.')).toBe('Create your referral link.')
  })

  it('uses status-specific wallet action labels and titles', () => {
    expect(walletActionLabel('missing')).toBe('Connect wallet')
    expect(walletActionTitle('missing')).toBe('Open wallet connection')
    expect(walletActionLabel('disconnected')).toBe('Connect wallet')
    expect(walletActionTitle('disconnected')).toBe('Open Dusk Wallet to connect')
    expect(walletActionLabel('locked')).toBe('Unlock wallet')
    expect(walletActionTitle('locked')).toBe('Open Dusk Wallet to unlock')
    expect(walletActionLabel('wrong-network')).toBe('Switch network')
    expect(walletActionTitle('wrong-network')).toBe('Switch Dusk Wallet to this app network')
    expect(walletActionLabel('detecting')).toBe('Checking wallet')
    expect(walletActionTitle('detecting')).toBe('Checking for Dusk Wallet')
    expect(walletActionLabel('connected')).toBe('Wallet')
    expect(walletActionTitle('connected')).toBe('Open wallet connection')
  })

  it('uses unlock/install/connect copy before falling back to action-specific validation', () => {
    expect(walletBlockedActionCopy('locked', 'Connect the owner wallet before renewing this name.')).toBe(
      'Unlock Dusk Wallet to continue.',
    )
    expect(walletBlockedActionCopy('missing', 'Connect the owner wallet before renewing this name.')).toBe(
      'Install or enable Dusk Wallet to continue.',
    )
    expect(walletBlockedActionCopy('disconnected', 'Connect the owner wallet before renewing this name.')).toBe(
      'Connect Dusk Wallet to continue.',
    )
    expect(walletBlockedActionCopy('wrong-network', 'Connect the owner wallet before renewing this name.')).toBe(
      'Switch Dusk Wallet to this app network.',
    )
    expect(walletBlockedActionCopy('connected', 'Connect the owner wallet before renewing this name.')).toBe(
      'Connect the owner wallet before renewing this name.',
    )
  })
})
