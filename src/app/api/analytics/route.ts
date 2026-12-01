import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { forbiddenResponse, getRequestUser, unauthorizedResponse } from '@/lib/server-auth'
import { canReadFleetInsights } from '@/lib/permissions'

const money = (n: number) => Number(n.toFixed(2))

export async function GET(req: NextRequest) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  if (!canReadFleetInsights(user.role)) return forbiddenResponse()
  const searchParams = new URL(req.url).searchParams
  const hasCustomRange = searchParams.has('from') || searchParams.has('to')
  const requestedMonths = Number(searchParams.get('months') || 6)
  const months = Math.min(12, Math.max(1, Number.isFinite(requestedMonths) ? requestedMonths : 6))
  const now = new Date()
  const annualStart = new Date(now.getFullYear(), now.getMonth() - 11, 1)
  const fromValue = searchParams.get('from')
  const toValue = searchParams.get('to')
  const parseDate = (value: string | null) => {
    if (!value || value.length !== 10 || value[4] !== '-' || value[7] !== '-') return null
    const parts = [value.slice(0, 4), value.slice(5, 7), value.slice(8, 10)]
    if (parts.some(part => !/^[0-9]+$/.test(part))) return null
    const parsed = new Date(`${value}T00:00:00.000Z`)
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null
  }

  if (hasCustomRange && (!fromValue || !toValue || !parseDate(fromValue) || !parseDate(toValue))) {
    return NextResponse.json({ error: 'Choose a valid start and end date.' }, { status: 400 })
  }

  const customStart = hasCustomRange ? parseDate(fromValue) : null
  const customEnd = hasCustomRange ? parseDate(toValue) : null
  if (customStart && customEnd && customStart > customEnd) {
    return NextResponse.json({ error: 'The start date must be on or before the end date.' }, { status: 400 })
  }
  if (customStart && customEnd) {
    const monthsInRange = (customEnd.getUTCFullYear() - customStart.getUTCFullYear()) * 12 + customEnd.getUTCMonth() - customStart.getUTCMonth() + 1
    if (monthsInRange > 120) return NextResponse.json({ error: 'Choose a date range of 10 years or less.' }, { status: 400 })
  }

  const selectedStart = customStart || new Date(now.getFullYear(), now.getMonth() - months + 1, 1)
  const selectedEndExclusive = customEnd
    ? new Date(Date.UTC(customEnd.getUTCFullYear(), customEnd.getUTCMonth(), customEnd.getUTCDate() + 1))
    : new Date(now.getFullYear(), now.getMonth() + 1, 1)
  const periodEnd = selectedEndExclusive > now ? selectedEndExclusive : now
  const historyStart = selectedStart < annualStart ? selectedStart : annualStart
  const historyEndExclusive = periodEnd

  const isInSelectedPeriod = (date: Date) => isInSelectedPeriod(date) && date < selectedEndExclusive

  const [fuelEntries, trips, maintenance, vehicles, drivers, budgetSetting] = await Promise.all([
    db.fuelEntry.findMany({ where: { deletedAt: null, date: { gte: historyStart, lt: historyEndExclusive } }, select: { date: true, vehicleId: true, driverId: true, totalCost: true, liters: true, pricePerLiter: true, distance: true, kmPerLiter: true, fuelStation: true } }),
    db.trip.findMany({ where: { deletedAt: null, date: { gte: historyStart, lt: historyEndExclusive } }, select: { date: true, vehicleId: true, driverId: true, distance: true } }),
    db.maintenance.findMany({ where: { deletedAt: null, date: { gte: historyStart, lt: historyEndExclusive } }, select: { date: true, vehicleId: true, amount: true, expenseType: true } }),
    db.vehicle.findMany({ where: { deletedAt: null }, select: { id: true, vehicleNumber: true, vehicleName: true }, orderBy: { vehicleNumber: 'asc' } }),
    db.driver.findMany({ where: { deletedAt: null }, select: { id: true, name: true, assignedVehicle: { select: { vehicleNumber: true } } } }),
    db.setting.findUnique({ where: { key: `fuel-budget-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` } }),
  ])

  const fuelByVehicle = new Map<string, typeof fuelEntries>()
  const tripsByVehicle = new Map<string, typeof trips>()
  const maintenanceByVehicle = new Map<string, typeof maintenance>()
  const fuelByDriver = new Map<string, typeof fuelEntries>()
  const tripsByDriver = new Map<string, typeof trips>()
  const fuelByMonth = new Map<string, typeof fuelEntries>()
  const tripsByMonth = new Map<string, typeof trips>()
  const maintenanceByMonth = new Map<string, typeof maintenance>()
  const add = <T,>(groups: Map<string, T[]>, key: string, value: T) => {
    const list = groups.get(key)
    if (list) list.push(value)
    else groups.set(key, [value])
  }
  const monthKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}`
  for (const fuel of fuelEntries) {
    add(fuelByVehicle, fuel.vehicleId, fuel)
    if (fuel.driverId) add(fuelByDriver, fuel.driverId, fuel)
    add(fuelByMonth, monthKey(fuel.date), fuel)
  }
  for (const trip of trips) {
    add(tripsByVehicle, trip.vehicleId, trip)
    if (trip.driverId) add(tripsByDriver, trip.driverId, trip)
    add(tripsByMonth, monthKey(trip.date), trip)
  }
  for (const item of maintenance) {
    add(maintenanceByVehicle, item.vehicleId, item)
    add(maintenanceByMonth, monthKey(item.date), item)
  }

  const monthlyData: any[] = []
  const monthlyVehicleCosts: any[] = []
  const fuelPriceHistory: any[] = []
  const firstMonth = new Date(selectedStart.getFullYear(), selectedStart.getMonth(), 1)
  const lastSelectedDate = new Date(selectedEndExclusive.getTime() - 1)
  const monthCount = (lastSelectedDate.getFullYear() - firstMonth.getFullYear()) * 12 + lastSelectedDate.getMonth() - firstMonth.getMonth() + 1
  for (let i = 0; i < monthCount; i++) {
    const mStart = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + i, 1)
    const label = mStart.toLocaleString('en', { month: 'short' })
    const key = monthKey(mStart)
    const mFuel = (fuelByMonth.get(key) || []).filter(f => isInSelectedPeriod(f.date))
    const mTrips = (tripsByMonth.get(key) || []).filter(t => isInSelectedPeriod(t.date))
    const mMaint = (maintenanceByMonth.get(key) || []).filter(m => isInSelectedPeriod(m.date))
    const totalFuelCost = mFuel.reduce((s, f) => s + f.totalCost, 0)
    const totalKm = mTrips.reduce((s, t) => s + t.distance, 0)
    const totalMaintCost = mMaint.reduce((s, m) => s + m.amount, 0)
    const validFuel = mFuel.filter(f => f.distance && f.distance > 0 && f.liters > 0)
    const measuredDistance = validFuel.reduce((sum, fuel) => sum + (fuel.distance || 0), 0)
    const measuredLiters = validFuel.reduce((sum, fuel) => sum + fuel.liters, 0)
    const avgKmL = measuredLiters > 0 ? measuredDistance / measuredLiters : 0
    const priceWeight = mFuel.reduce((s, f) => s + f.liters, 0)
    const averagePrice = priceWeight ? mFuel.reduce((s, f) => s + f.pricePerLiter * f.liters, 0) / priceWeight : 0
    monthlyData.push({ month: label, year: mStart.getFullYear(), fuelCost: money(totalFuelCost), maintenanceCost: money(totalMaintCost), km: Math.round(totalKm), avgKmL: Number(avgKmL.toFixed(2)), fuelLiters: Number(mFuel.reduce((s, f) => s + f.liters, 0).toFixed(1)) })
    fuelPriceHistory.push({ month: `${label} ${mStart.getFullYear()}`, averagePrice: Number(averagePrice.toFixed(3)), entries: mFuel.length })

    const monthlyRow: Record<string, string | number> = { month: `${label} ${mStart.getFullYear()}` }
    const monthlyCosts = new Map<string, number>()
    for (const fuel of mFuel) monthlyCosts.set(fuel.vehicleId, (monthlyCosts.get(fuel.vehicleId) || 0) + fuel.totalCost)
    for (const item of mMaint) monthlyCosts.set(item.vehicleId, (monthlyCosts.get(item.vehicleId) || 0) + item.amount)
    for (const v of vehicles) {
      monthlyRow[v.vehicleNumber] = money(monthlyCosts.get(v.id) || 0)
    }
    monthlyVehicleCosts.push(monthlyRow)
  }

  const vehicleComparison = vehicles.map(v => {
    const vFuel = fuelByVehicle.get(v.id) || []
    const vTrips = tripsByVehicle.get(v.id) || []
    const vMaint = maintenanceByVehicle.get(v.id) || []
    const periodFuel = vFuel.filter(f => isInSelectedPeriod(f.date))
    const periodMaintenance = vMaint.filter(m => isInSelectedPeriod(m.date))
    const fuelCost = periodFuel.reduce((s, f) => s + f.totalCost, 0)
    const km = vTrips.filter(t => isInSelectedPeriod(t.date)).reduce((s, t) => s + t.distance, 0)
    const maintenanceCost = periodMaintenance.filter(m => !['REPAIRS', 'UNEXPECTED', 'INSURANCE', 'REGISTRATION'].includes(m.expenseType)).reduce((s, m) => s + m.amount, 0)
    const repairCost = periodMaintenance.filter(m => ['REPAIRS', 'UNEXPECTED'].includes(m.expenseType)).reduce((s, m) => s + m.amount, 0)
    const insuranceCost = periodMaintenance.filter(m => m.expenseType === 'INSURANCE').reduce((s, m) => s + m.amount, 0)
    const registrationCost = periodMaintenance.filter(m => m.expenseType === 'REGISTRATION').reduce((s, m) => s + m.amount, 0)
    const totalCost = fuelCost + maintenanceCost + repairCost + insuranceCost + registrationCost
    const annualFuel = vFuel.filter(f => f.date >= annualStart && f.date <= now).reduce((s, f) => s + f.totalCost, 0)
    const annualMaintenance = vMaint.filter(m => m.date >= annualStart && m.date <= now).reduce((s, m) => s + m.amount, 0)
    const annualKm = vTrips.filter(t => t.date >= annualStart && t.date <= now).reduce((s, t) => s + t.distance, 0)
    const validFuel = periodFuel.filter(f => f.distance && f.distance > 0 && f.liters > 0)
    const measuredDistance = validFuel.reduce((sum, f) => sum + (f.distance || 0), 0)
    const measuredLiters = validFuel.reduce((sum, f) => sum + f.liters, 0)
    const kmL = measuredLiters > 0 ? measuredDistance / measuredLiters : 0
    return {
      id: v.id, vehicleNumber: v.vehicleNumber, vehicleName: v.vehicleName,
      fuelCost: money(fuelCost), maintenanceCost: money(maintenanceCost), repairCost: money(repairCost),
      insuranceCost: money(insuranceCost), registrationCost: money(registrationCost), totalCost: money(totalCost),
      annualCost: money(annualFuel + annualMaintenance), annualKm: Math.round(annualKm),
      km: Math.round(km), liters: Number(periodFuel.reduce((s, f) => s + f.liters, 0).toFixed(1)),
      kmL: Number(kmL.toFixed(2)), costPerKm: km > 0 ? Number((totalCost / km).toFixed(3)) : 0,
    }
  })

  const driverComparison = drivers.map(d => {
    const dFuel = (fuelByDriver.get(d.id) || []).filter(f => isInSelectedPeriod(f.date))
    const dTrips = (tripsByDriver.get(d.id) || []).filter(t => isInSelectedPeriod(t.date))
    const validFuel = dFuel.filter(f => f.distance && f.distance > 0 && f.liters > 0)
    const measuredDistance = validFuel.reduce((sum, f) => sum + (f.distance || 0), 0)
    const measuredLiters = validFuel.reduce((sum, f) => sum + f.liters, 0)
    const kmL = measuredLiters > 0 ? measuredDistance / measuredLiters : 0
    return { driverName: d.name, vehicleNumber: d.assignedVehicle?.vehicleNumber || null, trips: dTrips.length, km: Math.round(dTrips.reduce((s, t) => s + t.distance, 0)), fuelCost: money(dFuel.reduce((s, f) => s + f.totalCost, 0)), kmL: Number(kmL.toFixed(2)) }
  })

  const stationMap = new Map<string, number>()
  for (const f of fuelEntries.filter(f => isInSelectedPeriod(f.date))) stationMap.set(f.fuelStation || 'Unknown', (stationMap.get(f.fuelStation || 'Unknown') || 0) + f.totalCost)
  const maintenanceTypeMap = new Map<string, number>()
  for (const m of maintenance.filter(m => isInSelectedPeriod(m.date))) maintenanceTypeMap.set(m.expenseType, (maintenanceTypeMap.get(m.expenseType) || 0) + m.amount)
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const monthlyFuelSpend = fuelEntries.filter(f => f.date >= thisMonthStart).reduce((s, f) => s + f.totalCost, 0)

  return NextResponse.json({
    monthly: monthlyData,
    monthlyVehicleCosts,
    vehicleComparison,
    driverComparison,
    fuelPriceHistory,
    fuelBudget: { amount: Number(budgetSetting?.value || 0), spent: money(monthlyFuelSpend), month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` },
    fuelStationDist: Array.from(stationMap.entries()).map(([station, cost]) => ({ station, cost: money(cost) })).sort((a, b) => b.cost - a.cost),
    maintenanceByType: Array.from(maintenanceTypeMap.entries()).map(([type, amount]) => ({ type, amount: money(amount) })).sort((a, b) => b.amount - a.amount),
  })
}
