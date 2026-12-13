import { readFileSync } from 'node:fs'
import * as sdk from '@duskdomains/sdk'
import { submitDuskDomainWrite, type SubmitDuskDomainWriteOptions } from '../names/transactions'
import { prepareRegistrationCommit } from '../features/registration/prepareRegistrationCommit'
import { userFacingTxMessage } from '../components/status/txStatus'
import { account } from '../test/frozenFixtures'
import { endpointBytes } from '../names/reads'
import { config, contracts } from '../test/frozenFixtures'
import { createClientFromManifest, storeCommitCall } from '@duskdomains/sdk'
vi.mock('@duskdomains/sdk', async original => ({...await original<typeof import('@duskdomains/sdk')>(),createClientFromManifest:vi.fn()}))
import { afterEach, expect, it, vi } from 'vitest'
import { announceDuskProvider, DuskWallet, type DuskProvider } from '@dusk/connect'
import { DEFAULT_FEE_CONFIG, namehashHex, type DuskDomainCallMetadata, type DuskDomainsRuntimeConfig } from '../names/internal'
import { createWalletSession } from '../features/wallet/walletSession'
import { createDuskDomainsLiveApp } from './duskDomainsLiveApp'
import { frozenNode, id, LENS } from '../test/frozenNode'

const cleanups: Array<() => void> = []
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.unstubAllGlobals() })

const samples = sdk.parseJson(readFileSync('src/test/frozen-wire.json', 'utf8')) as Record<string, unknown>
const order = sdk.wireValue('Order', samples.Order)
const record = sdk.createRecordInput('website', 'https://example.test')
const registration = (referrer: sdk.TypedPrincipal | null) => sdk.storeRegisterCall(contracts.store.contractId, {
  node: sdk.nameKey('example.dusk').node, label: 'example', years: 1,
  commitment: Array(32).fill(1), secret: Array(32).fill(2), commitment_store: sdk.fromHex(contracts.store.contractId, 32),
  expected_fee_lux: '10000000000', expected_policy_version: 1n, expected_policy_config_version: 1n,
  valid_until: 100n, referrer, records: [record], primary: null,
})
const withoutReferrer = registration(null)
const firstTimeReferrer = registration({ kind: 'Moonlight', bytes: endpointBytes(account) })
const balanceCases = [
  { label: 'reservation', intent: 'commit', action: 'reserving this name', call: storeCommitCall(contracts.store.contractId, { hash: Array(32).fill(1) }) },
  { label: 'registration without referrer', intent: 'complete_registration', action: 'registering this name', call: withoutReferrer },
  { label: 'registration with first-time referrer', intent: 'complete_registration', action: 'registering this name', call: firstTimeReferrer },
  { label: 'buy', intent: 'buy_fixed_sale', action: 'buying this name', call: sdk.marketplaceBuyFixedCall(contracts.marketplace!.contractId, {
    order: { ...order, terms: { ...order.terms, amount_lux: '10000000000', referral: null } }, manager: Array(32).fill(1), valid_until: 100n,
  }) },
  { label: 'bid', intent: 'place_bid', action: 'placing this bid', call: sdk.marketplacePlaceBidCall(contracts.marketplace!.contractId, {
    order: { ...order, terms: { ...order.terms, kind: 'Auction', amount_lux: '10000000000' } }, amount_lux: '20000000000', manager: Array(32).fill(1), valid_until: 100n,
  }) },
  { label: 'record edit', intent: 'mutate_records_sender', action: 'saving these records', call: sdk.storeMutateRecordsCall(contracts.store.contractId, {
    name: order.terms.name, mutations: [{ action: 'Set', ...record }],
  }) },
  { label: 'large record batch', intent: 'mutate_records_sender', action: 'saving these records', call: sdk.storeMutateRecordsCall(contracts.store.contractId, {
    name: order.terms.name, mutations: Array.from({ length: 8 }, (_, i) => ({ action: 'Set', ...sdk.createRecordInput(`text.k${i}`, 'a'.repeat(505)) })),
  }) },
  { label: 'referral claim', intent: 'claim_all_referral_rewards', action: 'claiming referral rewards', call: sdk.vaultClaimReferralCall(contracts.vault.contractId, { amount: 'All', recipient: endpointBytes(account) }) },
  { label: 'treasury claim', intent: 'claim_all', action: 'claiming treasury funds', call: sdk.vaultClaimProtocolCall(contracts.vault.contractId, { amount: 'All', expected_operator_epoch: 1n }) },
  { label: 'refund claim', intent: 'claim_refund', action: 'withdrawing your refund', call: sdk.marketplaceClaimRefundCall(contracts.marketplace!.contractId, { amount: 'All', recipient: endpointBytes(account) }) },
]

