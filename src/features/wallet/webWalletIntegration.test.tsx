// @vitest-environment happy-dom
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  DUSK_ANNOUNCE_PROVIDER_EVENT, DUSK_REQUEST_PROVIDER_EVENT, DUSK_SELECTED_PROVIDER_STORAGE_KEY,
  DEFAULT_WEB_WALLET_RDNS, DuskError, createDuskWallet, type DuskProvider, type DuskWalletState,
} from '@dusk/connect'
import { POPUP_PROTOCOL_ID, POPUP_PROTOCOL_VERSION } from '@dusk/connect/popup'
import { afterEach, expect, it, vi } from 'vitest'
import { AppShell } from '../../app/AppShell'
import * as runtime from '../../app/useAppRuntime'
import { useDuskDomainsAppModel } from '../../app/useDuskDomainsAppModel'
import { useDuskDomainWriter } from '../../app/useDuskDomainWriter'
import { userFacingTxMessage } from '../../components/status/txStatus'
import { WalletDialog } from '../../components/wallet/WalletDialog'
import { createDuskDomainsRuntimeConfig } from '../../names/config'
import { POPUP_BLOCKED_CANCELLED_MESSAGE, POPUP_CLOSED_EARLY_MESSAGE } from '../../names/ui/errors'

const connectUrl = 'https://apps.testnet.dusk.network/wallet/connect.html'
const chainId = 'dusk:2'
const profile = {
  account: '22xN6hPNXDVcYor5kQHJ8iuXZ1d2h3TPy9aKKaEA6LkWdxcA4rgJKy8VQoGCdsTU4i4njGBKadwarwdyqNCRuZm6sX1zFbjkq2CtZTgPV2JwSW6f815dkwA3o3J41PikytS2',
  profileId: 'primary',
}
let root: Root | undefined
const cleanups: (() => void)[] = []

async function unmount() {
  if (!root) return
  await act(async () => {
    root!.unmount()
    root = undefined
  })
}

afterEach(async () => {
  await unmount()
  cleanups.splice(0).forEach(cleanup => cleanup())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.replaceChildren()
  document.body.removeAttribute('tabindex')
})

async function mountApp(url = connectUrl) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const add = vi.spyOn(window, 'addEventListener')
  const remove = vi.spyOn(window, 'removeEventListener')
  const listeners = (event: string) => add.mock.calls.filter(([name, fn]) =>
    name === event && !remove.mock.calls.some(([removed, listener]) => removed === name && listener === fn))

  // Supply build-time configuration and observe the actual session used by the app.
  const useRuntime = runtime.useAppRuntime
  let session!: ReturnType<typeof useRuntime>['wallet']
  vi.spyOn(runtime, 'useAppRuntime').mockImplementation(function useTestRuntime() {
    const app = useRuntime({ VITE_DUSK_DOMAINS_CHAIN_ID: chainId, VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: url })
    session = app.wallet
    return app
  })
  let wallet!: ReturnType<typeof useDuskDomainsAppModel>['shellProps']['wallet']
  function App() {
    const { shellProps } = useDuskDomainsAppModel()
    wallet = shellProps.wallet
    return <AppShell {...shellProps}>{null}</AppShell>
  }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(<StrictMode><App /></StrictMode>))
  return { wallet: () => wallet, dialog: () => wallet.walletDialog, session, listeners, open }
}

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(b => b.textContent?.includes(label))!

function approvingPopup() {
  const send = (payload: object) => window.dispatchEvent(new MessageEvent('message', {
    source: popup, origin: new URL(connectUrl).origin,
    data: JSON.stringify({ protocol: POPUP_PROTOCOL_ID, v: POPUP_PROTOCOL_VERSION, boot: 'b'.repeat(32), ...payload }),
  }))
  const popup = {
    closed: false, close() {},
    postMessage(raw: string) {
      const { type, sessionId, requestId } = JSON.parse(raw)
      if (type === 'REQ') queueMicrotask(() => send({
        type: 'RES', sessionId, requestId, ok: true, result: [profile],
        state: { authorized: true, chainId, profiles: [profile] },
      }))
    },
  } as unknown as Window
  return { popup, ready: () => send({ type: 'READY' }) }
}

