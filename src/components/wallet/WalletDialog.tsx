import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { AddressChip } from '../ui/AddressChip'
import { duskWalletInstallUrl } from '../../app/appConstants'
import { walletActionLabel, type WalletConnectionStatus } from '../../features/wallet/walletStatus'
import type { DuskProviderInfo } from '../../names/internal'

const WALLET_TRANSPORT_LABEL: Record<string, string> = {
  extension: 'Browser extension',
  web: 'Web wallet',
  mobile: 'Mobile wallet',
}

function walletChoiceMeta(choice: DuskProviderInfo, countsByTransport: Map<string, number>) {
  const effectiveTransport = choice.transport ?? 'extension'
  const label = WALLET_TRANSPORT_LABEL[effectiveTransport]
  if (!label) return choice.rdns || 'Available'
  return (countsByTransport.get(effectiveTransport) ?? 0) > 1 && choice.rdns
    ? `${label} · ${choice.rdns}`
    : label
}

export function WalletDialog({
  open,
  busy,
  error,
  status,
  address,
  choices = [],
  preferredMissing,
  onClose,
  onConnect,
  onSelectProvider,
  onDisconnect,
  onReferrals,
}: {
  open: boolean
  busy: boolean
  error: string
  status: WalletConnectionStatus
  address: string
  choices?: DuskProviderInfo[]
  preferredMissing?: boolean
  onClose: () => void
  onConnect: () => void
  onSelectProvider?: (providerId: string) => void
  onDisconnect: () => void
  onReferrals: () => void
}) {
  const connected = status === 'connected'
  const showChooser = !connected && choices.length > 0 && Boolean(onSelectProvider)
  const countsByTransport = new Map<string, number>()
  if (showChooser) {
    for (const choice of choices) {
      const effectiveTransport = choice.transport ?? 'extension'
      countsByTransport.set(effectiveTransport, (countsByTransport.get(effectiveTransport) ?? 0) + 1)
    }
  }
  const previousMissing = preferredMissing ?? choices.length === 1
  const heading = connected ? 'Your wallet' : showChooser ? 'Choose a wallet' : walletActionLabel(status)
  const subtitle = busy
    ? 'Continue in Dusk Wallet.'
    : showChooser
      ? (previousMissing ? 'Your previous wallet isn’t available. Choose a wallet to continue.' : 'Choose how to connect to Dusk Domains.')
      : status === 'wrong-network'
        ? 'Switch your wallet to this app’s network.'
        : status === 'locked'
          ? 'Unlock your wallet to continue.'
          : 'Connect Dusk Wallet to manage your names.'

  return <Dialog open={open} onClose={onClose} labelledBy="wallet-heading" loading={busy} className="wallet-dialog">
    <h2 id="wallet-heading">{heading}</h2>
    {connected ? <AddressChip value={address} /> : <p>{subtitle}</p>}
    {error ? <p role="alert">{error}</p> : null}
    {showChooser ? (
      <div className="wallet-dialog-choices">
        {choices.map((choice) => (
          <Button
            key={choice.uuid}
            className="wallet-choice"
            disabled={busy}
            onClick={() => onSelectProvider?.(choice.uuid)}
          >
            <span className="wallet-choice-name">{choice.name}</span>
            <span className="wallet-choice-meta">{walletChoiceMeta(choice, countsByTransport)}</span>
          </Button>
        ))}
      </div>
    ) : null}
    <div className="wallet-dialog-actions">
      {connected ? <>
        <Button disabled={busy} onClick={onReferrals}>Referrals</Button>
        <Button disabled={busy} onClick={onDisconnect}>Disconnect</Button>
      </> : showChooser ? null : <>
        {status === 'missing' ? <a className="button button-primary" href={duskWalletInstallUrl} target="_blank" rel="noreferrer">Install Dusk Wallet</a> : null}
        <Button variant="primary" disabled={busy} onClick={onConnect}>{busy ? 'Waiting for wallet…' : status === 'missing' ? 'Try again' : walletActionLabel(status)}</Button>
      </>}
      <Button variant="quiet" disabled={busy} onClick={onClose}>Close</Button>
    </div>
  </Dialog>
}

export function PopupBlockedDialog({ open, onOpen, onCancel }: {
  open: boolean
  onOpen: () => void
  onCancel: () => void
}) {
  return <Dialog open={open} onClose={onCancel} labelledBy="popup-blocked-heading" className="wallet-dialog">
    <h2 id="popup-blocked-heading">Continue in Dusk Wallet</h2>
    <p>Your browser blocked the Dusk Wallet window. Click below to open it and finish your request.</p>
    <div className="wallet-dialog-actions">
      <Button variant="primary" onClick={onOpen}>Continue in Dusk Wallet</Button>
      <Button variant="quiet" onClick={onCancel}>Cancel</Button>
    </div>
  </Dialog>
}