it('uses distinct input-aware limits for registration and record edits', () => {
  expect(firstTimeReferrer.gasLimit).toBeGreaterThan(withoutReferrer.gasLimit)
  expect(balanceCases.find(c => c.label === 'large record batch')!.call.gasLimit).toBeGreaterThan(balanceCases.find(c => c.label === 'record edit')!.call.gasLimit)
})

for (const price of [1n, 7n]) {
  for (const shortBy of [0n, 1n]) {
    it.each(balanceCases)(`checks $label at price ${price}, short by ${shortBy} Lux before opening the wallet`, async ({ call, intent, action }) => {
      const { provider, names } = await fixture()
      const required = BigInt(call.deposit) + call.gasLimit * price
      const available = required - shortBy
      const request = provider.request.getMockImplementation()!
      provider.request.mockImplementation(args => args.method === 'dusk_estimateGas'
        ? Promise.resolve({ average: price.toString(), max: price.toString(), median: price.toString(), min: price.toString() })
        : args.method === 'dusk_getPublicBalance' ? Promise.resolve({ value: available.toString() }) : request(args))
      const onUpdate = vi.fn()
      const state = await submitDuskDomainWrite({ ...names, prepareIntent: async () => call }, {
        contract: call.role, functionName: intent, kind: 'write', args: {},
      }, { name: 'example.dusk', contracts, balanceAction: action, onUpdate })
      const sends = provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')
      if (shortBy) {
        expect(state.status).toBe('failed')
        expect(sends).toHaveLength(0)
        expect(onUpdate.mock.calls.some(([s]) => s.status === 'awaiting_approval')).toBe(false)
        const message = `Insufficient public DUSK for ${action}. Available: ${sdk.formatLuxAsDusk(available)}. Required: ${sdk.formatLuxAsDusk(required)}.`
        expect(state.message).toBe(message)
        expect(userFacingTxMessage(state)).toBe(message)
      } else {
        expect(state.status).toBe('submitted')
        expect(sends).toHaveLength(1)
        expect(sends[0][0]).toMatchObject({ params: { deposit: call.deposit, gas: { limit: call.gasLimit.toString(), price: price.toString() } } })
      }
    })

    // A reservation costs a fee, so it is never signed unless the balance also pays for the registration.
    it(`reserves x.dusk at price ${price} only with its registration covered, short by ${shortBy} Lux`, async () => {
      const { provider, names } = await fixture()
      const commit = storeCommitCall(contracts.store.contractId, { hash: Array(32).fill(1) })
      const quotedLux = 1_000_000_000_000n
      const required = quotedLux + (commit.gasLimit + sdk.gasLimit('store', 'register')) * price
      const request = provider.request.getMockImplementation()!
      provider.request.mockImplementation(args => args.method === 'dusk_estimateGas'
        ? Promise.resolve({ average: price.toString(), max: price.toString(), median: price.toString(), min: price.toString() })
        : args.method === 'dusk_getPublicBalance' ? Promise.resolve({ value: (required - shortBy).toString() }) : request(args))
      const setCommitTxState = vi.fn()
      const submitNameWrite = Object.assign((_name: string, call: DuskDomainCallMetadata, options: SubmitDuskDomainWriteOptions) =>
        submitDuskDomainWrite({ ...names, prepareIntent: async () => commit }, call, options), { captureSession: () => () => true, captureWorkspace: () => () => true })
      await prepareRegistrationCommit({ canPrepareCommit: true, displayName: 'x.dusk', nodeHex: namehashHex('x.dusk'), duration: 1,
        result: { label: 'x', quotedYears: 1, totalFeeLux: Number(quotedLux) }, feeConfig: DEFAULT_FEE_CONFIG,
        selectedAddress: 'A', selectedAuthority: `0x${'11'.repeat(32)}`, runtimeConfig: { chainId: 'dusk:2', contracts }, liveDuskDomainsApp: null,
        ensureContractAuthorityForLiveWrite: () => true, ensurePublicBalanceForLiveWrite: async () => true,
        setWalletError: vi.fn(), setRegistrationCompletion: vi.fn(), setCommitTxState, submitNameWrite } as never)
      const sends = provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')
      if (shortBy) {
        expect(sends).toHaveLength(0)
        expect(setCommitTxState.mock.calls.some(([s]) => s.status === 'awaiting_approval')).toBe(false)
        expect(setCommitTxState).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed',
          message: `Insufficient public DUSK for registering this name. Available: ${sdk.formatLuxAsDusk(required - 1n)}. Required: ${sdk.formatLuxAsDusk(required)}.` }))
      } else {
        expect(sends).toHaveLength(1)
        expect(sends[0][0]).toMatchObject({ params: { fnName: 'commit', deposit: '0', gas: { limit: commit.gasLimit.toString(), price: price.toString() } } })
      }
    })
  }
}

