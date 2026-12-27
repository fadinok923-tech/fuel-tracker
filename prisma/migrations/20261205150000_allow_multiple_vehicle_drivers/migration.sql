DROP INDEX IF EXISTS "Driver_assignedVehicleId_key";
CREATE INDEX IF NOT EXISTS "Driver_assignedVehicleId_idx" ON "Driver"("assignedVehicleId");
