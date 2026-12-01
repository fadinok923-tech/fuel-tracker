'use client'
import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { api, fmtCurrency, fmtNumber } from '@/lib/fleet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Calendar as DateCalendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CalendarDays } from 'lucide-react'
import { toast } from 'sonner'
import { LoadError } from './load-error'
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
} from 'recharts'

const CHART_COLORS = ['#10b981', '#0ea5e9', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#ec4899', '#84cc16']

function getCurrentMonthRange() {
  const now = new Date()
  const dateValue = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return {
    from: dateValue(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: dateValue(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  }
}

function parseLocalDate(value: string) {
  if (!value) return undefined
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day, 12)
}

function formatLocalDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function AnalyticsDatePicker({
  id,
  label,
  value,
  onChange,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = parseLocalDate(value)

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            aria-label={`${label} date: ${selected ? selected.toLocaleDateString() : 'not selected'}`}
            aria-expanded={open}
            className="h-9 w-full justify-start gap-2 px-3 text-left font-normal sm:w-40"
          >
            <CalendarDays className="size-4 text-muted-foreground" />
            <span className="truncate">
              {selected ? selected.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Select date'}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <DateCalendar
            mode="single"
            selected={selected}
            defaultMonth={selected}
            onSelect={date => {
              if (date) {
                onChange(formatLocalDate(date))
                setOpen(false)
              }
            }}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}

interface Analytics {
  monthly: Array<{ month: string; year: number; fuelCost: number; maintenanceCost: number; km: number; avgKmL: number; fuelLiters: number }>
  vehicleComparison: Array<{ id: string; vehicleNumber: string; vehicleName: string; fuelCost: number; maintenanceCost: number; repairCost: number; insuranceCost: number; registrationCost: number; totalCost: number; annualCost: number; km: number; costPerKm: number; liters: number; kmL: number }>
  monthlyVehicleCosts: Array<Record<string, string | number>>
  driverComparison: Array<{ driverName: string; vehicleNumber: string | null; trips: number; km: number; fuelCost: number; kmL: number }>
  fuelStationDist: Array<{ station: string; cost: number }>
  maintenanceByType: Array<{ type: string; amount: number }>
  fuelPriceHistory: Array<{ month: string; averagePrice: number; entries: number }>
  fuelBudget: { amount: number; spent: number; month: string }
}

export function AnalyticsView() {
  const [data, setData] = useState<Analytics | null>(null)
  const [months, setMonths] = useState('6')
  const [customDraft, setCustomDraft] = useState(getCurrentMonthRange)
  const [customRange, setCustomRange] = useState(getCurrentMonthRange)
  const [budget, setBudget] = useState('')
  const [savingBudget, setSavingBudget] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    const query = months === 'custom'
      ? new URLSearchParams({ from: customRange.from, to: customRange.to }).toString()
      : new URLSearchParams({ months }).toString()
    api(`/api/analytics?${query}`)
      .then((next: Analytics) => { if (active) { setData(next); setBudget(String(next.fuelBudget.amount || '')) } })
      .catch((e: any) => { if (active) setError(e.message || 'Could not load analytics.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [months, customRange.from, customRange.to, reloadKey])

  const customMonthCount = (() => {
    const start = parseLocalDate(customDraft.from)
    const end = parseLocalDate(customDraft.to)
    return start && end ? (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() + 1 : 0
  })()
  const customRangeError = customDraft.from > customDraft.to
    ? 'The start date must be on or before the end date.'
    : customMonthCount > 120
      ? 'Choose a date range of 10 years or less.'
      : ''

  const analyticsUrl = () => {
    const query = months === 'custom'
      ? new URLSearchParams({ from: customRange.from, to: customRange.to }).toString()
      : new URLSearchParams({ months }).toString()
    return `/api/analytics?${query}`
  }

  const saveBudget = async () => {
    setSavingBudget(true)
    try {
      await api('/api/fuel-budget', { method: 'PUT', body: JSON.stringify({ amount: Number(budget) }) })
      const next = await api(analyticsUrl())
      setData(next)
      toast.success('Monthly fuel budget saved')
    } catch (error: any) {
      toast.error(error.message || 'Could not save the budget')
    } finally {
      setSavingBudget(false)
    }
  }

  if (!data && loading) return <div className="space-y-4"><Skeleton className="h-80" /><Skeleton className="h-80" /></div>
  if (!data && error) return <LoadError message={error} onRetry={() => setReloadKey(key => key + 1)} />
  if (!data) return null

  const radarData = data.vehicleComparison.map(v => ({ vehicle: v.vehicleNumber, km: v.km, kmL: v.kmL, cost: v.totalCost / 100 }))

  return (
    <div className="space-y-6">
      {error && <LoadError message={error} onRetry={() => setReloadKey(key => key + 1)} />}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div className="text-sm text-muted-foreground">Time range</div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Select value={months} onValueChange={setMonths}>
            <SelectTrigger className="w-full sm:w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="3">Last 3 months</SelectItem>
              <SelectItem value="6">Last 6 months</SelectItem>
              <SelectItem value="12">Last 12 months</SelectItem>
              <SelectItem value="custom">Custom date range</SelectItem>
            </SelectContent>
          </Select>
          {months === 'custom' && <>
            <AnalyticsDatePicker id="analytics-from" label="From" value={customDraft.from} onChange={from => setCustomDraft(range => ({ ...range, from }))} />
            <AnalyticsDatePicker id="analytics-to" label="To" value={customDraft.to} onChange={to => setCustomDraft(range => ({ ...range, to }))} />
            <Button type="button" onClick={() => setCustomRange({ ...customDraft })} disabled={!!customRangeError} className="h-9">
              Apply dates
            </Button>
          </>}
        </div>
        {months === 'custom' && customRangeError && <p role="alert" className="w-full text-xs text-destructive">{customRangeError}</p>}
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Monthly Fuel Budget</CardTitle><CardDescription>{data.fuelBudget.month} · {fmtCurrency(data.fuelBudget.spent)} spent</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="fuel-budget">Budget (SAR)</Label><Input id="fuel-budget" type="number" min="0" step="100" value={budget} onChange={e => setBudget(e.target.value)} placeholder="Set this month’s fuel budget" /></div>
            {data.fuelBudget.amount > 0 && <div className="text-sm text-muted-foreground">{Math.min(100, data.fuelBudget.spent / data.fuelBudget.amount * 100).toFixed(0)}% used · {fmtCurrency(Math.max(0, data.fuelBudget.amount - data.fuelBudget.spent))} remaining</div>}
            <Button onClick={saveBudget} disabled={savingBudget || budget === ''}>{savingBudget ? 'Saving…' : 'Save monthly budget'}</Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="text-base">Fuel Price History</CardTitle><CardDescription>Weighted average purchase price per litre (SAR)</CardDescription></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={data.fuelPriceHistory}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                <XAxis dataKey="month" tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                <Tooltip formatter={(v: any) => `${fmtCurrency(v)} / L`} />
                <Line type="monotone" dataKey="averagePrice" stroke="#0ea5e9" strokeWidth={2.5} dot={{ r: 4 }} name="SAR/L" />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Monthly Operating Expense by Vehicle</CardTitle><CardDescription>Fuel and service costs compared across the selected months (SAR)</CardDescription></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={data.monthlyVehicleCosts}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
              <XAxis dataKey="month" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
              <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
              <Tooltip formatter={(v: any) => fmtCurrency(v)} />
              <Legend />
              {data.vehicleComparison.map((v, i) => <Bar key={v.id} dataKey={v.vehicleNumber} stackId="monthly" fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Complete Vehicle Operating Cost</CardTitle><CardDescription>Selected period totals, cost per kilometre, and actual trailing 12-month cost (SAR)</CardDescription></CardHeader>
        <CardContent className="p-0"><div className="overflow-x-auto"><Table>
          <TableHeader><TableRow><TableHead>Vehicle</TableHead><TableHead className="text-right">Fuel</TableHead><TableHead className="text-right">Maintenance</TableHead><TableHead className="text-right">Repairs</TableHead><TableHead className="text-right">Insurance</TableHead><TableHead className="text-right">Registration</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">SAR/km</TableHead><TableHead className="text-right">12-month cost</TableHead></TableRow></TableHeader>
          <TableBody>{data.vehicleComparison.map(v => <TableRow key={v.id}><TableCell className="font-medium">{v.vehicleNumber} · {v.vehicleName}</TableCell><TableCell className="text-right">{fmtCurrency(v.fuelCost)}</TableCell><TableCell className="text-right">{fmtCurrency(v.maintenanceCost)}</TableCell><TableCell className="text-right">{fmtCurrency(v.repairCost)}</TableCell><TableCell className="text-right">{fmtCurrency(v.insuranceCost)}</TableCell><TableCell className="text-right">{fmtCurrency(v.registrationCost)}</TableCell><TableCell className="text-right font-semibold">{fmtCurrency(v.totalCost)}</TableCell><TableCell className="text-right">{v.costPerKm ? fmtCurrency(v.costPerKm) : '—'}</TableCell><TableCell className="text-right font-semibold">{fmtCurrency(v.annualCost)}</TableCell></TableRow>)}</TableBody>
        </Table></div></CardContent>
      </Card>

      {/* Monthly fuel cost trend */}
      <Card>
        <CardHeader><CardTitle className="text-base">Monthly Fuel Cost Trend</CardTitle>
          <CardDescription>Total fuel spending per month (SAR)</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={300}>
            <AreaChart data={data.monthly}>
              <defs>
                <linearGradient id="fuelGrad2" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f97316" stopOpacity={0.5} />
                  <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
              <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
              <Tooltip formatter={(v: any) => fmtCurrency(v)} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
              <Area type="monotone" dataKey="fuelCost" stroke="#f97316" fill="url(#fuelGrad2)" strokeWidth={2.5} name="Fuel Cost" />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-2 gap-6">
        {/* Monthly KM */}
        <Card>
          <CardHeader><CardTitle className="text-base">Monthly Distance Driven</CardTitle><CardDescription>KM per month</CardDescription></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.monthly}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                <XAxis dataKey="month" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <Tooltip formatter={(v: any) => `${fmtNumber(v)} km`} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
                <Bar dataKey="km" fill="#0ea5e9" radius={[4, 4, 0, 0]} name="KM" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Fuel efficiency trend */}
        <Card>
          <CardHeader><CardTitle className="text-base">Fuel Efficiency Trend</CardTitle><CardDescription>Average KM/L per month</CardDescription></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={data.monthly}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                <XAxis dataKey="month" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <Tooltip formatter={(v: any) => `${fmtNumber(v, 2)} km/L`} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
                <Line type="monotone" dataKey="avgKmL" stroke="#10b981" strokeWidth={2.5} dot={{ r: 4 }} name="KM/L" />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Maintenance cost trend */}
        <Card>
          <CardHeader><CardTitle className="text-base">Maintenance Cost Trend</CardTitle><CardDescription>Monthly maintenance spending</CardDescription></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={data.monthly}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                <XAxis dataKey="month" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <Tooltip formatter={(v: any) => fmtCurrency(v)} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
                <Bar dataKey="maintenanceCost" fill="#8b5cf6" radius={[4, 4, 0, 0]} name="Maintenance" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Vehicle comparison radar */}
        <Card>
          <CardHeader><CardTitle className="text-base">Vehicle Comparison Radar</CardTitle><CardDescription>Multi-dimensional comparison</CardDescription></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={260}>
              <RadarChart data={radarData}>
                <PolarGrid stroke="hsl(var(--border))" />
                <PolarAngleAxis dataKey="vehicle" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                <PolarRadiusAxis tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                <Radar name="KM" dataKey="km" stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.3} />
                <Radar name="KM/L" dataKey="kmL" stroke="#10b981" fill="#10b981" fillOpacity={0.3} />
                <Radar name="Cost/100" dataKey="cost" stroke="#f97316" fill="#f97316" fillOpacity={0.3} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Tooltip contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
              </RadarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Fuel station distribution */}
      <div className="grid lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader><CardTitle className="text-base">Fuel Station Distribution</CardTitle><CardDescription>Cost breakdown by fuel station</CardDescription></CardHeader>
          <CardContent>
            {data.fuelStationDist.length === 0 ? (
              <div className="h-64 grid place-items-center text-muted-foreground text-sm">No data</div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <PieChart>
                  <Pie data={data.fuelStationDist} dataKey="cost" nameKey="station" cx="50%" cy="50%" outerRadius={100} label={(e: any) => `${e.station}`}>
                    {data.fuelStationDist.map((_, idx) => <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={(v: any) => fmtCurrency(v)} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Maintenance by Type</CardTitle><CardDescription>Spending distribution</CardDescription></CardHeader>
          <CardContent>
            {data.maintenanceByType.length === 0 ? (
              <div className="h-64 grid place-items-center text-muted-foreground text-sm">No maintenance data</div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={data.maintenanceByType} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                  <XAxis type="number" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <YAxis type="category" dataKey="type" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" width={100} />
                  <Tooltip formatter={(v: any) => fmtCurrency(v)} contentStyle={{ background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} />
                  <Bar dataKey="amount" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Driver comparison table */}
      <Card>
        <CardHeader><CardTitle className="text-base">Driver Performance Comparison</CardTitle><CardDescription>Trips, distance, fuel efficiency, and cost per driver</CardDescription></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Driver</TableHead>
                  <TableHead>Vehicle</TableHead>
                  <TableHead className="text-right">Trips</TableHead>
                  <TableHead className="text-right">KM Driven</TableHead>
                  <TableHead className="text-right">Fuel Cost</TableHead>
                  <TableHead className="text-right">Avg KM/L</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.driverComparison.map((d, i) => (
                  <TableRow key={i}>
                    <TableCell className="font-medium">{d.driverName}</TableCell>
                    <TableCell>{d.vehicleNumber || '—'}</TableCell>
                    <TableCell className="text-right font-mono">{d.trips}</TableCell>
                    <TableCell className="text-right font-mono">{fmtNumber(d.km)}</TableCell>
                    <TableCell className="text-right font-mono">{fmtCurrency(d.fuelCost)}</TableCell>
                    <TableCell className="text-right"><Badge variant="outline" className="font-mono">{d.kmL ? fmtNumber(d.kmL, 2) : '—'}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
