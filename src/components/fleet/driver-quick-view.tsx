'use client'
import { useEffect, useRef, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, createFuelEntryWithConfirmation, fmtCurrency, fmtNumber, fmtDate } from '@/lib/fleet'
import { useAuth } from '@/lib/store'
import { listOfflineFuelEntries, removeOfflineFuelEntry, saveOfflineFuelEntry, type OfflineFuelEntry } from '@/lib/offline-fuel-queue'
import { Zap, Fuel, Route, Gauge, CheckCircle2, TrendingUp, History, ScanLine, Upload, Sparkles, Loader2, RefreshCw, Trash2, WifiOff, Wifi, AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { LoadError } from './load-error'

const today = () => new Date().toISOString().split('T')[0]

async function compressReceipt(file: File) {
  if (!file.type.startsWith('image/')) throw new Error('Choose a receipt photo (JPG, PNG, or WebP).')
  if (file.size > 15 * 1024 * 1024) throw new Error('Choose a receipt image smaller than 15 MB.')
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare this receipt image.')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()

  const toBlob = (quality: number) => new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not prepare this receipt image.')), 'image/jpeg', quality)
  })
  let blob = await toBlob(0.84)
  if (blob.size > 2 * 1024 * 1024) blob = await toBlob(0.68)
  if (blob.size > 2 * 1024 * 1024) throw new Error('This receipt image is too large. Choose a smaller or clearer photo.')
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read this receipt image.'))
    reader.readAsDataURL(blob)
  })
}

function createFuelRequestId() {
  return crypto.randomUUID()
}

