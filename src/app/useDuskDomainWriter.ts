import { captureWalletSession } from '../features/wallet/captureWalletSession'
import { ERROR_CODES, isDuskError } from '@dusk/connect'
import { WriteBalanceError } from '@duskdomains/sdk'
import { WalletSessionChangedError } from '../features/wallet/walletSession'
import { ConfirmationPause, readTransactionReceipt, waitForConfirmation, type ConfirmationState, type PendingConfirmation } from './confirmationRead'
import { staleIndexerData } from './indexerIdentity'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { DuskWalletLike } from '../features/wallet/walletSessionTypes'
import { walletChainIdOf, walletConnectionStatus, walletProfileOf } from '../features/wallet/walletStatus'
import type { createWriteAccess } from './writeAccess'
import {
  submitDuskDomainWrite as submitDuskDomainWriteCall,
  type DuskConnectAppLike,
  type DuskDomainsIndexerClient,
  type DuskDomainContractMap,
  type DuskDomainCallMetadata,
  type DuskDomainTxState,
  type SubmitDuskDomainWriteOptions,
} from '../names/internal'

export type SubmitNameWrite = ReturnType<typeof useDuskDomainWriter>
/** The .dusk name a write changes, or the plain label of an action that changes none, such as a claim. */
export type WriteSubject = string | { action: string }

