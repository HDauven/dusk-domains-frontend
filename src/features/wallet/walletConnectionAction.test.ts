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
    const connectOptions = { shieldedReceiveAddress: false }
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
  const args = { wallet: walletLike(), expectedChainId: 'dusk:0', refreshWalletConnectionState: async () => 'missing' as const, refreshWalletSessionState: vi.fn() }
  await expect(performWalletConnectionAction(args)).rejects.toThrow('No wallet found')
  const rejected = new Error('User rejected the request')
  await expect(performWalletConnectionAction({
    ...args, wallet: walletLike({ connect: async () => { throw rejected } }),
    refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: async () => 'connected',
  })).rejects.toBe(rejected)
})

it('connects an explicit provider before switching networks without discovery', async () => {
  const connect = vi.fn().mockResolvedValue([])
  const switchChain = vi.fn()
  const refreshWalletConnectionState = vi.fn()
  const result = await performWalletConnectionAction({
    connectOptions: { shieldedReceiveAddress: false },
    expectedChainId: 'dusk:2',
    providerId: 'web-1',
    refreshWalletConnectionState,
    refreshWalletSessionState: vi.fn().mockResolvedValueOnce('wrong-network').mockResolvedValueOnce('connected'),
    wallet: walletLike({ connect, switchChain }),
  })
  expect(result).toEqual({ openModal: false })
  expect(connect).toHaveBeenCalledWith({ shieldedReceiveAddress: false, providerId: 'web-1' })
  expect(connect).toHaveBeenCalledBefore(switchChain)
  expect(switchChain).toHaveBeenCalledWith({ chainId: 'dusk:2' })
  expect(refreshWalletConnectionState).not.toHaveBeenCalled()
})

const web = { icon: '', name: 'Dusk Web Wallet', rdns: 'network.dusk.web-wallet', transport: 'web', uuid: 'web-1' }
const extension = { icon: '', name: 'Dusk Wallet', rdns: 'network.dusk.wallet', transport: 'extension', uuid: 'ext-1' }

it.each([
  { gesturePrepared: false, providers: [extension, web], selectedProvider: web, openModal: true },
  { gesturePrepared: true, providers: [extension, web], selectedProvider: web, openModal: false },
  { gesturePrepared: true, providers: [extension], selectedProvider: null, openModal: true },
])('only completes a prepared gesture if the provider is still selected ($openModal)', async ({
  gesturePrepared, providers, selectedProvider, openModal,
}) => {
  const connect = vi.fn().mockResolvedValue([])
  const result = await performWalletConnectionAction({
    wallet: walletLike({ connect, state: { ...walletLike().state, providers, selectedProvider } }),
    expectedChainId: 'dusk:2',
    gesturePrepared,
    refreshWalletConnectionState: async () => 'disconnected',
    refreshWalletSessionState: async () => 'connected',
  })
  expect(result).toEqual({ openModal })
  expect(connect).toHaveBeenCalledTimes(openModal ? 0 : 1)
})

it('leaves the wallet dialog open for a fresh gesture when a web popup connects on the wrong network', async () => {
  const connect = vi.fn().mockResolvedValue([])
  const switchChain = vi.fn()
  const wallet = walletLike({
    connect,
    switchChain,
    state: { ...walletLike().state, providers: [web], selectedProvider: web },
  })
  const first = await performWalletConnectionAction({
    expectedChainId: 'dusk:3',
    providerId: web.uuid,
    refreshWalletConnectionState: vi.fn(),
    refreshWalletSessionState: async () => 'wrong-network',
    wallet,
  })
  expect(first).toEqual({ openModal: true })
  expect(connect).toHaveBeenCalledOnce()
  expect(switchChain).not.toHaveBeenCalled()

  // Clicking "Switch network" runs from a fresh click with status already wrong-network.
  const second = await performWalletConnectionAction({
    expectedChainId: 'dusk:3',
    gesturePrepared: true,
    refreshWalletConnectionState: async () => 'wrong-network',
    refreshWalletSessionState: async () => 'connected',
    wallet,
  })
  expect(second).toEqual({ openModal: false })
  expect(switchChain).toHaveBeenCalledWith({ chainId: 'dusk:3' })
})