export function DriverQuickView() {
  const { user } = useAuth()
  const [vehicles, setVehicles] = useState<any[]>([])
  const [drivers, setDrivers] = useState<any[]>([])
  const [recent, setRecent] = useState<any[]>([])
  const [loadError, setLoadError] = useState('')
  const [tab, setTab] = useState<'fuel' | 'trip'>('fuel')
  const [scanning, setScanning] = useState(false)
  const [oilMeterSaving, setOilMeterSaving] = useState(false)
  const [receiptName, setReceiptName] = useState('')
  const [scanNotes, setScanNotes] = useState<string[]>([])
  const [scanSummary, setScanSummary] = useState<any | null>(null)
  const [isOnline, setIsOnline] = useState(true)
  const [queuedFuel, setQueuedFuel] = useState<OfflineFuelEntry[]>([])
  const [storageIssue, setStorageIssue] = useState('')
  const [syncingQueue, setSyncingQueue] = useState(false)
  const [sendingQueueId, setSendingQueueId] = useState('')
  const queueLock = useRef(false)
  const receiptInput = useRef<HTMLInputElement>(null)

  // Fuel form
  const [fuelForm, setFuelForm] = useState<any>({
    date: today(), vehicleId: '', driverId: '', odometer: '', liters: '', pricePerLiter: '', totalCost: '', fuelStation: '', invoiceNumber: '', paymentMethod: 'CASH', receiptImage: '',
  })
  // Trip form
  const [tripForm, setTripForm] = useState<any>({
    date: today(), vehicleId: '', driverId: '', startKm: '', endKm: '', customer: '', purpose: '', startLocation: '', endLocation: '',
  })

  const load = async () => {
    setLoadError('')
    try {
      const [v, d, f] = await Promise.all([
        api('/api/vehicles'),
        api('/api/drivers'),
        api('/api/fuel?limit=5'),
      ])
      setVehicles(v.vehicles)
      setDrivers(d.drivers)
      setRecent(f.entries)
      if (v.vehicles[0] && !fuelForm.vehicleId) {
        setFuelForm((prev: any) => ({ ...prev, vehicleId: v.vehicles[0].id, driverId: user?.role === 'DRIVER' ? (d.drivers[0]?.id || '') : (v.vehicles[0].assignedDriverId || '') }))
        setTripForm((prev: any) => ({ ...prev, vehicleId: v.vehicles[0].id, driverId: user?.role === 'DRIVER' ? (d.drivers[0]?.id || '') : (v.vehicles[0].assignedDriverId || ''), startKm: String(v.vehicles[0].currentOdometer) }))
      }
    } catch (e: any) { setLoadError(e.message || 'Please check your connection.') }
  }
  useEffect(() => { load() }, [])

  const refreshQueuedFuel = async () => {
    if (!user?.id) {
      setQueuedFuel([])
      return
    }
    try {
      const entries = await listOfflineFuelEntries(user.id)
      setQueuedFuel(entries)
      setStorageIssue('')
    } catch (error: any) {
      setStorageIssue(error.message || 'Offline storage is unavailable in this browser.')
    }
  }

  const syncQueuedFuel = async () => {
    if (!user?.id || typeof navigator === 'undefined' || !navigator.onLine || queueLock.current) return
    queueLock.current = true
    setSyncingQueue(true)
    let synced = 0
    try {
      const entries = await listOfflineFuelEntries(user.id)
      for (const queued of entries) {
        if (queued.status !== 'pending') continue
        try {
          await api('/api/fuel', { method: 'POST', body: JSON.stringify(queued.payload) })
          await removeOfflineFuelEntry(queued.id)
          synced += 1
        } catch (error: any) {
          if (error.status && error.status >= 400 && error.status < 500) {
            await saveOfflineFuelEntry({
              ...queued,
              status: 'needs-review',
              message: error.body?.error || error.message || 'The server needs you to review this entry.',
              duplicateConfirmationRequired: Boolean(error.body?.duplicateConfirmationRequired),
            })
          } else {
            await saveOfflineFuelEntry({ ...queued, message: 'Waiting for a stable connection. The entry is still saved on this device.' })
          }
          break
        }
      }
      if (synced) {
        toast.success(`${synced} offline fuel ${synced === 1 ? 'entry' : 'entries'} synced`)
        load()
      }
      await refreshQueuedFuel()
    } catch (error: any) {
      setStorageIssue(error.message || 'Could not read saved offline fuel entries.')
    } finally {
      queueLock.current = false
      setSyncingQueue(false)
    }
  }

  const transmitQueuedFuel = async (queued: OfflineFuelEntry, confirmDuplicate = false) => {
    if (!user?.id) {
      toast.error('Sign in to sync this saved fuel entry.')
      return
    }
    if (typeof navigator === 'undefined' || !navigator.onLine) {
      toast.error('No internet connection. The fuel entry is still saved on this device.')
      return
    }
    if (queueLock.current) return
    queueLock.current = true
    setSendingQueueId(queued.id)
    try {
      await api('/api/fuel', {
        method: 'POST',
        body: JSON.stringify({ ...queued.payload, ...(confirmDuplicate ? { confirmDuplicate: true } : {}) }),
      })
      await removeOfflineFuelEntry(queued.id)
      await refreshQueuedFuel()
      toast.success(`Fuel entry synced · ${fmtCurrency(Number(queued.payload.totalCost))}`)
      load()
    } catch (error: any) {
      const needsReview = Boolean(error.status && error.status >= 400 && error.status < 500)
      await saveOfflineFuelEntry({
        ...queued,
        status: needsReview ? 'needs-review' : 'pending',
        message: error.body?.error || error.message || 'Waiting for a stable connection. The entry remains saved.',
        duplicateConfirmationRequired: Boolean(error.body?.duplicateConfirmationRequired),
      })
      await refreshQueuedFuel()
      toast.error(needsReview ? 'Review this saved entry before it can sync.' : 'Could not sync yet. The entry remains saved on this device.')
    } finally {
      queueLock.current = false
      setSendingQueueId('')
    }
  }

  const discardQueuedFuel = async (queued: OfflineFuelEntry) => {
    if (!window.confirm('Delete this unsynced fuel entry from this device?')) return
    try {
      await removeOfflineFuelEntry(queued.id)
      await refreshQueuedFuel()
      toast.success('Saved offline entry deleted')
    } catch (error: any) {
      toast.error(error.message || 'Could not delete the saved entry')
    }
  }

  useEffect(() => {
    if (typeof navigator === 'undefined') return
    const updateNetwork = () => setIsOnline(navigator.onLine)
    updateNetwork()
    void refreshQueuedFuel()
    void syncQueuedFuel()
    window.addEventListener('online', updateNetwork)
    window.addEventListener('offline', updateNetwork)
    window.addEventListener('online', syncQueuedFuel)
    window.addEventListener('focus', syncQueuedFuel)
    const retryTimer = window.setInterval(syncQueuedFuel, 30000)
    return () => {
      window.removeEventListener('online', updateNetwork)
      window.removeEventListener('offline', updateNetwork)
      window.removeEventListener('online', syncQueuedFuel)
      window.removeEventListener('focus', syncQueuedFuel)
      window.clearInterval(retryTimer)
    }
  }, [user?.id])

  const fuelCalc = (() => {
    const enteredLiters = parseFloat(fuelForm.liters) || 0
    const price = parseFloat(fuelForm.pricePerLiter) || 0
    const enteredTotal = parseFloat(fuelForm.totalCost) || 0
    const liters = enteredTotal > 0 && price > 0 ? enteredTotal / price : enteredLiters
    const total = enteredTotal > 0 ? enteredTotal : +(liters * price).toFixed(2)
    const v = vehicles.find(x => x.id === fuelForm.vehicleId)
    const odo = parseFloat(fuelForm.odometer) || 0
    const prev = v?.currentOdometer || 0
    const dist = odo - prev
    return { total, liters, dist, prev }
  })()

  const tripCalc = (() => {
    const s = parseFloat(tripForm.startKm) || 0
    const e = parseFloat(tripForm.endKm) || 0
    return { distance: e - s, valid: e >= s && s > 0 }
  })()

  const scanReceipt = async () => {
    if (!fuelForm.receiptImage) {
      toast.error('Choose a fuel receipt image first')
      return
    }
    setScanning(true)
    setScanNotes([])
    try {
      const { receipt } = await api('/api/fuel/scan', {
        method: 'POST',
        body: JSON.stringify({ image: fuelForm.receiptImage }),
      })
      const currency = String(receipt.currency || '').trim().toUpperCase()
      const isSar = !currency || ['SAR', 'SR', 'ر.س', 'ريال', 'ريال سعودي'].includes(currency)
      const totalPaid = Number(receipt.totalPaid)
      const extractedLiters = Number(receipt.liters)
      const printedUnitPrice = Number(receipt.pricePerLiter)
      const hasTotal = Number.isFinite(totalPaid) && totalPaid > 0
      const hasPrintedUnitPrice = Number.isFinite(printedUnitPrice) && printedUnitPrice > 0
      const hasExtractedLiters = Number.isFinite(extractedLiters) && extractedLiters > 0
      const liters = hasExtractedLiters
        ? extractedLiters
        : isSar && hasTotal && hasPrintedUnitPrice ? totalPaid / printedUnitPrice : NaN
      const litersWereCalculated = !hasExtractedLiters && Number.isFinite(liters) && liters > 0
      const pricePerLiter = isSar && liters > 0
        ? (hasExtractedLiters && hasTotal ? totalPaid / liters : printedUnitPrice)
        : null
      const notes = Array.isArray(receipt.reviewNotes) ? receipt.reviewNotes.filter(Boolean) : []
      if (!isSar) notes.unshift(`This receipt is in ${receipt.currency}; enter the SAR amount manually.`)
      if (!Number.isFinite(liters) || liters <= 0) notes.unshift('Fuel quantity could not be calculated. Check the bill and enter liters manually.')
      else if (litersWereCalculated) notes.unshift(`Liters calculated from total paid ÷ price per liter (${totalPaid.toFixed(2)} ÷ ${printedUnitPrice.toFixed(3)}). Verify the result.`)
      if (hasExtractedLiters && hasTotal && hasPrintedUnitPrice && Math.abs(printedUnitPrice * liters - totalPaid) > 0.1) {
        notes.push('Price per liter was calculated from the final receipt total and liters so the recorded cost matches the bill.')
      }
      setFuelForm((current: any) => ({
        ...current,
        date: receipt.date || current.date,
        liters: isSar && Number.isFinite(liters) && liters > 0 ? liters.toFixed(3) : current.liters,
        pricePerLiter: pricePerLiter && pricePerLiter > 0 ? pricePerLiter.toFixed(4) : current.pricePerLiter,
        totalCost: isSar && hasTotal ? totalPaid.toFixed(2) : isSar && liters > 0 && pricePerLiter != null && pricePerLiter > 0 ? (liters * pricePerLiter).toFixed(2) : current.totalCost,
        fuelStation: receipt.merchantName || current.fuelStation,
        invoiceNumber: receipt.invoiceNumber || current.invoiceNumber,
        paymentMethod: receipt.paymentMethod || current.paymentMethod,
      }))
      setScanNotes(notes)
      setScanSummary(receipt)
      toast.success('Bill scanned. Review every suggested value before submitting.')
    } catch (error: any) {
      toast.error(error.message || 'Could not read this receipt')
    } finally {
      setScanning(false)
    }
  }

  const resetOilMeter = async () => {
    const odometer = Number(fuelForm.odometer)
    if (!fuelForm.vehicleId || !String(fuelForm.odometer).trim() || !Number.isFinite(odometer) || odometer < 0) {
      toast.error('Enter the current odometer reading first')
      return
    }

    const vehicle = vehicles.find(item => item.id === fuelForm.vehicleId)
    const vehicleName = vehicle?.vehicleNumber || 'this vehicle'
    if (!window.confirm(`Confirm the oil change for ${vehicleName} at ${fmtNumber(odometer)} km? This resets the oil-service reminder only; it will not reset the vehicle’s lifetime odometer.`)) return

    setOilMeterSaving(true)
    try {
      await api(`/api/vehicles/${fuelForm.vehicleId}/oil-change`, {
        method: 'POST',
        body: JSON.stringify({ odometer }),
      })
      toast.success(`Oil-service reminder reset at ${fmtNumber(odometer)} km`)
      load()
    } catch (error: any) {
      toast.error(error.message || 'Could not reset the oil-service reminder')
    } finally {
      setOilMeterSaving(false)
    }
  }

  const clearFuelDraft = () => {
    setFuelForm((current: any) => ({ ...current, odometer: '', liters: '', pricePerLiter: '', totalCost: '', fuelStation: '', invoiceNumber: '', notes: '', receiptImage: '', paymentMethod: 'CASH' }))
    setReceiptName('')
    setScanNotes([])
    setScanSummary(null)
  }

  const submitFuel = async () => {
    if (!user?.id) {
      toast.error('Sign in before saving a fuel entry.')
      return
    }
    if (!fuelForm.vehicleId || !fuelForm.odometer || !fuelForm.pricePerLiter || !fuelCalc.total || !fuelCalc.liters) {
      toast.error('Enter the odometer, price per liter, and total cost')
      return
    }
    const clientRequestId = createFuelRequestId()
    const queued: OfflineFuelEntry = {
      id: clientRequestId,
      userId: user.id,
      createdAt: new Date().toISOString(),
      status: 'pending',
      payload: {
        ...fuelForm,
        liters: fuelCalc.liters,
        totalCost: fuelCalc.total,
        userId: user.id,
        clientRequestId,
      },
    }
    try {
      await saveOfflineFuelEntry(queued)
    } catch (storageError: any) {
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        try {
          const created = await createFuelEntryWithConfirmation(queued.payload as Record<string, any>)
          if (!created) return
          toast.success(`Fuel logged · ${fmtCurrency(fuelCalc.total)}`)
          clearFuelDraft()
          load()
          return
        } catch (error: any) {
          toast.error(error.message || 'Could not save the fuel entry.')
          return
        }
      }
      toast.error(storageError.message || 'Could not save this entry for offline sync.')
      return
    }

    await refreshQueuedFuel()
    clearFuelDraft()
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      await transmitQueuedFuel(queued)
    } else {
      toast.success('Fuel entry saved on this device. It will sync when internet returns.')
    }
  }

  const submitTrip = async () => {
    if (!tripForm.vehicleId || !tripForm.startKm || !tripForm.endKm) {
      toast.error('Please fill all required fields')
      return
    }
    if (!tripCalc.valid) { toast.error('End KM must be greater than Start KM'); return }
    try {
      await api('/api/trips', { method: 'POST', body: JSON.stringify({ ...tripForm, userId: user?.id }) })
      toast.success(`Trip logged · ${fmtNumber(tripCalc.distance)} km`)
      setTripForm({ ...tripForm, startKm: tripForm.endKm, endKm: '', customer: '', purpose: '', startLocation: '', endLocation: '' })
      load()
    } catch (e: any) { toast.error(e.message) }
  }

  return (
    <div className="w-full min-w-0 space-y-6 max-w-4xl mx-auto">
      {loadError && <LoadError message={loadError} onRetry={load} />}
      <Card className="bg-gradient-to-br from-emerald-50 to-emerald-100/50 dark:from-emerald-950/40 dark:to-emerald-900/20 border-emerald-200 dark:border-emerald-900">
        <CardContent className="p-4 sm:p-5 flex items-center gap-3 sm:gap-4">
          <div className="size-12 rounded-xl bg-emerald-600 text-white grid place-items-center">
            <Zap className="size-6" />
          </div>
          <div>
            <div className="font-bold text-lg">Driver Quick Entry</div>
            <div className="text-sm text-muted-foreground">Log fuel or trip in under 10 seconds — no clutter, just the essentials.</div>
          </div>
        </CardContent>
      </Card>

      {(queuedFuel.length > 0 || storageIssue || !isOnline) && (
        <Card className="border-amber-200 dark:border-amber-900">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  {isOnline ? <Wifi className="size-4 text-emerald-600" /> : <WifiOff className="size-4 text-amber-600" />}
                  Offline fuel entries
                  {queuedFuel.length > 0 && <Badge variant="secondary">{queuedFuel.length} waiting</Badge>}
                </CardTitle>
                <CardDescription>
                  {isOnline ? 'Saved entries sync automatically while this app is open.' : 'No connection. Entries stay saved on this device until internet returns.'}
                </CardDescription>
              </div>
              {queuedFuel.some(entry => entry.status === 'pending') && (
                <Button type="button" variant="outline" size="sm" onClick={syncQueuedFuel} disabled={!isOnline || syncingQueue}>
                  <RefreshCw className={`mr-2 size-4 ${syncingQueue ? 'animate-spin' : ''}`} />
                  {syncingQueue ? 'Syncing…' : 'Sync now'}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {storageIssue && <div className="flex items-center gap-2 text-sm text-rose-600"><AlertCircle className="size-4" />{storageIssue}</div>}
            {queuedFuel.map(entry => (
              <div key={entry.id} className="flex flex-col gap-2 rounded-md border bg-background p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span>{entry.payload.date ? fmtDate(String(entry.payload.date)) : 'Fuel entry'}</span>
                    <span>·</span>
                    <span>{fmtCurrency(Number(entry.payload.totalCost))}</span>
                    <Badge variant={entry.status === 'needs-review' ? 'destructive' : 'outline'}>
                      {entry.status === 'needs-review' ? 'Needs review' : 'Pending'}
                    </Badge>
                  </div>
                  {entry.message && <div className="mt-1 text-xs text-muted-foreground">{entry.message}</div>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {entry.status === 'needs-review' && (
                    <Button type="button" size="sm" variant="outline" disabled={!isOnline || Boolean(sendingQueueId)} onClick={() => transmitQueuedFuel(entry, entry.duplicateConfirmationRequired)}>
                      {entry.duplicateConfirmationRequired ? 'Confirm duplicate' : 'Retry'}
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="ghost" disabled={Boolean(sendingQueueId)} onClick={() => discardQueuedFuel(entry)} aria-label="Delete saved offline fuel entry">
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Tab toggle */}
      <div className="flex gap-2 p-1 bg-muted rounded-lg w-fit">
        <button
          onClick={() => setTab('fuel')}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${tab === 'fuel' ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}
        >
          <Fuel className="size-4" /> Fuel Entry
        </button>
        <button
          onClick={() => setTab('trip')}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${tab === 'trip' ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}
        >
          <Route className="size-4" /> Trip Entry
        </button>
      </div>

      {tab === 'fuel' ? (
        <Card>
          <CardHeader><CardTitle className="text-base">Log Fuel Fill</CardTitle>
            <CardDescription>Scan a fuel bill to fill the details, then check them before saving.</CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4 p-4 sm:p-6">
            <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400"><ScanLine className="size-4" /></div>
                <div>
                  <div className="text-sm font-semibold">AI bill scanning</div>
                  <div className="text-xs text-muted-foreground">Upload a Gulf, Purein, or other fuel receipt in English or Arabic. AI sends the photo to Vercel AI Gateway to read it. Review every suggestion before submitting.</div>
                </div>
              </div>
              <input ref={receiptInput} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={async e => {
                const input = e.currentTarget
                const file = input.files?.[0]
                input.value = ''
                if (!file) return
                try {
                  const receiptImage = await compressReceipt(file)
                  setFuelForm((current: any) => ({ ...current, receiptImage }))
                  setReceiptName(file.name)
                  setScanNotes([])
                  setScanSummary(null)
                } catch (error: any) {
                  toast.error(error.message || 'Could not read this receipt image')
                }
              }} />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" onClick={() => receiptInput.current?.click()} disabled={scanning}>
                  <Upload className="mr-2 size-4" /> {fuelForm.receiptImage ? 'Change receipt photo' : 'Choose receipt photo'}
                </Button>
                <Button type="button" onClick={scanReceipt} disabled={!fuelForm.receiptImage || scanning} className="bg-emerald-600 hover:bg-emerald-700">
                  {scanning ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
                  {scanning ? 'Reading bill…' : 'Scan bill'}
                </Button>
                {receiptName && <span className="text-xs text-muted-foreground">{receiptName}</span>}
              </div>
              {fuelForm.receiptImage && <div className="flex items-start gap-3 rounded-md bg-background p-2">
                <img src={fuelForm.receiptImage} alt="Selected fuel receipt" className="max-h-40 max-w-28 rounded border object-contain" />
                <div className="space-y-1 text-xs text-muted-foreground">
                  <div>Receipt photo will be attached when you submit the fuel entry.</div>
                  <div>The scan only suggests values; nothing is saved until you submit.</div>
                </div>
              </div>}
              {scanSummary && <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs dark:border-emerald-900 dark:bg-emerald-950/30">
                <div className="font-semibold text-emerald-800 dark:text-emerald-300">Receipt scan result — verify against the photo</div>
                {scanSummary.totalPaid != null && <div className="mt-1">Final total: {Number(scanSummary.totalPaid).toFixed(2)} {scanSummary.currency || ''}{scanSummary.vatAmount != null ? ` · VAT ${Number(scanSummary.vatAmount).toFixed(2)}${scanSummary.vatRate != null ? ` (${Number(scanSummary.vatRate)}%)` : ''}` : ''}</div>}
                {scanNotes.map((note, index) => <div key={index} className="mt-1">• {note}</div>)}
              </div>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5"><Label className="text-xs">Date</Label><Input type="date" value={fuelForm.date} onChange={e => setFuelForm({ ...fuelForm, date: e.target.value })} /></div>
              <div className="space-y-1.5"><Label className="text-xs">Vehicle</Label>
                <Select value={fuelForm.vehicleId} onValueChange={v => {
                  const veh = vehicles.find(x => x.id === v)
                  setFuelForm({ ...fuelForm, vehicleId: v, driverId: user?.role === 'DRIVER' ? (drivers[0]?.id || fuelForm.driverId) : (veh?.assignedDriverId || fuelForm.driverId), odometer: veh ? String(veh.currentOdometer) : fuelForm.odometer })
                }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{vehicles.map(v => <SelectItem key={v.id} value={v.id}>{v.vehicleNumber}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 col-span-1 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs" htmlFor="driver-fuel-odometer">Odometer Reading (km)</Label>
                  {user?.role === 'DRIVER' && (
                    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={resetOilMeter} disabled={oilMeterSaving}>
                      {oilMeterSaving ? 'Saving…' : 'Reset oil meter'}
                    </Button>
                  )}
                </div>
                <Input id="driver-fuel-odometer" type="number" min="0" value={fuelForm.odometer} onChange={e => setFuelForm({ ...fuelForm, odometer: e.target.value })} placeholder={`Previous: ${fuelCalc.prev}`} />
                <div className="text-[10px] text-muted-foreground">Resets the oil-service reminder at this reading; the lifetime odometer stays unchanged.</div>
              </div>
              <div className="space-y-1.5"><Label className="text-xs">Total Cost (SAR) *</Label><Input type="number" min="0" step="0.01" value={fuelForm.totalCost} onChange={e => setFuelForm({ ...fuelForm, totalCost: e.target.value })} placeholder="100.00" /></div>
              <div className="space-y-1.5"><Label className="text-xs">Price / Liter (SAR) *</Label><Input type="number" min="0" step="0.0001" value={fuelForm.pricePerLiter} onChange={e => setFuelForm({ ...fuelForm, pricePerLiter: e.target.value })} placeholder="2.33" /></div>
              <div className="col-span-1 sm:col-span-2 -mt-2 text-xs text-muted-foreground">Liters are calculated automatically from total cost ÷ price per liter.</div>
              <div className="space-y-1.5 col-span-1 sm:col-span-2"><Label className="text-xs">Fuel Station (optional)</Label><Input value={fuelForm.fuelStation} onChange={e => setFuelForm({ ...fuelForm, fuelStation: e.target.value })} placeholder="Aramco - Olaya" /></div>
              <div className="space-y-1.5"><Label className="text-xs">Invoice Number</Label><Input value={fuelForm.invoiceNumber} onChange={e => setFuelForm({ ...fuelForm, invoiceNumber: e.target.value })} placeholder="From receipt" /></div>
              <div className="space-y-1.5"><Label className="text-xs">Payment Method</Label>
                <Select value={fuelForm.paymentMethod} onValueChange={v => setFuelForm({ ...fuelForm, paymentMethod: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{['CASH', 'CARD', 'BANK_TRANSFER', 'FLEET_CARD', 'UPI', 'OTHER'].map(method => <SelectItem key={method} value={method}>{method.replace('_', ' ')}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3 p-3 sm:p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
              <div className="text-center">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Distance</div>
                <div className="text-lg font-bold font-mono">{fmtNumber(fuelCalc.dist)} km</div>
              </div>
              <div className="text-center">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Total Cost</div>
                <div className="text-lg font-bold font-mono text-emerald-700 dark:text-emerald-400">{fmtCurrency(fuelCalc.total)}</div>
              </div>
              <div className="text-center">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">KM/L</div>
                <div className="text-lg font-bold font-mono">{fuelCalc.dist > 0 && fuelCalc.liters > 0 ? fmtNumber(fuelCalc.dist / fuelCalc.liters, 2) : '—'}</div>
              </div>
            </div>

            <Button onClick={submitFuel} className="w-full bg-emerald-600 hover:bg-emerald-700" size="lg">
              <CheckCircle2 className="size-4 mr-2" /> Submit Fuel Entry
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader><CardTitle className="text-base">Log Trip</CardTitle>
            <CardDescription>Just date, start KM, end KM — and we auto-calculate distance.</CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4 p-4 sm:p-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5"><Label className="text-xs">Date</Label><Input type="date" value={tripForm.date} onChange={e => setTripForm({ ...tripForm, date: e.target.value })} /></div>
              <div className="space-y-1.5"><Label className="text-xs">Vehicle</Label>
                <Select value={tripForm.vehicleId} onValueChange={v => {
                  const veh = vehicles.find(x => x.id === v)
                  setTripForm({ ...tripForm, vehicleId: v, driverId: user?.role === 'DRIVER' ? (drivers[0]?.id || tripForm.driverId) : (veh?.assignedDriverId || tripForm.driverId), startKm: veh ? String(veh.currentOdometer) : tripForm.startKm })
                }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{vehicles.map(v => <SelectItem key={v.id} value={v.id}>{v.vehicleNumber}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label className="text-xs">Starting KM</Label><Input type="number" value={tripForm.startKm} onChange={e => setTripForm({ ...tripForm, startKm: e.target.value })} /></div>
              <div className="space-y-1.5"><Label className="text-xs">Ending KM</Label><Input type="number" value={tripForm.endKm} onChange={e => setTripForm({ ...tripForm, endKm: e.target.value })} /></div>
              <div className="space-y-1.5"><Label className="text-xs">Customer</Label><Input value={tripForm.customer} onChange={e => setTripForm({ ...tripForm, customer: e.target.value })} placeholder="Almarai Co." /></div>
              <div className="space-y-1.5"><Label className="text-xs">Purpose</Label><Input value={tripForm.purpose} onChange={e => setTripForm({ ...tripForm, purpose: e.target.value })} placeholder="Delivery" /></div>
              <div className="space-y-1.5"><Label className="text-xs">Start Location</Label><Input value={tripForm.startLocation} onChange={e => setTripForm({ ...tripForm, startLocation: e.target.value })} placeholder="Riyadh HQ" /></div>
              <div className="space-y-1.5"><Label className="text-xs">End Location</Label><Input value={tripForm.endLocation} onChange={e => setTripForm({ ...tripForm, endLocation: e.target.value })} placeholder="Olaya" /></div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 sm:p-4 rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900">
              <div className="text-center">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Distance</div>
                <div className="text-2xl font-bold font-mono text-sky-700 dark:text-sky-400">{fmtNumber(tripCalc.distance)} km</div>
              </div>
              <div className="text-center">
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Status</div>
                <div className="text-sm font-medium">{tripCalc.valid || (!tripForm.startKm && !tripForm.endKm) ? <span className="text-emerald-600">Ready</span> : <span className="text-rose-600">End KM must be ≥ Start KM</span>}</div>
              </div>
            </div>

            <Button onClick={submitTrip} className="w-full bg-sky-600 hover:bg-sky-700" size="lg">
              <CheckCircle2 className="size-4 mr-2" /> Submit Trip
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Recent activity */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><History className="size-4" /> Recent Fuel Entries</CardTitle></CardHeader>
        <CardContent className="p-0">
          {recent.length === 0 ? (
            <div className="p-6 text-center text-muted-foreground text-sm">No recent entries</div>
          ) : (
            <div className="divide-y">
              {recent.map(e => (
                <div key={e.id} className="flex items-center justify-between p-3 hover:bg-muted/50">
                  <div className="flex items-center gap-3">
                    <div className="size-9 rounded-lg bg-orange-100 dark:bg-orange-950 text-orange-700 dark:text-orange-400 grid place-items-center">
                      <Fuel className="size-4" />
                    </div>
                    <div>
                      <div className="text-sm font-medium">{e.vehicle?.vehicleNumber} · {fmtNumber(e.liters, 1)} L</div>
                      <div className="text-xs text-muted-foreground">{fmtDate(e.date)} · {e.fuelStation || 'No station'}</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold">{fmtCurrency(e.totalCost)}</div>
                    {e.kmPerLiter && <div className="text-xs text-muted-foreground">{fmtNumber(e.kmPerLiter, 2)} km/L</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