it('keeps the prepared gas price even if the next estimate would increase', async () => {
  const { provider, names } = await fixture()
  const call = withoutReferrer
  let estimates = 0
  const request = provider.request.getMockImplementation()!
  provider.request.mockImplementation(args => args.method === 'dusk_estimateGas'
    ? (() => {
        const v = ++estimates === 1 ? '3' : '10'
        return Promise.resolve({ average: v, max: v, median: v, min: v })
      })()
    : args.method === 'dusk_getPublicBalance' ? Promise.resolve({ value: (BigInt(call.deposit) + call.gasLimit * 3n).toString() }) : request(args))
  const state = await submitDuskDomainWrite({ ...names, prepareIntent: async () => call }, {
    contract: 'store', functionName: 'complete_registration', kind: 'write', args: {},
  }, { name: 'example.dusk', contracts })
  expect(state.status).toBe('submitted')
  expect(estimates).toBe(1)
  expect(provider.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'dusk_sendTransaction', params: expect.objectContaining({ gas: { limit: call.gasLimit.toString(), price: '3' } }) }))
})

it('preserves exact feedback if funds fall between preparation and submission', async () => {
  const { provider, names } = await fixture()
  const call = withoutReferrer
  const required = BigInt(call.deposit) + call.gasLimit
  let balances = 0
  const request = provider.request.getMockImplementation()!
  provider.request.mockImplementation(args => args.method === 'dusk_getPublicBalance'
    ? Promise.resolve({ value: (required - (++balances === 1 ? 0n : 1n)).toString() }) : request(args))
  const state = await submitDuskDomainWrite({ ...names, prepareIntent: async () => call }, {
    contract: 'store', functionName: 'complete_registration', kind: 'write', args: {},
  }, { name: 'example.dusk', contracts })
  expect(state.status).toBe('failed')
  expect(state.message).toBe(`Insufficient public DUSK for registering this name. Available: ${sdk.formatLuxAsDusk(required - 1n)}. Required: ${sdk.formatLuxAsDusk(required)}.`)
  expect(provider.request.mock.calls.some(([args]) => args.method === 'dusk_sendTransaction')).toBe(false)
})

