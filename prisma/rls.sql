-- PostgreSQL Row-Level Security (RLS) defense-in-depth for tenant-scoped tables.
-- Creates a non-BYPASSRLS role `fieldo_tenant_user` assumed via `SET LOCAL ROLE`
-- inside `withTenantDb` transactions so RLS is enforced even when the pool owner
-- has `rolbypassrls = true` (as on Neon PostgreSQL).

DO $$
DECLARE
  v_super boolean;
  v_bypass boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fieldo_tenant_user') THEN
    CREATE ROLE fieldo_tenant_user NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  ELSE
    SELECT rolsuper, rolbypassrls INTO v_super, v_bypass
    FROM pg_roles
    WHERE rolname = 'fieldo_tenant_user';

    IF v_super THEN
      RAISE EXCEPTION 'Existing role fieldo_tenant_user must not have SUPERUSER privilege';
    END IF;

    ALTER ROLE fieldo_tenant_user NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO fieldo_tenant_user;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fieldo_tenant_user;
GRANT SELECT ON tenants, roles, permissions, role_permissions TO fieldo_tenant_user;
GRANT SELECT (id, email, full_name, phone, is_active, platform_role, created_at, updated_at) ON users TO fieldo_tenant_user;
GRANT SELECT, INSERT ON audit_logs TO fieldo_tenant_user;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_logs_tenant_select_policy ON audit_logs;
CREATE POLICY audit_logs_tenant_select_policy ON audit_logs FOR SELECT USING (
  (current_user <> 'fieldo_tenant_user' AND current_setting('app.bypass_rls', true) = 'true')
  OR tenant_id::text = current_setting('app.current_tenant_id', true)
);
DROP POLICY IF EXISTS audit_logs_tenant_insert_policy ON audit_logs;
CREATE POLICY audit_logs_tenant_insert_policy ON audit_logs FOR INSERT WITH CHECK (
  (current_user <> 'fieldo_tenant_user' AND current_setting('app.bypass_rls', true) = 'true')
  OR tenant_id::text = current_setting('app.current_tenant_id', true)
);
-- Note: If the runtime DATABASE_URL role differs from the migration/RLS admin role,
-- also execute: GRANT fieldo_tenant_user TO <runtime_db_user>;
GRANT fieldo_tenant_user TO CURRENT_USER;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tenant_settings',
    'tenant_whatsapp_integrations',
    'tenant_users',
    'platform_support_grants',
    'platform_tenant_billing_configs',
    'platform_tenant_invoices',
    'platform_tenant_invoice_payments',
    'customers',
    'customer_sites',
    'service_categories',
    'checklist_templates',
    'checklist_template_items',
    'services',
    'service_price_versions',
    'materials',
    'room_templates',
    'conversations',
    'messages',
    'enquiries',
    'notification_outbox',
    'staff_unavailability',
    'appointments',
    'appointment_history',
    'inspections',
    'inspection_rooms',
    'measurements',
    'inspection_service_selections',
    'media_assets',
    'quotations',
    'quotation_versions',
    'quotation_lines',
    'quotation_decisions',
    'service_bookings',
    'service_jobs',
    'job_checklist_results',
    'job_add_ons',
    'invoices',
    'invoice_lines',
    'payments',
    'receipts',
    'feedback'
  ]
  LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I TO fieldo_tenant_user', tbl);
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
      EXECUTE format(
        'CREATE POLICY tenant_isolation_policy ON %I USING (
          (current_user <> ''fieldo_tenant_user'' AND current_setting(''app.bypass_rls'', true) = ''true'')
          OR tenant_id::text = current_setting(''app.current_tenant_id'', true)
        ) WITH CHECK (
          (current_user <> ''fieldo_tenant_user'' AND current_setting(''app.bypass_rls'', true) = ''true'')
          OR tenant_id::text = current_setting(''app.current_tenant_id'', true)
        )',
        tbl
      );
    END IF;
  END LOOP;
END $$;