// One wallet write at a time. Preview never submits or simulates a transaction.
export function useDuskDomainWriter({
  getWorkspaceToken,
  wallet,
  chainId,
  nodeUrl,
  indexerClient,
  confirmOwnershipWrite,
  onPendingConfirmation,
  writeAccess,
  contracts,
  liveDuskDomainsApp,
}: {
  wallet: Pick<DuskWalletLike, 'state'>
  chainId: string
  getWorkspaceToken?: (name: string) => object | null
  onPendingConfirmation?: (pending: PendingConfirmation | null) => void
  nodeUrl?: string
  indexerClient?: DuskDomainsIndexerClient | null
  confirmOwnershipWrite?: (name: string, call: DuskDomainCallMetadata, kind?: 'transfer' | 'manager') => Promise<boolean> | undefined
  writeAccess: ReturnType<typeof createWriteAccess>
  contracts: DuskDomainContractMap
  liveDuskDomainsApp: DuskConnectAppLike | null
}) {
  const pendingWrite = useRef(false)
  const activeRead = useRef<AbortController | null>(null)
  useEffect(() => () => activeRead.current?.abort(), [])
  // A write can be prepared before a pause is observed; check the latest state at submit.
  const accessRef = useRef(writeAccess)
  useEffect(() => {
    accessRef.current = writeAccess
  })
  const captureWorkspace = useCallback((name: string) => {
    const token = getWorkspaceToken?.(name)
    return () => !getWorkspaceToken || (token != null && getWorkspaceToken(name) === token)
  }, [getWorkspaceToken])

  const captureSession = useCallback((account?: string) => {
    const session = captureWalletSession(wallet)
    const matchesAccount = !account || walletProfileOf(wallet.state)?.account === account
    const matchesChain = walletChainIdOf(wallet.state) === chainId.trim().toLowerCase()
    return () => matchesAccount && matchesChain && session()
  }, [chainId, wallet])

  const submit = useCallback(async (
    subject: WriteSubject,
    call: DuskDomainCallMetadata,
    options: SubmitDuskDomainWriteOptions & {
      ownershipChange?: 'transfer' | 'manager'
      workspace?: () => boolean
      session?: () => boolean
      beforeSign?: () => void
      onBroadcast?: (state:DuskDomainTxState) => void
      onNotBroadcast?: () => void
    } = {},
  ): Promise<DuskDomainTxState & { ownershipConfirmed?: boolean }> => {
    const { ownershipChange, workspace, session: expectedSession, beforeSign, onNotBroadcast, onBroadcast, ...writeOptions } = options
    // An action's label only titles its notices; it never stands in for a name.
    const name = typeof subject === 'string' ? subject : ''
    const title = typeof subject === 'string' ? subject : subject.action
    const about = typeof subject === 'string' ? { name } : { action: title }
    const currentWorkspace = workspace ?? (() => true)
    if (!currentWorkspace()) return { status: 'rejected', context: { title } } as DuskDomainTxState
    const unavailable = accessRef.current.reason(call)
    if (unavailable) throw new Error(unavailable)
    if (pendingWrite.current) throw new Error('Finish the pending wallet transaction before starting another.')
    if (!liveDuskDomainsApp) throw new Error('Preview is read only. No transaction was sent.')
    const session = expectedSession ?? captureSession()
    if (!session()) throw new WalletSessionChangedError()
    const profile = walletProfileOf(wallet.state)
    let walletRequested = false
    let walletRejected = false
    const app: DuskConnectAppLike = {
      ...liveDuskDomainsApp,
      get chainId() { return liveDuskDomainsApp.chainId },
      async writeContract(params) {
        if (!currentWorkspace()) throw new Error('The name workspace changed before signing.')
        const unavailable = accessRef.current.reason(call)
        if (unavailable) throw new Error(unavailable)
        const state = wallet.state
        const liveProfile = walletProfileOf(state)
        if (state.explicitlyDisconnected || walletConnectionStatus(state, true, chainId, chainId === 'dusk:0' ? nodeUrl : '') !== 'connected'
          || walletChainIdOf(state) !== chainId.trim().toLowerCase()
          || !profile || liveProfile?.account !== profile.account || liveProfile?.profileId !== profile.profileId) {
          throw new Error('The wallet session changed. Connect your wallet and try again.')
        }
        if (!session()) throw new WalletSessionChangedError()
        beforeSign?.()
        walletRequested = true
        try {
          return await liveDuskDomainsApp.writeContract(params)
        } catch (error) {
          // Transport failures can hide a broadcast; a local refusal, wallet rejection, explicit
          // pre-dispatch popup failure, web-popup authorization mismatch (`4100`), or wallet-proven
          // `data.sent === false` cannot. Keep extension `4100`, outcome_unknown / request_timeout,
          // and untagged failures conservative as potentially sent.
          const data = (error as { data?: { reason?: unknown; sent?: unknown } } | null)?.data
          const reason = data?.reason
          const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
          const isWebPopup = state.selectedProvider?.transport === 'web'
          const webPopupUnauthorized = isWebPopup
            && (isDuskError(error, 'unauthorized') || code === ERROR_CODES.UNAUTHORIZED)
          const preDispatchPopupFailure =
            isDuskError(error, 'popup_blocked')
            || isDuskError(error, 'context_changed')
            || reason === 'popup_blocked'
            || reason === 'popup_blocked_cancelled'
            || reason === 'coop_or_popup_closed'
            || reason === 'coop_or_handshake_timeout'
            || reason === 'popup_closed'
            || reason === 'wallet_closed'
            || reason === 'popup_reloaded'
            || reason === 'opener_unreachable'
          walletRejected = isDuskError(error, 'user_rejected')
            || error instanceof WriteBalanceError
            || error instanceof WalletSessionChangedError
            || preDispatchPopupFailure
            || webPopupUnauthorized
            || data?.sent === false
            || code === ERROR_CODES.USER_REJECTED
            || code === ERROR_CODES.REQUEST_PENDING
          throw error
        }
      },
    }
    pendingWrite.current = true

    const controller = new AbortController()
    activeRead.current = controller
    let latest: DuskDomainTxState | null = null
    let stillConfirming: ReturnType<typeof setTimeout> | undefined
    const update = (state: ConfirmationState) => {
      if (state.txId && ['submitted', 'executing'].includes(state.status)) {
        onPendingConfirmation?.({ ...about, state: { ...state, txId: state.txId } })
      }
      if (currentWorkspace()) options.onUpdate?.(state)
    }
    const onUpdate = (state: DuskDomainTxState) => {
      latest = state
      if (state.txId) onBroadcast?.(state)
      if (state.txId && !stillConfirming) stillConfirming = setTimeout(() => {
        if (latest && ['submitted', 'executing'].includes(latest.status)) update({ ...latest, status: 'executing', message: 'Still confirming…' })
      }, 20_000)
      if (nodeUrl && state.txId && ['executed', 'timeout'].includes(state.status)) return
      update(state)
    }
    try {
      let state = await submitDuskDomainWriteCall(app, call, {
        contracts,
        name,
        title,
        ...writeOptions,
        onUpdate,
        allowUnsafePreviewCall: !liveDuskDomainsApp && options.allowUnsafePreviewCall,
      })
      clearTimeout(stillConfirming)
      if (nodeUrl && state.txId && (['executed', 'timeout', 'submitted', 'executing'].includes(state.status))) {
        const submitted = state
        const receipt = await waitForConfirmation(async () => {
          const receipt = await readTransactionReceipt(nodeUrl, submitted.txId!, controller.signal)
          if (!receipt || receipt.status === 'failed') return receipt
          if (indexerClient) {
            const health = await indexerClient.getHealth()
            if (!health.ok || (health.finalizedBlockHeight ?? -1) < receipt.blockHeight) {
              // A blocked collector publishes nothing past its block until it is repaired, so the
              // site can't show this change yet. Pause now and say why, instead of polling on.
              const stale = staleIndexerData(health)
              return stale?.code === 'collector_blocked'
                ? new ConfirmationPause(`Confirmed on chain. Name data stopped updating at block ${stale.blockHeight}, so this page will show the change once it resumes.`)
                : null
            }
          }
          return receipt
        }, (retryConfirmation, pauseReason) => update({ ...submitted, status: 'executing', message: 'Still confirming…', retryConfirmation, ...(pauseReason ? { pauseReason } : {}) }),
        () => update({ ...submitted, status: 'executing', message: 'Still confirming…' }), controller.signal)
        state = { ...submitted, status: receipt.status, message: receipt.message, blockHeight: receipt.blockHeight }
        update(state)
      }
      if (state.status === 'executed') {
        if (currentWorkspace() && typeof window !== 'undefined') window.dispatchEvent(new Event('dusk-domains:write-confirmed'))
        const confirmation = currentWorkspace() && confirmOwnershipWrite?.(name, call, ownershipChange)
        if (confirmation) return { ...state, ownershipConfirmed: await confirmation }
      }
      return state
    } finally {
      clearTimeout(stillConfirming)
      activeRead.current = null
      pendingWrite.current = false
      onPendingConfirmation?.(null)
      if (!walletRequested || walletRejected) onNotBroadcast?.()
    }
  }, [captureSession, chainId, confirmOwnershipWrite, contracts, indexerClient, liveDuskDomainsApp, nodeUrl, onPendingConfirmation, wallet])
  return useMemo(() => {
    function write(...args: Parameters<typeof submit>) { return submit(...args) }
    // Object.assign attaches the click capture; it never invokes the writer or reads refs.
    // eslint-disable-next-line react-hooks/refs
    return Object.assign(write, { captureWorkspace, captureSession })
  }, [submit, captureWorkspace, captureSession])
}
