import { useState } from 'react'
import { useStore, useT } from '../store'

/**
 * v1.9: the LAN pairing prompt. Pairing is two-sided: both users see
 * the same 6-digit code (derived from the X25519 shared secret) and
 * both must accept. Rejecting (or the 5-minute expiry) drops the
 * handshake and no secret is stored.
 */
export default function LanPairDialog(): React.JSX.Element | null {
  const t = useT()
  const req = useStore((s) => s.lanPairRequest)
  const acceptLanPair = useStore((s) => s.acceptLanPair)
  const rejectLanPair = useStore((s) => s.rejectLanPair)
  const [busy, setBusy] = useState(false)
  if (!req) return null

  const accept = (): void => {
    setBusy(true)
    void acceptLanPair().finally(() => setBusy(false))
  }
  const reject = (): void => {
    setBusy(true)
    void rejectLanPair().finally(() => setBusy(false))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-[10vh]"
      data-testid="lan-pair-dialog"
      role="dialog"
      aria-label={t('lan.pairTitle')}
    >
      <div className="card w-full max-w-[440px] p-5 shadow-2xl">
        <div className="text-[16px] font-semibold leading-tight">{t('lan.pairTitle')}</div>
        <p className="mt-2 text-[13px] text-[var(--muted)]">
          {req.direction === 'incoming'
            ? t('lan.pairIncoming', { name: req.displayName })
            : t('lan.pairOutgoing', { name: req.displayName })}
        </p>
        <p className="mt-1 text-[12px] text-[var(--muted)]">
          {req.host}:{req.port}
        </p>
        <div
          className="mt-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-3 text-center font-mono text-[28px] font-semibold tracking-[0.3em] tabular-nums"
          data-testid="lan-pair-code"
        >
          {req.sas}
        </div>
        <p className="mt-2 text-[12px] text-[var(--muted)]">{t('lan.pairCodeHint')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-ghost" disabled={busy} onClick={reject}>
            {t('lan.pairReject')}
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={accept}>
            {t('lan.pairAccept')}
          </button>
        </div>
      </div>
    </div>
  )
}
