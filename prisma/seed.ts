import 'dotenv/config';
import { PrismaClient, PlatformRole, TenantStatus, PlatformBillingMode, PlatformInvoicePercentBasis } from '@prisma/client';
import * as argon2 from 'argon2';

const prisma = new PrismaClient();

const PERMISSIONS: Array<{ code: string; module: string; description: string }> = [
  { code: 'tenant.settings.read', module: 'organizations', description: 'View tenant profile and settings' },
  { code: 'tenant.settings.write', module: 'organizations', description: 'Edit tenant profile and settings' },
  { code: 'staff.read', module: 'staff', description: 'View staff list and availability' },
  { code: 'staff.manage', module: 'staff', description: 'Create/edit staff, roles and availability' },
  { code: 'customers.read_all', module: 'customers', description: 'View all tenant customers and sites' },
  { code: 'customers.write', module: 'customers', description: 'Create and edit customers and sites' },
  { code: 'enquiries.read_all', module: 'enquiries', description: 'View all tenant enquiries' },
  { code: 'enquiries.write', module: 'enquiries', description: 'Create, assign and transition enquiries' },
  { code: 'appointments.read_all', module: 'appointments', description: 'View all tenant appointments' },
  { code: 'appointments.read_assigned', module: 'appointments', description: 'View assigned appointments only' },
  { code: 'appointments.manage', module: 'appointments', description: 'Create, confirm, reschedule and reassign appointments' },
  { code: 'catalogue.read', module: 'service-catalogue', description: 'Read service catalogue and rates' },
  { code: 'catalogue.write', module: 'service-catalogue', description: 'Manage categories, services, rates and templates' },
  { code: 'inspections.read_all', module: 'inspections', description: 'View all inspections' },
  { code: 'inspections.capture_assigned', module: 'inspections', description: 'Capture measurements and photos on assigned visits' },
  { code: 'inspections.approve', module: 'inspections', description: 'Approve submitted inspections' },
  { code: 'quotations.read_all', module: 'quotations', description: 'View all quotations' },
  { code: 'quotations.read_assigned', module: 'quotations', description: 'View quotations for assigned visits' },
  { code: 'quotations.write', module: 'quotations', description: 'Create, revise and send quotations' },
  { code: 'quotations.override_rate', module: 'quotations', description: 'Modify unit rate on quotation lines (with reason)' },
  { code: 'quotations.apply_discount', module: 'quotations', description: 'Apply discounts within configured threshold' },
  { code: 'quotations.approve_exception', module: 'quotations', description: 'Approve rate/discount exceptions' },
  { code: 'jobs.read_all', module: 'service-jobs', description: 'View all service jobs' },
  { code: 'jobs.execute_assigned', module: 'service-jobs', description: 'Execute assigned jobs, checklists and evidence' },
  { code: 'jobs.manage', module: 'service-jobs', description: 'Schedule bookings, assign teams and approve add-ons' },
  { code: 'invoices.read_all', module: 'invoices', description: 'View all customer invoices' },
  { code: 'invoices.issue', module: 'invoices', description: 'Create and issue customer invoices' },
  { code: 'invoices.void', module: 'invoices', description: 'Void or adjust customer invoices (audited)' },
  { code: 'payments.record', module: 'payments', description: 'Record customer payments' },
  { code: 'payments.reverse', module: 'payments', description: 'Reverse or refund payments (audited)' },
  { code: 'reports.read', module: 'reports', description: 'View tenant operational and financial reports' },
  { code: 'audit.read', module: 'audit', description: 'View tenant audit logs' },
  { code: 'tenant.platform_billing.read', module: 'platform', description: 'View platform SaaS invoices billed to tenant' },
];

const ROLE_MATRIX: Record<string, { name: string; description: string; permissions: string[] }> = {
  TENANT_OWNER: {
    name: 'Business Owner',
    description: 'Full access to tenant business data, configuration, finance and audit logs',
    permissions: PERMISSIONS.map((p) => p.code),
  },
  OPERATIONS_ADMIN: {
    name: 'Operations Admin',
    description: 'Manages enquiries, customers, appointments, staff, quotations, jobs and permitted billing',
    permissions: [
      'tenant.settings.read',
      'staff.read',
      'staff.manage',
      'customers.read_all',
      'customers.write',
      'enquiries.read_all',
      'enquiries.write',
      'appointments.read_all',
      'appointments.manage',
      'catalogue.read',
      'catalogue.write',
      'inspections.read_all',
      'inspections.approve',
      'quotations.read_all',
      'quotations.write',
      'quotations.override_rate',
      'quotations.apply_discount',
      'jobs.read_all',
      'jobs.manage',
      'invoices.read_all',
      'invoices.issue',
      'payments.record',
      'reports.read',
    ],
  },
  SUPERVISOR: {
    name: 'Site Supervisor',
    description: 'Accesses only assigned site visits, inspections, measurements and assigned service jobs',
    permissions: [
      'appointments.read_assigned',
      'catalogue.read',
      'inspections.capture_assigned',
      'quotations.read_assigned',
      'jobs.execute_assigned',
    ],
  },
};

