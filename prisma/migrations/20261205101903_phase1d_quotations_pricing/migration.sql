-- CreateEnum
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED_INTERNALLY', 'SENT', 'CUSTOMER_APPROVED', 'CUSTOMER_REJECTED', 'REVISION_REQUESTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QuotationDecisionChannel" AS ENUM ('PUBLIC_WEB_LINK', 'WHATSAPP', 'STAFF_RECORDED');

-- CreateTable
CREATE TABLE "quotations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "quotation_number" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "inspection_id" UUID,
    "enquiry_id" UUID,
    "assigned_supervisor_id" UUID,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "current_version_number" INTEGER NOT NULL DEFAULT 1,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "quotation_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "subtotal_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "discount_percent" DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    "discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "tax_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "terms_and_conditions" TEXT,
    "inspection_summary_text" TEXT,
    "valid_until" TIMESTAMP(3),
    "requires_internal_approval" BOOLEAN NOT NULL DEFAULT false,
    "internally_approved_by_user_id" UUID,
    "internally_approved_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "public_access_token_hash" TEXT,
    "public_token_expires_at" TIMESTAMP(3),
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "quotation_version_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "room_id" UUID,
    "room_name" TEXT,
    "service_id" UUID,
    "service_name" TEXT NOT NULL,
    "customer_specification" TEXT,
    "measurement_id" UUID,
    "quantity" DECIMAL(14,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "catalog_unit_rate" DECIMAL(12,2) NOT NULL,
    "unit_rate" DECIMAL(12,2) NOT NULL,
    "rate_overridden" BOOLEAN NOT NULL DEFAULT false,
    "rate_override_reason" TEXT,
    "line_discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "line_subtotal_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "tax_rate_percent" DECIMAL(5,2) NOT NULL DEFAULT 18.00,
    "tax_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "line_total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "quotation_id" UUID NOT NULL,
    "quotation_version_id" UUID NOT NULL,
    "decision" "QuotationStatus" NOT NULL,
    "channel" "QuotationDecisionChannel" NOT NULL DEFAULT 'PUBLIC_WEB_LINK',
    "decided_by_label" TEXT,
    "comments" TEXT,
    "preferred_service_date" TIMESTAMP(3),
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata_json" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "quotation_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quotations_tenant_id_status_idx" ON "quotations"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "quotations_tenant_id_customer_id_idx" ON "quotations"("tenant_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "quotations_tenant_id_quotation_number_key" ON "quotations"("tenant_id", "quotation_number");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_versions_public_access_token_hash_key" ON "quotation_versions"("public_access_token_hash");

-- CreateIndex
CREATE INDEX "quotation_versions_tenant_id_quotation_id_idx" ON "quotation_versions"("tenant_id", "quotation_id");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_versions_quotation_id_version_number_key" ON "quotation_versions"("quotation_id", "version_number");

-- CreateIndex
CREATE INDEX "quotation_lines_tenant_id_quotation_version_id_idx" ON "quotation_lines"("tenant_id", "quotation_version_id");

-- CreateIndex
CREATE INDEX "quotation_decisions_tenant_id_quotation_id_idx" ON "quotation_decisions"("tenant_id", "quotation_id");

-- Composite parent uniqueness for tenant & quotation ownership
CREATE UNIQUE INDEX "quotations_tenant_id_id_key" ON "quotations"("tenant_id", "id");
CREATE UNIQUE INDEX "quotation_versions_tenant_id_id_key" ON "quotation_versions"("tenant_id", "id");
CREATE UNIQUE INDEX "quotation_versions_tenant_id_quotation_id_id_key" ON "quotation_versions"("tenant_id", "quotation_id", "id");

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_quotation_id_fkey" FOREIGN KEY ("tenant_id", "quotation_id") REFERENCES "quotations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_quotation_version_id_fkey" FOREIGN KEY ("tenant_id", "quotation_version_id") REFERENCES "quotation_versions"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_decisions" ADD CONSTRAINT "quotation_decisions_quotation_id_fkey" FOREIGN KEY ("tenant_id", "quotation_id") REFERENCES "quotations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_decisions" ADD CONSTRAINT "quotation_decisions_quotation_version_id_fkey" FOREIGN KEY ("tenant_id", "quotation_id", "quotation_version_id") REFERENCES "quotation_versions"("tenant_id", "quotation_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
