import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { putAudit } from '@/lib/audit'
import { forbiddenResponse, getRequestUser, isManager, unauthorizedResponse } from '@/lib/server-auth'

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

// GET /api/vehicles - list all vehicles
export async function GET(req: NextRequest) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  const { searchParams } = new URL(req.url)
  const includeDeleted = searchParams.get('includeDeleted') === 'true'
  const where: any = includeDeleted ? {} : { deletedAt: null }
  if (user.role === 'DRIVER') where.id = user.driverProfile?.assignedVehicleId || '__unassigned__'

  const vehicles = await db.vehicle.findMany({
    where,
    include: assignedDriversInclude,
    orderBy: { vehicleNumber: 'asc' },
  })
  return NextResponse.json({ vehicles: vehicles.map(withDriverCompatibility) })
}

// POST /api/vehicles - create new vehicle
export async function POST(req: NextRequest) {
  const user = await getRequestUser(req)
  if (!user) return unauthorizedResponse()
  if (!isManager(user)) return forbiddenResponse()
  const body = await req.json()
  const {
    vehicleNumber, plateNumber, vehicleName, brand, model, year,
    fuelType, tankCapacity, status, insuranceExpiry, registrationExpiry,
    purchaseDate, purchasePrice, currentOdometer, notes,
    oilChangeKmInterval, serviceKmInterval, tyreKmInterval, batteryIntervalDays,
  } = body
  const requestedDriverIds: unknown[] = Array.isArray(body.assignedDriverIds) ? body.assignedDriverIds : body.assignedDriverId ? [body.assignedDriverId] : []
  const assignedDriverIds = [...new Set(requestedDriverIds.filter((driverId): driverId is string => typeof driverId === 'string' && driverId.length > 0))]

  const dup = await db.vehicle.findFirst({
    where: { OR: [{ vehicleNumber }, { plateNumber }], deletedAt: null },
  })
  if (dup) return NextResponse.json({ error: 'Vehicle number or plate number already exists' }, { status: 400 })

  if (assignedDriverIds.length) {
    const count = await db.driver.count({ where: { id: { in: assignedDriverIds }, deletedAt: null } })
    if (count !== assignedDriverIds.length) return NextResponse.json({ error: 'One or more selected drivers could not be found' }, { status: 400 })
  }

  const data: any = {
    vehicleNumber, plateNumber, vehicleName, brand, model, year: Number(year),
    fuelType: fuelType || 'PETROL', tankCapacity: Number(tankCapacity) || 0,
    status: status || 'ACTIVE',
    insuranceExpiry: insuranceExpiry ? new Date(insuranceExpiry) : null,
    registrationExpiry: registrationExpiry ? new Date(registrationExpiry) : null,
    purchaseDate: purchaseDate ? new Date(purchaseDate) : null,
    purchasePrice: purchasePrice ? Number(purchasePrice) : null,
    currentOdometer: Number(currentOdometer) || 0,
    notes,
    oilChangeKmInterval: Number(oilChangeKmInterval) || 5000,
    serviceKmInterval: Number(serviceKmInterval) || 10000,
    tyreKmInterval: Number(tyreKmInterval) || 40000,
    batteryIntervalDays: Number(batteryIntervalDays) || 730,
  }

  const vehicle = await db.$transaction(async tx => {
    const created = await tx.vehicle.create({ data })
    if (assignedDriverIds.length) {
      await tx.driver.updateMany({ where: { id: { in: assignedDriverIds } }, data: { assignedVehicleId: created.id } })
    }
    return tx.vehicle.findUniqueOrThrow({ where: { id: created.id }, include: assignedDriversInclude })
  })

  await putAudit({ userId: user.id, action: 'CREATE', entity: 'Vehicle', entityId: vehicle.id, details: `Created ${vehicle.vehicleNumber}` })
  return NextResponse.json({ vehicle: withDriverCompatibility(vehicle) })
}