it('opens and retries synchronously, skips connected clicks and removes StrictMode listeners', async () => {
  const { wallet, session, open, listeners } = await mountApp()
  expect(listeners('message')).toHaveLength(0)
  expect(listeners(DUSK_ANNOUNCE_PROVIDER_EVENT)).toHaveLength(1)
  await act(async () => {
    wallet().onOpenWallet()
    expect(open).toHaveBeenCalledOnce()
  })
  // Even after the blocked connect promise settles, only ONE window.open attempt was made!
  expect(open).toHaveBeenCalledTimes(1)
  expect(document.querySelector('#popup-blocked-heading')).toBeTruthy()
  const { popup, ready } = approvingPopup()
  open.mockClear().mockReturnValue(popup)
  await act(async () => {
    button('Continue in Dusk Wallet').click()
    expect(open).toHaveBeenCalledOnce()
  })
  expect(listeners('message')).toHaveLength(1)
  await act(async () => { ready() })
  expect(wallet().blockedPopup).toBeNull()
  expect(wallet().walletStatus).toBe('connected')
  expect(wallet().walletDialog.address).toBe(profile.account)
  const prepare = vi.spyOn(session, 'prepareGesture')
  await act(async () => wallet().onOpenWallet())
  expect(prepare).not.toHaveBeenCalled()
  expect(open).toHaveBeenCalledOnce()
  await unmount()
  expect(listeners('message')).toHaveLength(0)
  expect(listeners(DUSK_ANNOUNCE_PROVIDER_EVENT)).toHaveLength(0)
})

it('dismisses the blocked dialog when destroying the provider aborts its signal', async () => {
  const { wallet, session } = await mountApp()
  await act(async () => wallet().onOpenWallet())
  expect(wallet().blockedPopup).toBeTruthy()
  await act(async () => session.destroy())
  expect(wallet().blockedPopup).toBeNull()
  expect(document.querySelector('#popup-blocked-heading')).toBeNull()
})

it('registers no popup provider or message listener without a URL', async () => {
  const { wallet, listeners } = await mountApp('')
  expect(wallet().walletState).toMatchObject({ providers: [], selectedProvider: null })
  expect(listeners('message')).toHaveLength(0)
  await unmount()
  expect(listeners(DUSK_ANNOUNCE_PROVIDER_EVENT)).toHaveLength(0)
})

function extension(name: string, rdns: string, authorized = false) {
  const info = { uuid: crypto.randomUUID(), name, rdns, icon: '' }
  let resolve!: () => void
  let reject!: (error: Error) => void
  const disconnect = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  const provider = {
    isDusk: true, isAuthorized: authorized, on() {}, off() {},
    request: vi.fn(async ({ method }: { method: string }) => {
      if (method === 'dusk_chainId') return chainId
      if (method === 'dusk_requestProfiles') provider.isAuthorized = true
      if (method === 'dusk_disconnect') {
        await disconnect
        provider.isAuthorized = false
        return true
      }
      if (method === 'dusk_profiles' || method === 'dusk_requestProfiles') return provider.isAuthorized ? [profile] : []
      return null
    }),
  }
  const announce = () => window.dispatchEvent(new CustomEvent(DUSK_ANNOUNCE_PROVIDER_EVENT, { detail: { info, provider } }))
  window.addEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce)
  cleanups.push(() => window.removeEventListener(DUSK_REQUEST_PROVIDER_EVENT, announce))
  return { info, disconnect: { resolve, reject }, request: provider.request }
}

it('shows missing preference and transport choices, serializes selection and disconnect, and restores focus on cancel', async () => {
  localStorage.setItem(DUSK_SELECTED_PROVIDER_STORAGE_KEY, JSON.stringify({ v: 1, rdns: 'com.removed.wallet' }))
  const dusk = extension('Dusk Wallet', 'network.dusk.wallet')
  const pie = extension('Piewallet', 'com.piewallet')
  const { wallet, dialog, open, session } = await mountApp()
  const prepare = vi.spyOn(session, 'prepareGesture')
  const connect = vi.spyOn(session, 'connect')
  await act(async () => wallet().onOpenWallet())
  expect(open).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(dialog().preferredMissing).toBe(true)
  expect(document.body.textContent).toContain('Your previous wallet isn’t available. Choose a wallet to continue.')
  expect(button('Dusk Wallet').textContent).toContain('Browser extension · network.dusk.wallet')
  expect(button('Piewallet').textContent).toContain('Browser extension · com.piewallet')
  const web = dialog().choices.find(choice => choice.transport === 'web')!
  expect(button(web.name).textContent).toContain('Web wallet')
  await act(async () => {
    button(web.name).click()
    expect(open).toHaveBeenCalledOnce()
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ providerId: web.uuid }))
    dialog().onSelectProvider(web.uuid)
    expect(prepare).not.toHaveBeenCalled()
    expect(connect).toHaveBeenCalledOnce()
  })
  expect(dialog().busy).toBe(true)
  const chooser = document.querySelector('dialog[aria-labelledby="wallet-heading"]')!
  document.body.tabIndex = -1
  document.body.focus()
  expect(chooser.contains(document.activeElement)).toBe(false)
  await act(async () => button('Cancel').click())
  expect(chooser.textContent).toContain(POPUP_BLOCKED_CANCELLED_MESSAGE)
  expect(chooser.contains(document.activeElement)).toBe(true)

  await act(async () => button('Dusk Wallet').click())
  expect(wallet().walletStatus).toBe('connected')
  expect(wallet().walletState.selectedProvider?.uuid).toBe(dusk.info.uuid)
  await act(async () => wallet().onOpenWallet())
  await act(async () => button('Disconnect').click())
  expect(dialog().busy).toBe(true)
  expect(dusk.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'dusk_disconnect' }))
  connect.mockClear()
  await act(async () => dialog().onSelectProvider(pie.info.uuid))
  expect(connect).not.toHaveBeenCalled()
  await act(async () => dusk.disconnect.resolve())
  expect(dialog()).toMatchObject({ busy: false, open: false, error: '' })
  expect(wallet().walletStatus).toBe('disconnected')
})

