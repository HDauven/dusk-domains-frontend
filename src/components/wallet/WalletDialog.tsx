import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { AddressChip } from '../ui/AddressChip'
import { duskWalletInstallUrl } from '../../app/appConstants'
import { walletActionLabel, type WalletConnectionStatus } from '../../features/wallet/walletStatus'

export function WalletDialog({ open, busy, error, status, address, onClose, onConnect, onDisconnect, onReferrals }: {
  open: boolean
  busy: boolean
  error: string
  status: WalletConnectionStatus
  address: string
  onClose: () => void
  onConnect: () => void
  onDisconnect: () => void
  onReferrals: () => void
}) {
  const connected = status === 'connected'
  return <Dialog open={open} onClose={onClose} labelledBy="wallet-heading" loading={busy} className="wallet-dialog">
    <h2 id="wallet-heading">{connected ? 'Your wallet' : walletActionLabel(status)}</h2>
    {connected ? <AddressChip value={address} /> : <p>{busy ? 'Continue in Dusk Wallet.' : status === 'wrong-network' ? 'Switch your wallet to this app’s network.' : status === 'locked' ? 'Unlock your wallet to continue.' : 'Connect Dusk Wallet to manage your names.'}</p>}
    {error ? <p role="alert">{error}</p> : null}
    <div className="wallet-dialog-actions">
      {connected ? <>
        <Button disabled={busy} onClick={onReferrals}>Referrals</Button>
        <Button disabled={busy} onClick={onDisconnect}>Disconnect</Button>
      </> : <>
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
