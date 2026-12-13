import { afterEach, describe, expect, it, vi } from 'vitest'

import { performWalletConnectionAction } from './walletConnectionAction'

afterEach(() => {
  vi.useRealTimers()
})

describe('wallet connection action', () => {
  it('requests the expected chain when the connected wallet is on the wrong network', async () => {
    const switchChain = vi.fn().mockResolvedValue(null)
    const refreshWalletSessionState = vi.fn().mockResolvedValue('connected')

    const result = await performWalletConnectionAction({
      expectedChainId: 'dusk:2',
      refreshWalletConnectionState: vi.fn().mockResolvedValue('wrong-network'),
      refreshWalletSessionState,
      wallet: walletLike({ switchChain }),
    })

    expect(result).toEqual({ openModal: false })
    expect(switchChain).toHaveBeenCalledWith({ chainId: 'dusk:2' })
    expect(refreshWalletSessionState).toHaveBeenCalledOnce()
  })

  it('waits for wallet state to converge after an approved network switch', async () => {
    vi.useFakeTimers()
    const switchChain = vi.fn().mockResolvedValue(null)
    const refreshWalletSessionState = vi.fn()
      .mockResolvedValueOnce('wrong-network')
      .mockResolvedValueOnce('wrong-network')
      .mockResolvedValueOnce('connected')

    const resultPromise = performWalletConnectionAction({
      expectedChainId: 'dusk:2',
      refreshWalletConnectionState: vi.fn().mockResolvedValue('wrong-network'),
      refreshWalletSessionState,
      wallet: walletLike({ switchChain }),
    })

    await vi.runAllTimersAsync()
    await expect(resultPromise).resolves.toEqual({ openModal: false })
    expect(switchChain).toHaveBeenCalledWith({ chainId: 'dusk:2' })
    expect(refreshWalletSessionState).toHaveBeenCalledTimes(3)
  })

  it('uses the configured custom node instead of the default localnet preset', async () => {
    const switchChain = vi.fn().mockResolvedValue(null)

    await performWalletConnectionAction({
      expectedChainId: 'dusk:0',
      expectedNodeUrl: 'http://127.0.0.1:18181/',
      refreshWalletConnectionState: vi.fn().mockResolvedValue('wrong-network'),
      refreshWalletSessionState: vi.fn().mockResolvedValue('connected'),
      wallet: walletLike({ switchChain }),
    })

    expect(switchChain).toHaveBeenCalledWith({ nodeUrl: 'http://127.0.0.1:18181/' })
    expect(switchChain).not.toHaveBeenCalledWith({ chainId: 'dusk:0' })
  })

  it('explains a wrong network when the wallet cannot switch directly', async () => {
    await expect(performWalletConnectionAction({
      expectedChainId: 'dusk:2',
      refreshWalletConnectionState: vi.fn().mockResolvedValue('wrong-network'),
      refreshWalletSessionState: vi.fn(),
      wallet: walletLike(),
    })).rejects.toThrow('Switch your wallet to this app’s network')
  })

  it('continues to unlock an authorized locked wallet directly', async () => {
    const connectOptions = { reason: 'Manage public .dusk domains.' }
    const connect = vi.fn().mockResolvedValue([{ profileId: 'primary', account: 'dusk1account' }])
    const refreshWalletSessionState = vi.fn().mockResolvedValue('connected')

    const result = await performWalletConnectionAction({
      connectOptions,
      expectedChainId: 'dusk:2',
      refreshWalletConnectionState: vi.fn().mockResolvedValue('locked'),
      refreshWalletSessionState,
      wallet: walletLike({ connect }),
    })

    expect(result).toEqual({ openModal: false })
    expect(connect).toHaveBeenCalledWith(connectOptions)
    expect(refreshWalletSessionState).toHaveBeenCalledOnce()
  })
})

function walletLike(overrides = {}) {
  return {
    state: {
      capabilities: null,
      preferredProviderMissing: false,
      providers: [],
      ready: true,
      selectedProvider: null,
      session: { status: 'disconnected' as const },
    },
    discoverProviders: vi.fn(),
    ready: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  }
}

