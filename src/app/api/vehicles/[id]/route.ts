import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { putAudit } from '@/lib/audit'
import { canAccessVehicle, forbiddenResponse, getRequestUser, isManager, unauthorizedResponse } from '@/lib/server-auth'

const assignedDriversInclude = {
  assignedDrivers: {
    where: { deletedAt: null },
    select: { id: true, name: true, assignedVehicleId: true },
    orderBy: { name: 'asc' as const },
  },
}

function withDriverCompatibility(vehicle: any) {
  const assignedDrivers = vehicle.assignedDrivers || []
  const { assignedDriver: _legacyDriver, ...rest } = vehicle
  return { ...rest, assignedDrivers, assignedDriver: assignedDrivers[0] || null, assignedDriverId: assignedDrivers[0]?.id || null }
}

// GET /api/vehicles/[id]
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  const { id } = await ctx.params
  if (!canAccessVehicle(user, id)) return forbiddenResponse()
  const vehicle = await db.vehicle.findUnique({ where: { id }, include: assignedDriversInclude })
  if (!vehicle) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ vehicle: withDriverCompatibility(vehicle) })
}

// PUT /api/vehicles/[id] - update vehicle
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  if (!isManager(user)) return forbiddenResponse()
  const { id } = await ctx.params
  const body = await req.json()
  const existing = await db.vehicle.findUnique({ where: { id } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (body.vehicleNumber || body.plateNumber) {
    const dup = await db.vehicle.findFirst({
      where: {
        AND: [
          { id: { not: id } },
          { OR: [{ vehicleNumber: body.vehicleNumber }, { plateNumber: body.plateNumber }] },
          { deletedAt: null },
        ],
      },
    })
    if (dup) return NextResponse.json({ error: 'Vehicle number or plate already exists on another record' }, { status: 400 })
  }

  const data: any = {}
  const fields = ['vehicleNumber','plateNumber','vehicleName','brand','model','fuelType','status','notes']
  for (const f of fields) if (body[f] !== undefined) data[f] = body[f]
  if (body.year !== undefined) data.year = Number(body.year)
  if (body.tankCapacity !== undefined) data.tankCapacity = Number(body.tankCapacity)
  if (body.currentOdometer !== undefined) data.currentOdometer = Number(body.currentOdometer)
  if (body.purchasePrice !== undefined) data.purchasePrice = body.purchasePrice === null ? null : Number(body.purchasePrice)
  if (body.insuranceExpiry !== undefined) data.insuranceExpiry = body.insuranceExpiry ? new Date(body.insuranceExpiry) : null
  if (body.registrationExpiry !== undefined) data.registrationExpiry = body.registrationExpiry ? new Date(body.registrationExpiry) : null
  if (body.purchaseDate !== undefined) data.purchaseDate = body.purchaseDate ? new Date(body.purchaseDate) : null
  if (body.oilChangeKmInterval !== undefined) data.oilChangeKmInterval = Number(body.oilChangeKmInterval)
  if (body.serviceKmInterval !== undefined) data.serviceKmInterval = Number(body.serviceKmInterval)
  if (body.tyreKmInterval !== undefined) data.tyreKmInterval = Number(body.tyreKmInterval)
  if (body.batteryIntervalDays !== undefined) data.batteryIntervalDays = Number(body.batteryIntervalDays)
  if (body.lastOilChangeKm !== undefined) data.lastOilChangeKm = body.lastOilChangeKm === null ? null : Number(body.lastOilChangeKm)
  if (body.lastServiceKm !== undefined) data.lastServiceKm = body.lastServiceKm === null ? null : Number(body.lastServiceKm)
  if (body.lastTyreChangeKm !== undefined) data.lastTyreChangeKm = body.lastTyreChangeKm === null ? null : Number(body.lastTyreChangeKm)
  if (body.lastBatteryChange !== undefined) data.lastBatteryChange = body.lastBatteryChange ? new Date(body.lastBatteryChange) : null

  const hasDriverAssignments = body.assignedDriverIds !== undefined || body.assignedDriverId !== undefined
  const requestedDriverIds: unknown[] = Array.isArray(body.assignedDriverIds) ? body.assignedDriverIds : body.assignedDriverId ? [body.assignedDriverId] : []
  const assignedDriverIds = [...new Set(requestedDriverIds.filter((driverId): driverId is string => typeof driverId === 'string' && driverId.length > 0))]
  if (hasDriverAssignments && assignedDriverIds.length) {
    const count = await db.driver.count({ where: { id: { in: assignedDriverIds }, deletedAt: null } })
    if (count !== assignedDriverIds.length) return NextResponse.json({ error: 'One or more selected drivers could not be found' }, { status: 400 })
  }

  const vehicle = await db.$transaction(async tx => {
    if (hasDriverAssignments) {
      await tx.driver.updateMany({ where: { assignedVehicleId: id, ...(assignedDriverIds.length ? { id: { notIn: assignedDriverIds } } : {}) }, data: { assignedVehicleId: null } })
      if (assignedDriverIds.length) {
        await tx.driver.updateMany({ where: { id: { in: assignedDriverIds } }, data: { assignedVehicleId: id } })
      }
    }
    return tx.vehicle.update({ where: { id }, data, include: assignedDriversInclude })
  })
  await putAudit({ userId: user.id, action: 'UPDATE', entity: 'Vehicle', entityId: id, details: `Updated ${vehicle.vehicleNumber}` })
  return NextResponse.json({ vehicle: withDriverCompatibility(vehicle) })
}

// DELETE - soft delete
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  if (!isManager(user)) return forbiddenResponse()
  const { id } = await ctx.params
  const vehicle = await db.vehicle.update({ where: { id }, data: { deletedAt: new Date(), status: 'RETIRED' } })
  await putAudit({ userId: user.id, action: 'DELETE', entity: 'Vehicle', entityId: id, details: `Soft-deleted ${vehicle.vehicleNumber}` })
  return NextResponse.json({ ok: true })
}