it.each([null, {}, { value: 'bad' }, { value: '-1' }, { value: '1.5' }])('blocks unreadable public balance %j before approval', async balance => {
  const { provider, names } = await fixture()
  const request = provider.request.getMockImplementation()!
  provider.request.mockImplementation(args => args.method === 'dusk_getPublicBalance'
    ? Promise.resolve(balance) : request(args))
  const onUpdate = vi.fn()
  const state = await submitDuskDomainWrite({ ...names, prepareIntent: async () => withoutReferrer }, {
    contract: 'store', functionName: 'complete_registration', kind: 'write', args: {},
  }, { name: 'example.dusk', contracts, onUpdate })
  expect(state).toMatchObject({ status: 'failed', message: 'Could not read the wallet public balance.' })
  expect(onUpdate.mock.calls.some(([s]) => s.status === 'awaiting_approval')).toBe(false)
  expect(provider.request.mock.calls.some(([args]) => args.method === 'dusk_sendTransaction')).toBe(false)
})

// A client of the configured deployment that quoted example.dusk's registration, so Connect signs it.
async function verifiedClient(chainId: string) {
  const client = frozenNode({ network: Number(chainId.split(':')[1]) }).client()
  await client.quoteRegistration(id(3), {
    node: sdk.nameKey('example.dusk').node, label: 'example', years: 1, actor: Array(32).fill(1),
    expected_policy_version: 1n, expected_policy_config_version: 1n,
  })
  return client
}

async function fixture(chainId = 'dusk:2', client?: sdk.FrozenClient) {
  vi.stubGlobal('window', new EventTarget())
  const release = client ?? await verifiedClient(chainId)
  vi.mocked(createClientFromManifest).mockResolvedValue(release)
  const listeners = new Map<string, Set<(value: unknown) => void>>()
  const provider = {
    isDusk: true, isAuthorized: true, chainId, profiles: [{ account: 'A', profileId: 'primary' }],
    on(event: string, callback: (value: unknown) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(callback)
    },
    off(event: string, callback: (value: unknown) => void) { listeners.get(event)?.delete(callback) },
    request: vi.fn(async ({ method }: { method: string }): Promise<unknown> => {
      if (method === 'dusk_getPublicBalance') return {value:'1000000000000000'}
      if (method === 'dusk_estimateGas') return {median:'1'}
      if (method === 'dusk_profiles') return provider.profiles
      if (method === 'dusk_chainId') return provider.chainId
      if (method === 'dusk_disconnect') throw new Error('Revocation unavailable')
      if (method === 'dusk_sendTransaction') return { hash: 'ab'.repeat(32), nonce: '1' }
      return null
    }),
  }
  const info = { uuid: 'wallet', name: 'Wallet', rdns: 'test.wallet', icon: '' }
  const base = new DuskWallet({ providers: [{ info, provider: provider as unknown as DuskProvider }], autoRefresh: false, storageKey: null })
  const session = createWalletSession(base)
  cleanups.push(session.destroy)
  const emit = (event: string, value?: unknown) => listeners.get(event)?.forEach(callback => callback(value))
  emit('duskNodeChanged', { chainId, nodeUrl: 'http://127.0.0.1:18181/' })
  await session.refresh()
  const runtimeConfig = { ...config, chainId, nodeUrl: 'http://127.0.0.1:18181/' } as DuskDomainsRuntimeConfig
  const { names } = createDuskDomainsLiveApp({ runtimeConfig, wallet: base, session })
  const write = () => names.writeContract({ contract: contracts.store, functionName: 'commit', args: storeCommitCall(contracts.store.contractId,{hash:Array(32).fill(1)}) })
  provider.request.mockClear()
  return { provider, session, emit, write, info, names, release }
}

it('keeps the wallet chain live through the app wrapper', async () => {
  const { names, provider, emit } = await fixture()
  expect(names.chainId).toBe('dusk:2')
  provider.chainId = 'dusk:1'
  emit('chainChanged', provider.chainId)
  expect(names.chainId).toBe('dusk:1')
})

it.each(['dusk:0', 'dusk:2'])('sends an unchanged %s session through installed connect and its data driver', async chain => {
  const { provider, write } = await fixture(chain)
  await expect(write()).resolves.toMatchObject({ hash: 'ab'.repeat(32) })
  const sends = provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')
  expect(sends).toHaveLength(1)
  expect(sends[0][0]).toMatchObject({ params: { kind: 'contract_call', fnName: 'commit', fnArgs: expect.any(String) } })
  expect(provider.request.mock.calls.some(([args]) => args.method === 'dusk_switchNetwork')).toBe(false)
})

