-- CreateEnum
CREATE TYPE "AppointmentType" AS ENUM ('SITE_INSPECTION', 'FOLLOW_UP');

-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('REQUESTED', 'SLOT_PROPOSED', 'CONFIRMED', 'RESCHEDULE_REQUESTED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- CreateEnum
CREATE TYPE "InspectionStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'REVIEW_REQUIRED', 'APPROVED');

-- CreateEnum
CREATE TYPE "MediaUploadStatus" AS ENUM ('PENDING', 'CONFIRMED');

-- CreateTable
CREATE TABLE "staff_unavailability" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_user_id" UUID NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_unavailability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_number" TEXT NOT NULL,
    "appointment_type" "AppointmentType" NOT NULL DEFAULT 'SITE_INSPECTION',
    "status" "AppointmentStatus" NOT NULL DEFAULT 'REQUESTED',
    "enquiry_id" UUID,
    "customer_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "assigned_supervisor_id" UUID,
    "scheduled_start" TIMESTAMP(3) NOT NULL,
    "scheduled_end" TIMESTAMP(3) NOT NULL,
    "arrived_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" TEXT,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "previous_status" "AppointmentStatus",
    "new_status" "AppointmentStatus" NOT NULL,
    "previous_start" TIMESTAMP(3),
    "previous_end" TIMESTAMP(3),
    "new_start" TIMESTAMP(3),
    "new_end" TIMESTAMP(3),
    "previous_supervisor_id" UUID,
    "new_supervisor_id" UUID,
    "reason" TEXT,
    "changed_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "inspector_tenant_user_id" UUID,
    "status" "InspectionStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "property_type" TEXT,
    "room_template_id" UUID,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "submitted_at" TIMESTAMP(3),
    "approved_at" TIMESTAMP(3),
    "approved_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inspections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "inspection_id" UUID NOT NULL,
    "client_ref_id" TEXT,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inspection_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "measurements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "inspection_id" UUID NOT NULL,
    "room_id" UUID,
    "client_ref_id" TEXT,
    "label" TEXT,
    "measurement_type" "MeasurementTypeEnum" NOT NULL,
    "measurement_version" INTEGER NOT NULL DEFAULT 1,
    "input_length" DECIMAL(12,4),
    "input_breadth" DECIMAL(12,4),
    "input_height" DECIMAL(12,4),
    "input_count" DECIMAL(12,4),
    "input_direct_value" DECIMAL(12,4),
    "input_unit" TEXT NOT NULL,
    "calculated_quantity" DECIMAL(14,4) NOT NULL,
    "calculated_unit" TEXT NOT NULL,
    "canonical_quantity" DECIMAL(14,4) NOT NULL,
    "canonical_unit" TEXT NOT NULL,
    "notes" TEXT,
    "captured_by_user_id" UUID,
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "captured_offline" BOOLEAN NOT NULL DEFAULT false,
    "sync_metadata_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "measurements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_service_selections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "inspection_id" UUID NOT NULL,
    "room_id" UUID,
    "service_id" UUID NOT NULL,
    "measurement_id" UUID,
    "client_ref_id" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inspection_service_selections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "room_id" UUID,
    "object_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER,
    "caption" TEXT,
    "upload_status" "MediaUploadStatus" NOT NULL DEFAULT 'PENDING',
    "client_ref_id" TEXT,
    "captured_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "staff_unavailability_tenant_id_tenant_user_id_starts_at_end_idx" ON "staff_unavailability"("tenant_id", "tenant_user_id", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "appointments_tenant_id_scheduled_start_idx" ON "appointments"("tenant_id", "scheduled_start");

-- CreateIndex
CREATE INDEX "appointments_tenant_id_assigned_supervisor_id_scheduled_sta_idx" ON "appointments"("tenant_id", "assigned_supervisor_id", "scheduled_start", "scheduled_end");

-- CreateIndex
CREATE UNIQUE INDEX "appointments_tenant_id_appointment_number_key" ON "appointments"("tenant_id", "appointment_number");

-- CreateIndex
CREATE INDEX "appointment_history_tenant_id_appointment_id_idx" ON "appointment_history"("tenant_id", "appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "inspections_appointment_id_key" ON "inspections"("appointment_id");

-- CreateIndex
CREATE INDEX "inspections_tenant_id_status_idx" ON "inspections"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "inspections_tenant_id_inspector_tenant_user_id_idx" ON "inspections"("tenant_id", "inspector_tenant_user_id");

-- CreateIndex
CREATE INDEX "inspection_rooms_tenant_id_inspection_id_idx" ON "inspection_rooms"("tenant_id", "inspection_id");

-- CreateIndex
CREATE UNIQUE INDEX "inspection_rooms_inspection_id_client_ref_id_key" ON "inspection_rooms"("inspection_id", "client_ref_id");

-- CreateIndex
CREATE INDEX "measurements_tenant_id_inspection_id_idx" ON "measurements"("tenant_id", "inspection_id");

-- CreateIndex
CREATE UNIQUE INDEX "measurements_inspection_id_client_ref_id_key" ON "measurements"("inspection_id", "client_ref_id");

-- CreateIndex
CREATE INDEX "inspection_service_selections_tenant_id_inspection_id_idx" ON "inspection_service_selections"("tenant_id", "inspection_id");

-- CreateIndex
CREATE UNIQUE INDEX "inspection_service_selections_inspection_id_client_ref_id_key" ON "inspection_service_selections"("inspection_id", "client_ref_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_object_key_key" ON "media_assets"("object_key");

-- CreateIndex
CREATE INDEX "media_assets_tenant_id_entity_type_entity_id_idx" ON "media_assets"("tenant_id", "entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "staff_unavailability" ADD CONSTRAINT "staff_unavailability_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_history" ADD CONSTRAINT "appointment_history_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspections" ADD CONSTRAINT "inspections_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_rooms" ADD CONSTRAINT "inspection_rooms_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measurements" ADD CONSTRAINT "measurements_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "inspection_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_service_selections" ADD CONSTRAINT "inspection_service_selections_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_service_selections" ADD CONSTRAINT "inspection_service_selections_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "inspection_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_service_selections" ADD CONSTRAINT "inspection_service_selections_measurement_id_fkey" FOREIGN KEY ("measurement_id") REFERENCES "measurements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