async function main() {
  console.log('Seeding Fieldo Phase 1A baseline data...');

  for (const perm of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: perm.code },
      update: { module: perm.module, description: perm.description },
      create: perm,
    });
  }

  const allPerms = await prisma.permission.findMany();
  const permIdByCode = new Map(allPerms.map((p) => [p.code, p.id]));

  const roleIdByCode = new Map<string, string>();
  for (const [code, def] of Object.entries(ROLE_MATRIX)) {
    const role = await prisma.role.upsert({
      where: { code },
      update: { name: def.name, description: def.description, isSystem: true },
      create: { code, name: def.name, description: def.description, isSystem: true },
    });
    roleIdByCode.set(code, role.id);

    const data = def.permissions.map((pCode) => {
      const id = permIdByCode.get(pCode);
      if (!id) {
        throw new Error(`Unknown permission code "${pCode}" in ROLE_MATRIX for role "${code}"`);
      }
      return { roleId: role.id, permissionId: id };
    });

    await prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      if (data.length > 0) {
        await tx.rolePermission.createMany({ data, skipDuplicates: true });
      }
    });
  }

  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    const adminEmail = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.PLATFORM_ADMIN_PASSWORD;
    if (adminEmail && adminPassword) {
      const existing = await prisma.user.findUnique({ where: { email: adminEmail } });
      if (!existing) {
        const passwordHash = await argon2.hash(adminPassword);
        await prisma.user.create({
          data: {
            email: adminEmail,
            fullName: 'Fieldo Platform Admin',
            passwordHash,
            platformRole: PlatformRole.PLATFORM_ADMIN,
            isActive: true,
          },
        });
        console.log(`Bootstrapped platform admin account: ${adminEmail}`);
      } else if (existing.platformRole !== PlatformRole.PLATFORM_ADMIN || !existing.isActive) {
        throw new Error(
          `Cannot bootstrap platform admin: existing account for ${adminEmail} is not an active PLATFORM_ADMIN`,
        );
      }
    }
    console.log('Skipping demo fixtures (set ALLOW_DEMO_SEED=true to seed demo data).');
    return;
  }

  const defaultPassHash = await argon2.hash('Fieldo@2026');

  // Platform Super Admin
  const existingAdmin = await prisma.user.findUnique({ where: { email: 'admin@fieldo.com' } });
  if (existingAdmin && existingAdmin.platformRole !== PlatformRole.PLATFORM_ADMIN) {
    throw new Error('Cannot seed demo platform admin: non-demo account already exists for admin@fieldo.com');
  }
  const platformAdmin =
    existingAdmin ??
    (await prisma.user.create({
      data: {
        email: 'admin@fieldo.com',
        fullName: 'Fieldo Platform Admin',
        passwordHash: defaultPassHash,
        platformRole: PlatformRole.PLATFORM_ADMIN,
        isActive: true,
      },
    }));

  // Demo Tenant: Sparkle Care Kochi
  const demoTenant = await prisma.tenant.upsert({
    where: { slug: 'sparkle-care-kochi' },
    update: {},
    create: {
      name: 'Sparkle Care Kochi',
      slug: 'sparkle-care-kochi',
      status: TenantStatus.ACTIVE,
      countryCode: 'IN',
      defaultCurrency: 'INR',
      defaultTimezone: 'Asia/Kolkata',
    },
  });

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'true', true)`;
    await tx.tenantSettings.upsert({
      where: { tenantId: demoTenant.id },
      update: {},
      create: {
        tenantId: demoTenant.id,
        businessDisplayName: 'Sparkle Care Deep Cleaning',
        supportPhone: '+919876543210',
        supportEmail: 'hello@sparklecare.local',
        address: 'Kakkanad, Kochi, Kerala 682030',
        taxIdLabel: 'GSTIN',
        defaultTaxRatePercent: '18.00',
        slotDurationMinutes: 60,
        bufferMinutes: 30,
        workingHoursJson: {
          mon: { open: '08:30', close: '19:00', enabled: true },
          tue: { open: '08:30', close: '19:00', enabled: true },
          wed: { open: '08:30', close: '19:00', enabled: true },
          thu: { open: '08:30', close: '19:00', enabled: true },
          fri: { open: '08:30', close: '19:00', enabled: true },
          sat: { open: '09:00', close: '18:00', enabled: true },
          sun: { open: '09:00', close: '13:00', enabled: false },
        },
      },
    });
  });

  // Demo Tenant Owner (Arjun) + Demo Supervisor (Ramesh) matching UI reference names
  const arjun = await prisma.user.upsert({
    where: { email: 'arjun@sparklecare.com' },
    update: {},
    create: {
      email: 'arjun@sparklecare.com',
      phone: '+919876500001',
      fullName: 'Arjun',
      passwordHash: defaultPassHash,
      isActive: true,
    },
  });

  const ramesh = await prisma.user.upsert({
    where: { email: 'ramesh@sparklecare.com' },
    update: {},
    create: {
      email: 'ramesh@sparklecare.com',
      phone: '+919876500002',
      fullName: 'Ramesh',
      passwordHash: defaultPassHash,
      isActive: true,
    },
  });

  const ownerRoleId = roleIdByCode.get('TENANT_OWNER')!;
  const supervisorRoleId = roleIdByCode.get('SUPERVISOR')!;

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${demoTenant.id}, true)`;

    await tx.platformTenantBillingConfig.upsert({
      where: { tenantId: demoTenant.id },
      update: {},
      create: {
        tenantId: demoTenant.id,
        billingMode: PlatformBillingMode.COMBINED,
        perAppointmentEnabled: true,
        perAppointmentFee: '50.00',
        billableAppointmentStatuses: ['COMPLETED'],
        invoicePercentEnabled: true,
        invoicePercentageRate: '2.50',
        invoicePercentBasis: PlatformInvoicePercentBasis.SUBTOTAL,
        billableInvoiceStatuses: ['ISSUED', 'PARTIALLY_PAID', 'PAID'],
        billingCurrency: 'INR',
        taxRatePercent: '18.00',
        notes: 'Pilot tenant billing rule: ₹50/completed appointment + 2.5% of customer invoice subtotal',
        updatedByUserId: platformAdmin.id,
      },
    });

    await tx.tenantUser.upsert({
      where: { tenantId_userId: { tenantId: demoTenant.id, userId: arjun.id } },
      update: { roleId: ownerRoleId, isActive: true },
      create: { tenantId: demoTenant.id, userId: arjun.id, roleId: ownerRoleId, isActive: true },
    });

    const rameshMembership = await tx.tenantUser.upsert({
      where: { tenantId_userId: { tenantId: demoTenant.id, userId: ramesh.id } },
      update: { roleId: supervisorRoleId, isActive: true },
      create: { tenantId: demoTenant.id, userId: ramesh.id, roleId: supervisorRoleId, isActive: true },
    });

    // Phase 1B Starter Service Catalogue & Templates for demo tenant
    const catDeepClean = await tx.serviceCategory.upsert({
      where: { tenantId_name: { tenantId: demoTenant.id, name: 'Home Deep Cleaning' } },
      update: {},
      create: {
        tenantId: demoTenant.id,
        name: 'Home Deep Cleaning',
        description: 'Full residential floor, wall, fixture and sanitization services',
        sortOrder: 1,
      },
    });

    const catSpecialized = await tx.serviceCategory.upsert({
      where: { tenantId_name: { tenantId: demoTenant.id, name: 'Specialized Surfaces & Units' } },
      update: {},
      create: {
        tenantId: demoTenant.id,
        name: 'Specialized Surfaces & Units',
        description: 'Targeted bathroom, kitchen, window and upholstery cleaning',
        sortOrder: 2,
      },
    });

    const checklistRoom = await tx.checklistTemplate.upsert({
      where: { tenantId_name: { tenantId: demoTenant.id, name: 'Standard Room Deep Clean' } },
      update: {},
      create: {
        tenantId: demoTenant.id,
        name: 'Standard Room Deep Clean',
        description: 'Required steps for living rooms and bedrooms',
        items: {
          create: [
            { tenantId: demoTenant.id, label: 'Dry dusting of ceiling, fans & cobwebs', isRequired: true, requiresPhoto: false, sortOrder: 1 },
            { tenantId: demoTenant.id, label: 'Window tracks, glass & grill wipe-down', isRequired: true, requiresPhoto: true, sortOrder: 2 },
            { tenantId: demoTenant.id, label: 'Single-disc floor scrubbing & vacuuming', isRequired: true, requiresPhoto: true, sortOrder: 3 },
          ],
        },
      },
    });

    const starterServices = [
      {
        categoryId: catDeepClean.id,
        name: 'Room Floor & Surface Deep Clean',
        description: 'Mechanized scrubbing, cobweb removal, skirting and window wipe',
        customerSpecification: 'Includes single-disc floor scrubbing, dry dusting and glass wipe.',
        measurementType: 'AREA' as const,
        inputUnit: 'ft',
        billingUnit: 'sq_ft',
        pricingScope: 'PER_ROOM' as const,
        defaultRate: '18.00',
        taxRatePercent: '18.00',
        estimatedDurationMinutes: 45,
        checklistTemplateId: checklistRoom.id,
      },
      {
        categoryId: catSpecialized.id,
        name: 'Bathroom Descaling & Sanitization',
        description: 'Hard-water stain removal, tile grouting, sanitaryware disinfection',
        customerSpecification: 'Includes acid-free tile descaling, mirror polish and exhaust wipe.',
        measurementType: 'COUNT' as const,
        inputUnit: 'unit',
        billingUnit: 'unit',
        pricingScope: 'PER_ITEM' as const,
        defaultRate: '650.00',
        taxRatePercent: '18.00',
        estimatedDurationMinutes: 40,
        checklistTemplateId: null,
      },
      {
        categoryId: catSpecialized.id,
        name: 'Modular Kitchen Degreasing',
        description: 'Chimney exterior, hob, backsplash, cabinet exterior & sink sanitization',
        customerSpecification: 'Steam/degreaser treatment on tiles, cabinets and kitchen counter.',
        measurementType: 'FIXED_QUANTITY' as const,
        inputUnit: 'unit',
        billingUnit: 'unit',
        pricingScope: 'PER_ROOM' as const,
        defaultRate: '1850.00',
        taxRatePercent: '18.00',
        estimatedDurationMinutes: 90,
        checklistTemplateId: null,
      },
    ];

    for (const svc of starterServices) {
      const createdSvc = await tx.service.upsert({
        where: { tenantId_name: { tenantId: demoTenant.id, name: svc.name } },
        update: {},
        create: {
          tenantId: demoTenant.id,
          ...svc,
        },
      });
      await tx.servicePriceVersion.upsert({
        where: { serviceId_versionNumber: { serviceId: createdSvc.id, versionNumber: 1 } },
        update: {},
        create: {
          tenantId: demoTenant.id,
          serviceId: createdSvc.id,
          versionNumber: 1,
          unitRate: svc.defaultRate,
          taxRatePercent: svc.taxRatePercent,
          reason: 'Initial seeded rate',
          createdByUserId: arjun.id,
        },
      });
    }

    await tx.roomTemplate.upsert({
      where: { tenantId_name: { tenantId: demoTenant.id, name: '3 BHK Apartment Standard' } },
      update: {},
      create: {
        tenantId: demoTenant.id,
        name: '3 BHK Apartment Standard',
        propertyType: '3 BHK Apartment',
        roomsJson: [
          { name: 'Living & Dining Room', defaultMeasurementType: 'AREA', defaultUnit: 'ft' },
          { name: 'Master Bedroom', defaultMeasurementType: 'AREA', defaultUnit: 'ft' },
          { name: 'Bedroom 2', defaultMeasurementType: 'AREA', defaultUnit: 'ft' },
          { name: 'Bedroom 3', defaultMeasurementType: 'AREA', defaultUnit: 'ft' },
          { name: 'Kitchen', defaultMeasurementType: 'FIXED_QUANTITY', defaultUnit: 'unit' },
          { name: 'Bathrooms', defaultMeasurementType: 'COUNT', defaultUnit: 'unit' },
        ],
      },
    });

    // Demo Customers, Sites, Conversation & Enquiries
    const custMeera = await tx.customer.upsert({
      where: { tenantId_phoneE164: { tenantId: demoTenant.id, phoneE164: '+919847011223' } },
      update: {},
      create: {
        tenantId: demoTenant.id,
        fullName: 'Meera Nair',
        phoneE164: '+919847011223',
        email: 'meera.nair@example.com',
        notes: 'Prefers morning slots between 10 AM and 12 PM',
        createdByUserId: arjun.id,
      },
    });

    const existingSite = await tx.customerSite.findFirst({
      where: { tenantId: demoTenant.id, customerId: custMeera.id, label: 'Greenwood Apartments' },
    });
    const siteGreenwood =
      existingSite ??
      (await tx.customerSite.create({
        data: {
          tenantId: demoTenant.id,
          customerId: custMeera.id,
          label: 'Greenwood Apartments',
          propertyType: '3 BHK Apartment',
          addressLine1: 'Flat 7B, Greenwood Apartments, Infopark Road',
          city: 'Kakkanad, Kochi',
          postalCode: '682030',
          accessNotes: 'Visitor parking near Tower B; ask security for intercom 702.',
        },
      }));

    const existingEnquiry = await tx.enquiry.findUnique({
      where: { tenantId_enquiryNumber: { tenantId: demoTenant.id, enquiryNumber: 'ENQ-0001' } },
    });
    if (!existingEnquiry) {
      const conv = await tx.conversation.create({
        data: {
          tenantId: demoTenant.id,
          customerId: custMeera.id,
          channel: 'WHATSAPP',
          status: 'OPEN',
          lastMessageAt: new Date(),
          messages: {
            create: [
              {
                tenantId: demoTenant.id,
                direction: 'INBOUND',
                messageType: 'TEXT',
                body: 'Hi, we need deep cleaning for our 3 BHK flat at Greenwood Apartments, Kakkanad this week.',
                deliveryStatus: 'RECEIVED',
              },
            ],
          },
        },
      });

      await tx.enquiry.create({
        data: {
          tenantId: demoTenant.id,
          enquiryNumber: 'ENQ-0001',
          customerId: custMeera.id,
          siteId: siteGreenwood.id,
          conversationId: conv.id,
          source: 'WHATSAPP',
          status: 'NEW',
          requestedServiceSummary: '3 BHK Full Home Deep Cleaning + Kitchen Degreasing',
          propertyType: '3 BHK Apartment',
          notes: 'Customer requested morning inspection slot.',
          aiExtractionDraftJson: {
            confidence: 0.91,
            detectedService: 'Home Deep Cleaning',
            detectedPropertyType: '3 BHK Apartment',
            detectedLocation: 'Kakkanad, Kochi',
            missingFields: [],
          },
          createdByUserId: arjun.id,
        },
      });
    }

    // Phase 1C Starter Appointment & Inspection for Greenwood Apartments
    const existingApt = await tx.appointment.findUnique({
      where: { tenantId_appointmentNumber: { tenantId: demoTenant.id, appointmentNumber: 'APT-0001' } },
    });
    let apt = existingApt;
    if (!apt) {
      const start = new Date();
      start.setUTCHours(4, 30, 0, 0); // 10:00 AM IST
      const end = new Date(start.getTime() + 120 * 60_000);

      apt = await tx.appointment.create({
        data: {
          tenantId: demoTenant.id,
          appointmentNumber: 'APT-0001',
          status: 'CONFIRMED',
          customerId: custMeera.id,
          siteId: siteGreenwood.id,
          assignedSupervisorId: rameshMembership.id,
          scheduledStart: start,
          scheduledEnd: end,
          notes: '3 BHK site inspection before deep cleaning quotation',
          createdByUserId: arjun.id,
        },
      });
    }

    const existingInsp = await tx.inspection.findUnique({
      where: { appointmentId: apt.id },
    });
    if (!existingInsp) {
      const firstSvc = await tx.service.findFirst({
        where: { tenantId: demoTenant.id, measurementType: 'AREA' },
      });

      const insp = await tx.inspection.create({
        data: {
          tenantId: demoTenant.id,
          appointmentId: apt.id,
          customerId: apt.customerId,
          siteId: apt.siteId,
          inspectorTenantUserId: apt.assignedSupervisorId ?? rameshMembership.id,
          status: 'IN_PROGRESS',
          propertyType: '3 BHK Apartment',
          rooms: {
            create: {
              tenantId: demoTenant.id,
              name: 'Living Room',
              sortOrder: 1,
            },
          },
        },
        include: { rooms: true },
      });

      const livingRoom = insp.rooms[0]!;
      const meas = await tx.measurement.create({
        data: {
          tenantId: demoTenant.id,
          inspectionId: insp.id,
          roomId: livingRoom.id,
          label: 'Main Floor Area',
          measurementType: 'AREA',
          inputLength: '12',
          inputBreadth: '10',
          inputUnit: 'ft',
          calculatedQuantity: '120',
          calculatedUnit: 'sq_ft',
          canonicalQuantity: '11.1484',
          canonicalUnit: 'sq_m',
          capturedByUserId: ramesh.id,
        },
      });

      if (firstSvc) {
        await tx.inspectionServiceSelection.create({
          data: {
            tenantId: demoTenant.id,
            inspectionId: insp.id,
            roomId: livingRoom.id,
            serviceId: firstSvc.id,
            measurementId: meas.id,
          },
        });
      }
    }
  }, { timeout: 30_000, maxWait: 10_000 });

  console.log('Seed completed.');
}

main()
  .catch((err) => {
    console.error('Seed error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