it.each([
  ['7', '7'],
  ['2000', '10'],
  ['18446744073709551616', '1'],
  [Number.MAX_SAFE_INTEGER + 1, '1'],
] as const)('passes a complete gas object through installed connect using wallet median %s', async (median, price) => {
  const { provider, write } = await fixture()
  const request = provider.request.getMockImplementation()!
  provider.request.mockImplementation(args => args.method === 'dusk_estimateGas'
    ? Promise.resolve({ average: '8', max: '20', median, min: '2' })
    : request(args))
  await write()
  expect(provider.request).toHaveBeenCalledWith({ method: 'dusk_estimateGas', params: {} })
  expect(provider.request).toHaveBeenCalledWith(expect.objectContaining({ method: 'dusk_sendTransaction', params: expect.objectContaining({ gas: { limit: storeCommitCall(contracts.store.contractId,{hash:Array(32).fill(1)}).gasLimit.toString(), price } }) }))
})

it.each(['lock', 'disconnect', 'network', 'account', 'profile', 'authorization', 'node', 'encoding', 'announcement'])('refuses %s during installed connect preparation at the provider boundary', async change => {
  const { provider, session, emit, write, info, release } = await fixture(change === 'node' ? 'dusk:0' : 'dusk:2')
  const delayed = Promise.withResolvers<unknown>()
  const request = provider.request.getMockImplementation()!
  let waiting = false
  if (change === 'encoding') vi.mocked(createClientFromManifest).mockImplementationOnce(() => { waiting = true; return delayed.promise as never })
  else provider.request.mockImplementation(args => {
    // Network: delay the second chain read, after ensureChain's refresh.
    if (!waiting && args.method === 'dusk_estimateGas') {
      waiting = true
      return delayed.promise
    }
    return request(args)
  })
  const result = expect(write()).rejects.toThrow(change === 'network' ? 'Wallet must be connected' : 'wallet session changed')
  await vi.waitFor(() => expect(waiting).toBe(true))
  if (change === 'disconnect') await expect(session.disconnect()).rejects.toThrow('Revocation unavailable')
  else if (change === 'network') { provider.chainId = 'dusk:1'; emit('chainChanged', provider.chainId) }
  else if (change === 'node') emit('duskNodeChanged', { chainId: 'dusk:0', nodeUrl: 'http://localhost:18181/' })
  else if (change === 'authorization') { provider.isAuthorized = false; emit('disconnect') }
  else {
    if (change === 'announcement') announceDuskProvider({ provider: provider as unknown as DuskProvider, info })
    provider.profiles = change === 'account' ? [{ account: 'B', profileId: 'primary' }]
      : change === 'profile' ? [{ account: 'A', profileId: 'other' }] : []
    emit(change === 'lock' ? 'lock' : 'profilesChanged', provider.profiles)
  }
  await session.refresh()
  if (change === 'encoding') delayed.resolve(release)
  else delayed.resolve({median:'1'})
  await result
  expect(provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')).toEqual([])
})

it.each(['profiles', 'encoding'])('rejects a return to the same account during installed connect %s preparation', async stage => {
  const { provider, session, emit, write, release } = await fixture()
  const delayed = Promise.withResolvers<unknown>()
  const request = provider.request.getMockImplementation()!
  let waiting = false
  if (stage === 'encoding') vi.mocked(createClientFromManifest).mockImplementationOnce(() => { waiting = true; return delayed.promise as never })
  else provider.request.mockImplementation(args => {
    if (!waiting && args.method === 'dusk_estimateGas') { waiting = true; return delayed.promise }
    return request(args)
  })
  const outcome = write().then(() => 'sent', error => error.message)
  await vi.waitFor(() => expect(waiting).toBe(true))
  for (const account of ['B', 'A']) {
    provider.profiles = [{ account, profileId: 'primary' }]
    emit('profilesChanged', provider.profiles)
    await session.refresh()
  }
  delayed.resolve(stage === 'encoding' ? release : {median:'1'})
  expect(await outcome).toContain('wallet session changed')
  expect(provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')).toEqual([])
})


it.each(balanceCases)('replaces only site details for $label at the provider boundary', async ({ call, intent }) => {
  const { provider, names } = await fixture()
  const request = { contract: call.role, functionName: intent, kind: 'write' as const, args: {} }
  const submit = (display?: Record<string, string>) => submitDuskDomainWrite({ ...names, prepareIntent: async () => ({ ...call, display }) }, request, { name: 'example.dusk', contracts })
  await submit()
  const original = provider.request.mock.calls.find(([args]) => args.method === 'dusk_sendTransaction')![0]
  provider.request.mockClear()
  const display = { Summary: 'Update example.dusk', Name: 'example.dusk', Price: '10 DUSK' }
  await submit(display)
  const sent = provider.request.mock.calls.find(([args]) => args.method === 'dusk_sendTransaction')![0]
  expect(sent).toEqual({ ...original, params: { ...(original as { params: object }).params, display } })
})

// A lens read verifies nothing: Connect signs only for contracts its client verified.
it('verifies a store only a lens read showed before Connect signs a write to it', async () => {
  const n = frozenNode({ lens: true, network: 2 }), client = n.client()
  await client.verifyContract('directory', id(1))
  const shown = await client.getName('example.dusk')
  expect(n.calls.some(call => call.kind === 'read' && call.target === LENS && call.method === 'resolve')).toBe(true)
  const { provider, names } = await fixture('dusk:2', client)
  const view = shown.value !== 'Absent' && 'Local' in shown.value ? shown.value.Local.name : undefined
  const call = sdk.storeMutateRecordsCall(shown.store, { name: { key: view!.key, incarnation: view!.incarnation }, mutations: [{ action: 'Set', ...record }] })
  await expect(names.writeContract({ contract: contracts.store, functionName: 'mutate_records_sender', args: call })).resolves.toMatchObject({ hash: 'ab'.repeat(32) })
  expect(provider.request.mock.calls.filter(([args]) => args.method === 'dusk_sendTransaction')).toHaveLength(1)
  // The store was verified against the directory's record of it, then signed for.
  expect(n.reads()).toEqual(expect.arrayContaining(['member', 'interface_version', 'binding']))
})

// Connect verifies a contract the client verified only from the verification cache again from the
// chain before signing. A refusal there, wrapped in Connect's UnverifiedContractError, discards the client.
it('discards a client whose contract Connect refuses when it checks it again from the chain before signing', async () => {
  const n = frozenNode({ network: 2 }), cache = new Map<string, string>()
  const verificationCache = { getItem: (key: string) => cache.get(key), setItem: (key: string, value: string) => void cache.set(key, value) }
  let lying = false
  // The node now reports another interface for store 3 than the one the cache holds.
  const transport: sdk.ReadTransport = { ...n.transport, read: async (target, method, input) => lying && target === id(3) && method === 'interface_version'
    ? new TextEncoder().encode(sdk.stringifyJson({ kind: 'Resolver', version: 1, move_version: 0, custody_version: 0 }))
    : n.transport.read(target, method, input) }
  const options = { verificationCache, transportNamespace: 'fake-node' }
  await n.client(transport, options).verifyContract('store', id(3))
  lying = true
  const client = n.client(transport, options)
  await client.verifyContract('store', id(3))
  const { names } = await fixture('dusk:2', client)
  const dispatchEvent = vi.fn()
  vi.stubGlobal('dispatchEvent', dispatchEvent)
  const current = await names.client!
  await expect(names.writeContract({ contract: contracts.store, functionName: 'commit', args: storeCommitCall(id(3), { hash: Array(32).fill(1) }) }))
    .rejects.toMatchObject({ name: 'UnverifiedContractError', cause: { name: 'ContractRefusedError' } })
  expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'dusk-domains:client-reset' }))
  expect(names.isCurrentClient?.(current)).toBe(false)
})