it('keeps the dialog open with a user-facing disconnect error', async () => {
  const { disconnect } = extension('Dusk Wallet', 'network.dusk.wallet', true)
  const { wallet, dialog } = await mountApp()
  expect(wallet().walletStatus).toBe('connected')
  await act(async () => wallet().onOpenWallet())
  await act(async () => button('Disconnect').click())
  await act(async () => disconnect.reject(Object.assign(new Error('raw failure'), {
    code: 4001, data: { reason: 'popup_blocked_cancelled' },
  })))
  expect(dialog()).toMatchObject({ busy: false, open: true, error: POPUP_BLOCKED_CANCELLED_MESSAGE })
})

it('labels mobile providers, which cannot be announced by an extension', () => {
  const mobile = { uuid: 'm', name: 'Dusk Mobile', rdns: 'network.dusk.mobile', icon: '', transport: 'mobile' as const }
  const noop = () => {}
  expect(renderToStaticMarkup(<WalletDialog open busy={false} error="" status="disconnected" address=""
    choices={[mobile]} preferredMissing={false} onClose={noop} onConnect={noop} onSelectProvider={noop}
    onDisconnect={noop} onReferrals={noop} />)).toContain('Mobile wallet')
})

it.each([
  { error: new DuskError('user_rejected', 'User rejected', { code: 4001, submission: 'not_sent' }), calls: 1 },
  {
    error: new DuskError('popup_blocked_cancelled', 'Cancelled', {
      code: 4001,
      data: { reason: 'popup_blocked_cancelled', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
    rejectedMessage: POPUP_BLOCKED_CANCELLED_MESSAGE,
  },
  {
    error: new DuskError('popup_blocked', 'Blocked', {
      code: 4900,
      data: { reason: 'popup_blocked', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
  },
  {
    error: new DuskError('disconnected', 'Closed before ready', {
      code: 4900,
      data: { reason: 'coop_or_popup_closed', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
  },
  {
    error: new DuskError('disconnected', 'Handshake timed out', {
      code: 4900,
      data: { reason: 'coop_or_handshake_timeout', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
  },
  {
    error: new DuskError('user_rejected', 'Popup closed', {
      code: 4001,
      data: { reason: 'popup_closed', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
    rejectedMessage: POPUP_CLOSED_EARLY_MESSAGE,
  },
  {
    error: new DuskError('user_rejected', 'Wallet closed', {
      code: 4001,
      data: { reason: 'wallet_closed', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
    rejectedMessage: POPUP_CLOSED_EARLY_MESSAGE,
  },
  {
    error: new DuskError('disconnected', 'Popup reloaded', {
      code: 4900,
      data: { reason: 'popup_reloaded', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
  },
  {
    error: new DuskError('disconnected', 'Opener unreachable', {
      code: 4900,
      data: { reason: 'opener_unreachable', sent: false },
      submission: 'not_sent',
    }),
    calls: 1,
  },
  { error: new DuskError('context_changed', 'context changed', { code: 4900, submission: 'not_sent' }), calls: 1 },
  { error: new DuskError('unauthorized', 'Not authorized', { code: 4100, submission: 'not_sent' }), calls: 1 },
  { code: -32603, calls: 1, data: { sent: false } },
  { code: -32002, calls: 1 },
  // Raw unwrapped 4100 (without SDK submission classification) stays conservative and keeps the reservation.
  { code: 4100, calls: 0, transport: 'extension' as const, rdns: DEFAULT_WEB_WALLET_RDNS },
  {
    error: new DuskError('unauthorized', 'Not authorized', { code: 4100, submission: 'not_sent' }),
    calls: 1,
    transport: 'extension' as const,
    rdns: DEFAULT_WEB_WALLET_RDNS,
  },
  {
    error: new DuskError('outcome_unknown', 'Uncertain outcome', {
      code: 4900,
      data: { reason: 'outcome_unknown', sent: 'unknown' },
      submission: 'unknown',
    }),
    calls: 0,
  },
  { code: 4900, calls: 0, data: { reason: 'outcome_unknown' } },
  { code: 4900, calls: 0, data: { reason: 'request_timeout' } },
])('onNotBroadcast for %j', async ({
  code, calls, data, error, rejectedMessage, rdns = DEFAULT_WEB_WALLET_RDNS, transport = 'web' as 'web' | 'extension',
}) => {
  const selectedProvider = { uuid: 'p1', name: 'Wallet', rdns, icon: '', transport }
  const state: DuskWalletState = {
    ready: true, providers: [selectedProvider], selectedProvider, preferredProviderMissing: false, capabilities: null,
    session: { status: 'connected', profile, profiles: [profile], network: { chainId } },
  }
  const writeContract = vi.fn().mockRejectedValue(error ?? Object.assign(new Error('wallet error'), { code, data }))
  const contracts = createDuskDomainsRuntimeConfig({}).contracts
  let writer!: ReturnType<typeof useDuskDomainWriter>
  function Probe() {
    writer = useDuskDomainWriter({
      wallet: { state }, chainId, contracts, writeAccess: { readOnly: false, canRegister: true, reason: () => null },
      liveDuskDomainsApp: {
        chainId, readContract: vi.fn(), writeContract,
        prepareIntent: async () => ({
          role: 'store', contractId: contracts.store.contractId, functionName: 'commit', args: {}, deposit: '0', gasLimit: 5_000_000n,
        }),
        prepareContractCall: async () => ({ gas: { limit: '5000000', price: '1' } }),
      },
    })
    return null
  }
  renderToStaticMarkup(<Probe />)
  const onNotBroadcast = vi.fn()
  const outcome = await writer('northstar.dusk', { contract: 'store', functionName: 'commit', kind: 'write', args: [] }, { onNotBroadcast })
  expect(writeContract).toHaveBeenCalledOnce()
  expect(onNotBroadcast).toHaveBeenCalledTimes(calls)
  if (rejectedMessage) {
    expect(outcome.status).toBe('rejected')
    expect(userFacingTxMessage(outcome)).toBe(rejectedMessage)
  }
})

it('preserves commit reservation when real DuskWallet classifies wrapped 4100+sent:unknown as outcome_unknown and releases on clean 4100', async () => {
  const contracts = createDuskDomainsRuntimeConfig({}).contracts
  for (const [mode, expectedCalls] of [['wrapped_unknown', 0], ['clean_4100', 1]] as const) {
    const provider = {
      isDusk: true,
      isAuthorized: true,
      chainId,
      profiles: [profile],
      on() {},
      off() {},
      request: vi.fn(async ({ method }: { method: string }): Promise<unknown> => {
        if (method === 'dusk_profiles') return [profile]
        if (method === 'dusk_chainId') return chainId
        if (method === 'dusk_sendTransaction') {
          if (mode === 'wrapped_unknown') {
            throw {
              code: 4100,
              message: 'Unauthorized',
              data: { detail: 'outer' },
              cause: { code: -32603, data: { sent: 'unknown', hash: 'ab'.repeat(32) } },
            }
          }
          throw { code: 4100, message: 'Unauthorized' }
        }
        return null
      }),
    } as unknown as DuskProvider
    const sdkWallet = createDuskWallet({ provider, autoRefresh: false, storageKey: null })
    let writer!: ReturnType<typeof useDuskDomainWriter>
    function Probe() {
      writer = useDuskDomainWriter({
        wallet: { state: sdkWallet.state },
        chainId,
        contracts,
        writeAccess: { readOnly: false, canRegister: true, reason: () => null },
        liveDuskDomainsApp: {
          chainId,
          readContract: vi.fn(),
          writeContract: async () => {
            await sdkWallet.sendTransaction({
              kind: 'contract_call',
              privacy: 'public',
              contractId: contracts.store.contractId,
              fnName: 'commit',
              fnArgs: '0x00',
            })
            return { hash: '00'.repeat(32), wait: async () => ({ status: 'executed' as const, hash: '00'.repeat(32) }) }
          },
          prepareIntent: async () => ({
            role: 'store', contractId: contracts.store.contractId, functionName: 'commit', args: {}, deposit: '0', gasLimit: 5_000_000n,
          }),
          prepareContractCall: async () => ({ gas: { limit: '5000000', price: '1' } }),
        },
      })
      return null
    }
    renderToStaticMarkup(<Probe />)
    const onNotBroadcast = vi.fn()
    await writer('northstar.dusk', { contract: 'store', functionName: 'commit', kind: 'write', args: [] }, { onNotBroadcast })
    expect(onNotBroadcast).toHaveBeenCalledTimes(expectedCalls)
    sdkWallet.destroy()
  }
})