it('connects a discovered wallet directly without leaving the modal open', async () => {
  const connect = vi.fn().mockResolvedValue([])
  expect(await performWalletConnectionAction({ wallet: walletLike({ connect }), expectedChainId: 'dusk:0', refreshWalletConnectionState: async () => 'disconnected', refreshWalletSessionState: async () => 'connected' })).toEqual({ openModal: false })
  expect(connect).toHaveBeenCalledOnce()
})
it('explains a missing wallet and preserves a rejected connection', async () => {
  const args = { wallet: walletLike(), expectedChainId: 'dusk:0', refreshWalletConnectionState: async () => 'missing', refreshWalletSessionState: vi.fn() }
  await expect(performWalletConnectionAction(args)).rejects.toThrow('No wallet found')
  const rejected = new Error('User rejected the request')
  await expect(performWalletConnectionAction({ ...args, wallet: walletLike({ connect: async () => { throw rejected } }), refreshWalletConnectionState: async () => 'disconnected' })).rejects.toBe(rejected)
})

it('does not accept a refreshed old profile after rejected approval', async () => {
  await expect(performWalletConnectionAction({
    wallet: walletLike({ connect: async () => { throw new Error('User rejected') } }),
    expectedChainId: 'dusk:0', refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: async () => 'connected',
  })).rejects.toThrow('User rejected')
})

it('connects an explicit providerId directly and switches chain if needed without re-running discovery', async () => {
  const order: string[] = []
  const refreshWalletConnectionState = vi.fn(async () => {
    order.push('discover')
    return 'disconnected'
  })
  const connect = vi.fn(async (opts?: { providerId?: string; reason?: string }) => {
    order.push(`connect:${opts?.providerId ?? ''}`)
    return [{ profileId: 'primary', account: 'dusk1account' }]
  })
  const switchChain = vi.fn(async () => { order.push('switchChain') })
  const refreshWalletSessionState = vi.fn()
    .mockResolvedValueOnce('wrong-network')
    .mockResolvedValueOnce('connected')

  const result = await performWalletConnectionAction({
    connectOptions: { reason: 'Manage public .dusk domains.' },
    expectedChainId: 'dusk:2',
    providerId: 'web-1',
    refreshWalletConnectionState,
    refreshWalletSessionState,
    wallet: walletLike({ connect, switchChain }),
  })

  expect(result).toEqual({ openModal: false })
  expect(order).toEqual(['connect:web-1', 'switchChain'])
  expect(connect).toHaveBeenCalledWith({ reason: 'Manage public .dusk domains.', providerId: 'web-1' })
  expect(refreshWalletConnectionState).not.toHaveBeenCalled()
})

it('keeps the modal open for user selection when multiple providers are discovered without a prepared gesture', async () => {
  const connect = vi.fn()
  const wallet = walletLike({
    connect,
    state: {
      ...walletLike().state,
      providers: [
        { icon: '', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', transport: 'extension' as const, uuid: 'ext-1' },
        { icon: '', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', transport: 'web' as const, uuid: 'web-1' },
      ],
      selectedProvider: null,
    },
  })

  const result = await performWalletConnectionAction({
    expectedChainId: 'dusk:2',
    refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: vi.fn(),
    wallet,
  })

  expect(result).toEqual({ openModal: true })
  expect(connect).not.toHaveBeenCalled()
})

it('completes a prepared single-provider gesture instead of orphaning it if a late provider joins during discovery', async () => {
  const connect = vi.fn(async () => [{ profileId: 'primary', account: 'dusk1account' }])
  const webInfo = { icon: '', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', transport: 'web' as const, uuid: 'web-1' }
  const wallet = walletLike({
    connect,
    state: {
      ...walletLike().state,
      providers: [
        { icon: '', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', transport: 'extension' as const, uuid: 'ext-1' },
        webInfo,
      ],
      selectedProvider: webInfo,
    },
  })

  const result = await performWalletConnectionAction({
    expectedChainId: 'dusk:2',
    gesturePrepared: true,
    refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: async () => 'connected',
    wallet,
  })

  expect(result).toEqual({ openModal: false })
  expect(connect).toHaveBeenCalledOnce()
})

it('still opens the chooser when gesturePrepared is true but no provider is selected', async () => {
  const connect = vi.fn()
  const wallet = walletLike({
    connect,
    state: {
      ...walletLike().state,
      providers: [
        { icon: '', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', transport: 'extension' as const, uuid: 'ext-1' },
      ],
      selectedProvider: null,
    },
  })

  const result = await performWalletConnectionAction({
    expectedChainId: 'dusk:2',
    gesturePrepared: true,
    refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: vi.fn(),
    wallet,
  })

  expect(result).toEqual({ openModal: true })
  expect(connect).not.toHaveBeenCalled()
})
