# FIELDO

## Multi-Application Foundation, Service Management Product, UX & Backend Delivery Bible

**Document status:** Baseline product and engineering specification\
**Version:** 1.1\
**Date:** 5 December 2026\
**Primary use:** Source of truth for reusable foundation architecture, application boundaries, backend development and implementation in Antigravity IDE\
**Product type:** Reusable application foundation with a first multi-tenant, configurable field-service management SaaS application\
**Initial market/use case:** Home and property services, starting with
deep cleaning\
**Future industries:** Painting, pest control, AC servicing, plumbing,
interior work and other measurement- or appointment-based field services

------------------------------------------------------------------------

# 1. How to use this document

This document is the authoritative baseline for product behaviour,
backend boundaries, tenant isolation, workflows, MVP scope and deferred
capabilities.

All implementation work must follow these rules:

1.  Treat **MVP / Phase 1** requirements as the delivery contract.
2.  Do not implement Phase 2 capabilities unless explicitly approved.
3.  Do not silently change a business rule. Record proposed changes in
    an Architecture Decision Record (ADR) and update this document.
4.  Keep business rules in backend domain/application services. The
    mobile and web clients must not be the source of truth for pricing,
    permissions, tenant identity, appointment availability or workflow
    transitions.
5.  Implement the product as a modular monolith initially. Do not
    introduce microservices without an approved architectural decision.
6.  Keep provider- and industry-specific configuration data-driven. Do not hardcode
    deep-cleaning services, rates, taxes, room types, currencies or
    wording into shared foundation packages or generic business logic.
7.  Enforce tenant scope on every tenant-owned read and write.
8.  Preserve audit history for quotations, prices, approvals, payments
    and important workflow changes.
9.  Design interfaces for fast field use: few taps, clear labels, large
    touch targets, autosave and graceful offline behaviour.
10. When a requirement is ambiguous, do not guess. Add a question or ADR
    and isolate the implementation behind an interface/configuration
    point.

## 1.1 Requirement labels

-   **MUST**: Required for MVP.
-   **SHOULD**: Strongly recommended; may be deferred only with an
    explicit decision.
-   **MAY**: Optional enhancement.
-   **PHASE 2**: Explicitly out of MVP scope.
-   **PROHIBITED**: Must not be implemented in the described way.

## 1.2 Product principles

-   Speed and low-friction customer interaction.
-   WhatsApp-first customer communication; no customer app required for
    MVP.
-   Simple, premium, uncluttered mobile experience.
-   Capture information once and reuse it throughout the lifecycle.
-   Supervisor should capture measurements, not calculate them manually.
-   Deterministic backend calculations and workflow rules.
-   Configurable multi-tenant platform, not a single-company
    application.
-   Strong data isolation and traceability.
-   Modular architecture that can expand to other field-service
    verticals.

------------------------------------------------------------------------

# 2. Product overview

The platform helps independent service providers manage customer
enquiries, site inspections, measurements, quotations, bookings, service
execution, invoices, payments and feedback.

Each provider (tenant) operates independently on the shared SaaS
platform. A tenant manages its own customers, sites, employees, service
catalogue, rates, appointments, documents, WhatsApp number, branding and
business settings.

The SaaS platform operator manages tenant onboarding,
subscription/platform configuration and central integrations. Tenant
users must never see another tenant's operational data.

## 2.1 MVP target users

1.  **Business Owner / Tenant Admin** --- full access to the provider's
    business data and configuration.
2.  **Operations Admin** --- manages enquiries, customers, appointments,
    staff, quotations, jobs and operational records.
3.  **Site Supervisor** --- sees only assigned visits/jobs and captures
    inspection and execution information.

The MVP may implement Owner and Operations Admin as separate roles or as
permission profiles. The permission model must support their separation
even if the first tenant uses one admin account.

## 2.2 Client applications

-   **Admin mobile app:** dashboard, enquiries, appointments, customers,
    sites, quotations, jobs, invoices, payments and basic settings.
-   **Supervisor mobile app:** assigned work, site inspection,
    measurements, photos, service execution, checklists and permitted
    payment recording.
-   **Admin web application:** richer operational management, calendar,
    configuration, reporting and finance views.
-   **Customer interface:** WhatsApp conversation and secure
    links/documents. No customer mobile app in MVP.

Preferred mobile approach: one React Native application with role-based
navigation and authorization. The backend remains the authority for
permissions.

------------------------------------------------------------------------

# 3. Scope boundaries

## 3.1 MVP / Phase 1 --- included

### Platform foundation

-   Multi-tenant organization model.
-   Tenant onboarding and activation/deactivation.
-   Tenant-specific users, roles and permissions.
-   Authentication, session management and password reset.
-   Tenant-scoped data access.
-   Audit logging for important actions.
-   Provider business profile, branding basics, timezone, currency and
    tax settings.

### Customer and site management

-   Customer records identified within a tenant by normalized phone
    number.
-   Multiple sites/addresses per customer.
-   Site/property type, address, access notes and contact details.
-   Customer and site history within the same tenant.
-   Manual customer/site creation and editing by authorized staff.

### Service catalogue and pricing

-   Provider-configurable categories and services.
-   Service description/specification, unit, built-in measurement type,
    rate, tax and active status.
-   Configurable room types/templates.
-   Basic materials catalogue where required.
-   Admin-configurable supervisor rate-edit permission and discount
    limits/approval rules.

### WhatsApp enquiry handling

-   Official Meta WhatsApp Business Platform / Cloud API integration.
-   Tenant-specific WhatsApp Business phone numbers.
-   Central webhook endpoint and tenant resolution by receiving
    `phone_number_id`.
-   Webhook signature verification, message deduplication and event
    handling.
-   Tenant-scoped customer and conversation lookup.
-   Create enquiry from inbound message.
-   Basic AI-assisted intent/requirement extraction, with human/backend
    validation.
-   Tenant-specific reply configuration and templates.
-   Send outbound replies from the same tenant's WhatsApp number.

### Appointments and scheduling

-   Admin-created and customer-requested site visit appointments.
-   Supervisor working hours/availability.
-   Available slot lookup.
-   Auto-assignment based on availability and workload.
-   Admin override.
-   Prevent overlapping assignment.
-   Reschedule and cancel with audit history.
-   Offer alternative slots if no supervisor is available.

### Inspection and measurement

-   Assigned site visit list and detail.
-   Site/property details and room capture.
-   Predefined room templates.
-   Add/rename/duplicate rooms.
-   Built-in measurement types: Area, Volume, Perimeter, Count/Quantity
    and Direct Area.
-   Live calculation while entering dimensions.
-   Explicit units and supported conversions.
-   Photos, notes and customer requirements.
-   Select services required for each room/site.
-   Autosave and basic offline capture/sync.
-   Reuse/duplicate measurements where practical.

### Quotation

-   Generate quotation from inspection and service catalogue.
-   Quantity derived from saved measurements and service measurement
    type.
-   Rate, discount, tax and total calculation on backend.
-   Authorized rate override with reason/comment.
-   Approval workflow where configured.
-   Versioned quotations; sent versions are immutable.
-   Generate PDF and send through WhatsApp.
-   Customer can approve, reject or request changes using a secure,
    tenant-bound mechanism.
-   Record approval against exact quotation version and timestamp.

### Service booking and execution

-   Quotation approval and service booking are separate states.
-   Customer proposes/selects service date; provider confirms
    availability.
-   Service order/job creation from accepted quotation.
-   Assign supervisor/team.
-   Job status and execution checklist.
-   Before/after photos and notes.
-   Completion report and completion timestamp.
-   Record customer acknowledgement where available.

### Invoice, payment and feedback

-   Generate invoice based on approved quotation and authorized
    additional work.
-   Send invoice by WhatsApp.
-   Record full/partial payments with method, amount, date and
    reference/proof where applicable.
-   Payment methods configurable (cash, UPI, bank transfer, card, online
    gateway).
-   Receipt generation and WhatsApp delivery.
-   Outstanding balance tracking.
-   Feedback request and response tracking.
-   Feedback non-response must not block operational closure.

### Admin dashboards and basic reports

-   Operational dashboard counts and action queues.
-   Today's appointments/jobs.
-   Pending enquiries and quotations.
-   Pending invoices and payment summary.
-   Basic revenue/collection summary.
-   Staff workload and job status visibility.

## 3.2 Phase 2 --- explicitly deferred

-   Custom formula/calculation builder.
-   User-defined variables, expression editor and arbitrary formula
    composition.
-   Advanced wall/ceiling surface calculations and door/window
    deductions.
-   Material consumption formulas and automatic material estimation.
-   Advanced measurement templates and complex property geometry.
-   AI-generated quotations or autonomous pricing decisions.
-   Advanced AI conversational booking and negotiation.
-   Customer mobile application or customer portal with full account
    features.
-   Customer self-service rescheduling with complex rules, if not
    covered by MVP secure links.
-   Advanced route optimization, GPS tracking and live field staff
    tracking.
-   Inventory procurement, stock movements and warehouse management.
-   Payroll, commissions and advanced HR.
-   Accounting ledger, bank reconciliation and full accounting
    integration.
-   Multi-branch advanced hierarchy and inter-branch transfers.
-   Subscription billing automation and advanced SaaS monetization,
    unless separately prioritized.
-   Multiple WhatsApp numbers per tenant with routing rules, if initial
    release supports one number per tenant.
-   Advanced analytics, BI and configurable report builder.
-   Multiple languages and localization beyond initial
    currency/timezone-ready design.
-   Customer loyalty, memberships and recurring service plans.
-   Automated payment gateway reconciliation.
-   Dynamic workflow designer and tenant-defined workflow automation.
-   Microservices extraction.

## 3.3 Scope guardrails

-   Do not build a generic CRM, ERP, accounting or inventory system in
    MVP.
-   Do not build a custom formula editor in MVP.
-   Do not require customers to install an app or create a platform
    account to enquire or approve a quote.
-   Do not use WhatsApp Web automation, browser automation or unofficial
    libraries.
-   Do not allow AI to commit bookings, change prices, approve
    quotations, issue refunds or record payments without validated
    backend commands and required authorization.
-   Do not let a supervisor access all tenant customers, staff or jobs
    by default.
-   Do not treat quotation approval as a confirmed service appointment.
-   Do not overwrite a quotation after it has been sent.
-   Do not allow unknown WhatsApp numbers to fall back to a default
    tenant.

------------------------------------------------------------------------

# 4. Core business workflow

## 4.1 End-to-end lifecycle

1.  Customer sends a WhatsApp message to a provider's business number.
2.  Platform resolves the tenant from the receiving WhatsApp Business
    `phone_number_id`.
3.  Customer is found or created within that tenant using normalized
    phone number.
4.  A conversation and enquiry are created or continued.
5.  System gathers service type, site and missing information
    conversationally.
6.  If an inspection is needed, customer/admin requests a site visit.
7.  Scheduler checks available slots and eligible supervisors.
8.  Supervisor is assigned automatically or by admin.
9.  Supervisor visits and captures property/room details, measurements,
    photos and required services.
10. Backend calculates quantities using built-in measurement rules.
11. Backend generates a quotation from measurements and tenant service
    pricing.
12. Authorized user reviews, adjusts permitted rates/discounts and
    submits quotation.
13. PDF is generated and sent through the tenant's WhatsApp number.
14. Customer approves, rejects or requests modification.
15. Approval is stored against an immutable quotation version.
16. Customer proposes/selects service date; provider confirms it.
17. Service job is scheduled and assigned.
18. Supervisor/team execute work and complete checklists/photos.
19. Authorized user completes the job and generates invoice.
20. Payment(s) are recorded; receipt is issued.
21. Feedback request is sent and response tracked.
22. Job is closed according to completion and payment policy; feedback
    status remains separate.

## 4.2 Workflow state model

Keep statuses explicit and validated by backend transition rules.

**Enquiry** - `NEW` - `IN_PROGRESS` - `AWAITING_CUSTOMER` -
`INSPECTION_REQUIRED` - `QUOTATION_IN_PROGRESS` - `CONVERTED` -
`CLOSED_LOST` - `CANCELLED`

**Appointment** - `REQUESTED` - `SLOT_PROPOSED` - `CONFIRMED` -
`RESCHEDULE_REQUESTED` - `COMPLETED` - `CANCELLED` - `NO_SHOW`

**Inspection** - `NOT_STARTED` - `IN_PROGRESS` - `SUBMITTED` -
`REVIEW_REQUIRED` - `APPROVED`

**Quotation** - `DRAFT` - `PENDING_APPROVAL` - `APPROVED_INTERNALLY` -
`SENT` - `CUSTOMER_APPROVED` - `CUSTOMER_REJECTED` -
`REVISION_REQUESTED` - `EXPIRED` - `CANCELLED`

A customer approval applies to a specific immutable quotation version.

**Service booking/job** - `AWAITING_DATE` - `DATE_PROPOSED` -
`SCHEDULED` - `ASSIGNED` - `IN_PROGRESS` - `ON_HOLD` - `COMPLETED` -
`CANCELLED`

**Invoice** - `DRAFT` - `ISSUED` - `PARTIALLY_PAID` - `PAID` - `VOID`

**Payment** - `PENDING` - `SUCCESS` - `FAILED` - `REVERSED`

**Feedback** - `NOT_REQUESTED` - `REQUESTED` - `RECEIVED` - `DECLINED` -
`EXPIRED`

Do not allow clients to submit arbitrary status values. Use command
endpoints/application use cases that validate legal transitions.

------------------------------------------------------------------------

# 5. Multi-tenant model and isolation

## 5.1 Tenant model

A tenant represents one independent service-provider business.
Tenant-owned data includes customers, sites, enquiries, conversations,
appointments, employees, inspections, measurements, service catalogue,
quotations, jobs, invoices, payments, files and settings.

Every tenant-owned database record MUST include `tenant_id`, directly or
through a parent relationship with verified tenant ownership. Prefer
explicit tenant scope on high-value operational tables.

## 5.2 Tenant resolution

**Primary rule:** For inbound WhatsApp, resolve the tenant from the
receiving WhatsApp Business phone number ID, not from the sender's phone
number or message text.

Example: - Tenant A: ABC Cleaning --- WhatsApp phone number ID A. -
Tenant B: Sparkle Services --- WhatsApp phone number ID B. - The same
customer phone number may exist independently in both tenants.

Inbound flow: 1. Receive webhook at central platform endpoint. 2. Verify
Meta signature using the configured app secret. 3. Parse the receiving
`phone_number_id`. 4. Resolve the active integration mapping to exactly
one tenant. 5. Reject/quarantine unknown, inactive or ambiguous
mappings. 6. Deduplicate using provider event/message ID. 7. Create a
tenant-scoped conversation and process the event. 8. Send replies
through the integration belonging to that same tenant.

Never use a default tenant for unknown phone numbers. Never trust a
tenant ID in message text, query parameters or untrusted webhook fields
other than the verified provider routing identifier.

## 5.3 WhatsApp integration mapping

Suggested entity: `tenant_whatsapp_integrations`

Fields: - `id` - `tenant_id` - `provider` (initially META_WHATSAPP) -
`waba_id` - `phone_number_id` (unique) - `display_phone_number` -
`business_name` - `access_token_secret_ref` (secret manager reference
only; never plaintext token) - `webhook_status` - `integration_status` -
`verified_at` - `created_at`, `updated_at`

For MVP, assume one active WhatsApp number per tenant unless product
decisions explicitly expand this. Keep the schema capable of multiple
integrations later.

## 5.4 Database isolation

-   PostgreSQL shared database/shared schema with `tenant_id` is the
    initial model.
-   Add indexes beginning with `tenant_id` for tenant-scoped queries.
-   Use PostgreSQL Row-Level Security (RLS) as defence in depth where
    operationally feasible.
-   Application services must set tenant context from authenticated
    identity/resolved integration.
-   Never accept tenant scope solely from client-provided body or query
    values.
-   Every repository query for tenant-owned data must require tenant
    context.
-   Cross-tenant access is prohibited except platform-admin operations
    explicitly authorized and audited.
-   Background jobs must carry tenant ID and revalidate ownership before
    processing.
-   File/object paths must be tenant-scoped and access controlled with
    short-lived signed URLs.
-   Add automated cross-tenant negative tests for every major resource.

## 5.5 Customer identity

-   Customer uniqueness is tenant-scoped, not global.
-   Normalize phone numbers to E.164 where possible.
-   Do not merge customer profiles across tenants, even if phone numbers
    match.
-   A customer contacting Tenant A must not expose their Tenant B
    history.
-   If the same customer uses a different number, staff may link records
    only through an authorized, audited process.

------------------------------------------------------------------------

# 6. Roles and permissions

Use RBAC with optional permission-level configuration. Enforce on
backend APIs and domain use cases, not only by hiding UI controls.

## 6.1 Platform roles

-   `PLATFORM_ADMIN`: platform-level tenant and integration
    administration.
-   `PLATFORM_SUPPORT`: limited support access with explicit audit and
    tenant-scoped support grants.

## 6.2 Tenant roles

-   `TENANT_OWNER`
-   `OPERATIONS_ADMIN`
-   `SUPERVISOR`
-   Future: `ACCOUNTS`, `SALES_COORDINATOR`, `BRANCH_MANAGER`

## 6.3 Permission matrix (MVP baseline)

  ------------------------------------------------------------------------------------
  Capability                             Owner     Operations Admin         Supervisor
  ------------------------- ------------------ -------------------- ------------------
  Tenant settings                         Full   Limited/configured                 No

  Users/staff                             Full  Manage if permitted        Own profile

  All customers/sites                      Yes                  Yes Assigned work only

  Enquiries                                Yes                  Yes   Assigned/related
                                                                                  only

  Appointments                             Yes                  Yes           Assigned
                                                                          appointments

  Service catalogue/rates                 Full           Configured          Read-only

  Inspection/measurements                  Yes                  Yes     Assigned sites

  Modify rate                     Configurable         Configurable Only if explicitly
                                                                               enabled

  Discount                        Configurable         Configurable Only if explicitly
                                                                               enabled

  Approve price exception                  Yes        If authorized                 No

  Quotations                               All                  All     Assigned quote
                                                                                  only

  Schedule service                         Yes                  Yes      View assigned

  Job execution/checklists                 Yes                  Yes      Assigned jobs

  Invoice create/issue                     Yes        If authorized                 No

  Record payment                           Yes        If authorized      If explicitly
                                                                               allowed

  Change invoice                  Yes, audited        If explicitly                 No
  amount/write-off                                       authorized 

  Reports/finance                         Full           Configured       Own assigned
                                                                          metrics only
  ------------------------------------------------------------------------------------

A supervisor must not see tenant-wide customer lists, other supervisors'
assignments, business financial reports or unrelated records.

------------------------------------------------------------------------

# 7. Application UX and screen inventory

## 7.1 Visual direction

Use the approved mobile design direction: - Clean, premium, minimal
interface. - White/light neutral backgrounds and soft grey surfaces. -
Orange as primary action/accent colour. - Rounded cards and controls;
restrained shadows. - Clear typography and strong information
hierarchy. - Avoid dense dashboards and excessive decorative charts. -
Use readable labels and status chips. - Large touch targets for field
staff. - Important actions reachable in one or two taps. - Keep Admin
and Supervisor visual language consistent while showing role-relevant
content.

The design references shared in the project are the visual baseline. Do
not introduce a new visual system without approval.

## 7.2 Admin mobile app screens

### A. Home dashboard

Purpose: show what needs attention today.

Components: - Greeting and tenant/business context. - Summary cards: new
enquiries, today's site visits, pending quotations, today's services,
pending invoices. - Today's schedule with customer/site, time and
assigned supervisor. - Quick actions: create enquiry, add customer,
schedule visit, create quotation. - Recent activity/alerts. - Avoid
displaying too many financial metrics on the first screen.

### B. Enquiries

-   Enquiry list with status, customer, service requested, received time
    and source.
-   Search/filter by status/date/service.
-   Enquiry detail: conversation summary, customer/site, requirements,
    attachments, activity timeline.
-   Assign owner, request missing information, create site visit, close
    lost.
-   Show WhatsApp conversation context where available.

### C. Appointments

-   Day/list view on mobile.
-   Appointment detail with site, customer, slot, assigned supervisor,
    notes and status.
-   Confirm, reschedule, cancel, reassign.
-   Show supervisor availability conflicts clearly.

### D. Customers

-   Search by name/phone.
-   Customer profile with contact details, sites, enquiries, quotations,
    jobs, invoices and notes.
-   Add/edit customer and site.
-   No cross-tenant search.

### E. Sites

-   Site list and detail.
-   Address, property type, access notes, room/measurement history and
    service history.
-   Create site visit.

### F. Quotations

-   Draft/sent/approved/rejected/revision list.
-   Quotation detail with line items, quantities, unit rates, tax,
    discount and total.
-   Preview PDF.
-   Send/resend through WhatsApp.
-   Create revision as a new version.
-   Record customer decision and timestamp.

### G. Services/catalogue

-   Categories and services.
-   Unit, built-in measurement type, default rate, tax, active state.
-   Supervisor rate/discount policy.
-   Phase 1 does not expose custom formula configuration.

### H. Jobs/services

-   Scheduled, in-progress, completed and cancelled jobs.
-   Job detail, team assignment, checklist status, before/after media
    and completion report.

### I. Invoices/payments

-   Invoice list, invoice detail, issue/send, payment history and
    outstanding amount.
-   Record payment and issue receipt.
-   Do not permit unauthorized invoice amount changes.

### J. Staff

-   Staff list, role, contact, active status, working hours/availability
    and workload.
-   Admin-only assignment and staff management.

### K. Settings

-   Business profile and branding basics.
-   Currency, timezone, tax settings.
-   WhatsApp integration status.
-   Working hours and appointment slot settings.
-   Service catalogue settings.
-   Permissions and approval thresholds.

## 7.3 Supervisor mobile app screens

### A. Supervisor home

Purpose: help supervisor start the next task quickly.

Components: - Greeting and date. - Today's assigned site visits/jobs. -
Next appointment with time, customer and location. - Quick actions:
start visit, continue inspection, start service. - Pending inspection
drafts and sync status. - No tenant-wide operational or financial
dashboard.

### B. My site visits

-   Only appointments assigned to the signed-in supervisor.
-   Today/upcoming/completed filters.
-   Site, customer, slot, status and navigation action.
-   Start visit / mark arrival.

### C. Site detail

-   Customer/site details and contact action.
-   Property type and access notes.
-   Prior measurements if the supervisor is authorized and relevant.
-   Visit requirements and checklist.

### D. Inspection and measurements

-   Choose property template.
-   Add rooms (living room, bedroom, kitchen, bathroom, balcony, windows
    etc.).
-   Select a room and enter dimensions.
-   Show the calculated quantity immediately.
-   Capture room photos.
-   Select services required.
-   Add notes/voice-to-text note if supported.
-   Duplicate similar room or reuse prior measurement where permitted.
-   Autosave and offline status.
-   Submit inspection.

### E. Quotation review (permission-controlled)

-   Preview calculated service quantities and rates.
-   Only show rate edit controls if permission allows.
-   Require reason for rate changes.
-   Apply discount only within allowed threshold; otherwise submit for
    approval.
-   Submit draft for admin approval or send only if explicitly
    authorized.

### F. My services/jobs

-   Only assigned jobs.
-   Job details, customer/site, scheduled time, team and service
    checklist.
-   Start/pause/resume/complete subject to workflow rules.
-   Before/after photos and notes.
-   Completion confirmation.

### G. Payment recording (optional permission)

-   Record payment amount and method.
-   Capture transaction reference/proof where required.
-   Supervisor cannot change invoice totals, write off balance or issue
    refunds.

### H. Profile

-   Own profile, availability if permitted, app preferences and sync
    status.

## 7.4 Admin web application

Web app provides the richer operational experience: - Dashboard with
operational and collection overview. - Enquiry/customer/site
management. - Calendar with day/week/month views and supervisor lanes. -
Drag/drop assignment only if backend revalidates conflicts. - Service
catalogue and pricing configuration. - Quotation and invoice
management. - Staff availability/workload. - Reports and exports with
permission checks. - Tenant settings, WhatsApp integration and audit
history.

## 7.5 UX constraints

-   Never show actions the current role cannot perform.
-   Hiding a control is not authorization; backend must still reject
    unauthorized calls.
-   Use explicit loading, empty, error, offline and retry states.
-   Prevent accidental duplicate submissions with idempotency keys.
-   Confirm destructive or irreversible actions.
-   Show unsaved/offline state clearly.
-   Preserve entered measurement data if the app closes or network
    drops.
-   Do not make supervisors navigate long forms to capture a simple
    room.
-   Avoid asking customers for information already known in the tenant's
    customer/site record; confirm it when appropriate.

------------------------------------------------------------------------

# 8. Measurement engine --- MVP requirements

This is a core product differentiator. Supervisor data entry must be
extremely simple. The supervisor enters dimensions; the app calculates
the result. The supervisor must not be asked to understand formulas or
manually calculate area.

## 8.1 Phase 1 built-in measurement types

  ---------------------------------------------------------------------------
  Measurement type  Inputs               Formula/output    Example unit
  ----------------- -------------------- ----------------- ------------------
  AREA              Length, breadth      L × B             sq ft / sq m

  VOLUME            Length, breadth,     L × B × H         cu ft / cu m
                    height                                 

  PERIMETER         Length, breadth      2 × (L + B)       ft / m

  COUNT             Number               Count value       piece / unit

  DIRECT_AREA       Area value           Entered area      sq ft / sq m

  FIXED_QUANTITY    Configured/entered   Quantity          service-specific
                    quantity                               
  ---------------------------------------------------------------------------

## 8.2 Supervisor capture flow

1.  Open assigned site visit.
2.  Select property type/template.
3.  Select or add room.
4.  Enter length.
5.  Enter breadth.
6.  App immediately calculates area.
7.  Select unit (default from tenant/site settings).
8.  Capture photos and notes.
9.  Select applicable service(s).
10. Repeat for each room.
11. Review summary and submit inspection.

For a 12 ft × 10 ft room, the app displays 120 sq ft automatically. The
supervisor should never type `120` after entering the dimensions.

## 8.3 Measurement configuration in MVP

Admin configures the service with: - Measurement type selected from
built-in types. - Display/input unit. - Billing unit. - Default unit
rate. - Whether measurement is mandatory. - Whether service is priced
per room, per site or per item, where applicable. - Tax configuration. -
Supervisor rate-edit permission and approval policy.

No custom formula builder in MVP.

## 8.4 Measurement data requirements

Store: - Original input values and units. - Measurement type and
version. - Calculated quantity and unit. - Room/site association. -
Capture user and timestamp. - Optional notes and media references. -
Whether data was captured offline and sync metadata.

Use decimal-safe arithmetic (e.g. decimal database type, not binary
floating-point for money/quantity calculations). Define rounding policy
centrally. Validate positive, plausible dimensions and unit
compatibility. Preserve original dimensions even if a converted display
value is shown.

## 8.5 Unit conversion

Support only approved conversions in MVP, such as: - ft ↔ m - sq ft ↔ sq
m - cu ft ↔ cu m - inch ↔ ft where required

Use a central unit conversion library/service. Do not mix incompatible
dimensions. Store canonical quantity plus original input/unit.

## 8.6 Phase 2 custom calculation builder

Deferred features may include: - Admin-defined variables and formula
editor. - Arithmetic, brackets and approved functions such as
SUM/MIN/MAX. - Optional inputs and defaults. - Wall/ceiling area,
openings and deductions. - Material consumption formulas. - Formula
preview, validation, versioning and audit. - Restricted expression DSL;
never evaluate arbitrary JavaScript, Python or SQL supplied by tenant
users.

Keep measurement type, measurement record and service pricing rule as
separate concepts so Phase 2 can be introduced without redesigning
inspection or quotation flows.

------------------------------------------------------------------------

# 9. Service catalogue and pricing

## 9.1 Configurable service model

A service should contain: - Tenant ID. - Category. - Name and
description. - Customer-facing specification. - Measurement type. -
Input/billing unit. - Default unit rate. - Tax rule. - Optional material
association. - Estimated duration (optional). - Checklist template
reference (optional). - Active/inactive state. - Effective date/version
for price changes.

Examples are illustrative only; do not hardcode them: - Room cleaning
priced per sq ft. - Bathroom cleaning priced per unit. - Window cleaning
priced per sq ft or piece. - Pest treatment priced per area or visit. -
AC service priced per unit.

## 9.2 Pricing calculation

Quotation line total is calculated on backend:

`line_subtotal = quantity × unit_rate`

Then apply authorized line/document discounts and configured tax rules
in a documented order. Store the calculation breakdown and rounding
result.

Pricing must be deterministic and reproducible. The same quote version
must retain the exact rates, tax rules, quantities and calculation
result used when it was created.

## 9.3 Price changes

-   Tenant admin can change default rates.
-   Rate changes affect new quotations only.
-   Existing quotations retain price snapshots.
-   Supervisor rate edit is disabled by default.
-   If enabled, rate changes require a reason and may require admin
    approval.
-   Discount limits are tenant-configurable.
-   Exceeding a limit requires approval; do not silently clamp or accept
    the discount.

------------------------------------------------------------------------

# 10. Quotation requirements

## 10.1 Quotation content

-   Tenant business identity/logo/contact/tax details.
-   Unique quotation number.
-   Customer and site details.
-   Inspection summary.
-   Service line descriptions and specifications.
-   Room/area/quantity, unit, rate and line amount.
-   Discount and tax breakdown.
-   Grand total and currency.
-   Terms and conditions.
-   Validity date.
-   Version and generated timestamp.
-   Approval/rejection instructions.

## 10.2 Versioning and approval

-   Every issued/revised quotation has an immutable version.
-   A change after sending creates a new version.
-   Approval references quotation ID + version ID + timestamp + decision
    channel.
-   A customer must not accidentally approve a superseded version
    without the system making the version clear.
-   Store approver identity/channel and evidence metadata.
-   Secure approval links must be unguessable, expiring and
    tenant-bound; avoid exposing internal IDs.
-   Validate that the quote is still eligible for approval and not
    expired/cancelled.

## 10.3 Quotation is not booking

A quotation approval indicates commercial acceptance only. It does not
confirm the service date. Service booking requires a separate
availability check and provider confirmation.

------------------------------------------------------------------------

# 11. Appointment scheduling and assignment

## 11.1 Availability rules

-   Tenant defines business hours, working days, slot duration and
    holidays.
-   Supervisor availability derives from working schedule, approved
    leave/unavailability and existing assignments.
-   Prevent overlapping visits/jobs for the same supervisor.
-   Consider estimated visit duration and configurable buffer time.
-   Offer alternative slots if no eligible supervisor is available.
-   Admin can override assignment (`allowConflictOverride: true`) only as an authorized admin/manager action with an explicit `overrideReason` and a mandatory audit record (`APPOINTMENT_CREATED_WITH_CONFLICT_OVERRIDE` / `APPOINTMENT_RESCHEDULED_WITH_CONFLICT_OVERRIDE`).

## 11.2 Auto-assignment

MVP strategy: 1. Filter active supervisors with required skills/service
eligibility if skill data exists. 2. Filter by working hours and
availability. 3. Exclude conflicts. 4. Rank by current workload / number
of assigned tasks in the relevant period. 5. Select eligible supervisor
using deterministic tie-breaking. 6. Persist assignment atomically;
recheck conflict during write.

Do not rely on a UI-only availability check. Concurrent requests must
not double-book a supervisor.

## 11.3 Reschedule/cancel

-   Preserve previous slot and assignment in history.
-   Record who requested and who approved the change.
-   Notify customer and supervisor through configured channels.
-   Do not delete cancelled appointment records.

------------------------------------------------------------------------

# 12. WhatsApp integration and conversational workflow

## 12.1 Integration policy

Use the official Meta WhatsApp Business Platform / Cloud API. The
platform owns the webhook and outbound messaging integration layer. Each
tenant connects its own WhatsApp Business Account/phone number through
the supported onboarding process.

Do not use WhatsApp Web, QR-session automation or unofficial
message-sending libraries.

## 12.2 Inbound message processing

1.  Verify webhook signature.
2.  Parse event and receiving `phone_number_id`.
3.  Resolve tenant integration.
4.  Reject/quarantine unknown or inactive integration.
5.  Deduplicate by provider message ID/event ID.
6.  Normalize sender phone number.
7.  Find/create tenant-scoped customer.
8.  Find/create conversation.
9.  Persist inbound message.
10. Enqueue processing.
11. AI may extract intent, service, site/property type, dates and
    missing fields.
12. Backend validates extracted data and starts the appropriate
    workflow.
13. Send reply using the same tenant integration.

Webhook endpoint should acknowledge quickly after durable event capture;
long-running AI/PDF work should be asynchronous.

## 12.3 Conversation rules

-   Conversation identity includes tenant + customer phone +
    channel/account context.
-   One customer's message to Tenant A must not merge with their
    conversation at Tenant B.
-   Keep message history tenant-scoped.
-   AI output is untrusted structured input, not an executable command.
-   Confirm ambiguous service/site/date details with customer.
-   Do not infer price or availability from language model output.
-   Transactional actions must invoke validated application use cases.
-   Respect WhatsApp template and customer service window policies.
-   Store provider message IDs and delivery/read status where provided.
-   Handle retry, failure and rate limits.

## 12.4 Outbound messaging

-   Use tenant's configured integration.
-   Use approved templates when required.
-   Persist message intent and status.
-   Use transactional outbox so committed business actions are not lost
    if WhatsApp is unavailable.
-   Retry transient failures with backoff; do not endlessly retry
    permanent errors.
-   Keep PDF/media links secure and time-limited.
-   Do not expose another tenant's documents or phone numbers.

------------------------------------------------------------------------

# 13. Service execution

## 13.1 Job creation

Create a service job only after: - Customer approval of a valid
quotation version. - Service date is selected/proposed. - Provider
confirms availability.

Job should snapshot relevant accepted quotation line items and service
details.

## 13.2 Job execution

-   Assign supervisor/team.
-   Show only assigned jobs to supervisor.
-   Supervisor starts job, completes service checklist, captures
    before/after photos and notes.
-   Support pause/on-hold with reason.
-   Completion requires required checklist items and required evidence.
-   Admin may review/override with audit trail.
-   Customer acknowledgement may be recorded but should not be the only
    way to close a job.

## 13.3 Additional work

Additional work beyond approved scope must be recorded as an authorized
change/add-on. It must not silently alter the approved quote or invoice.
MVP can use an admin-approved additional line item/change record.

------------------------------------------------------------------------

# 14. Invoice, payments and feedback

## 14.1 Invoice

-   Generate after job completion, unless tenant policy explicitly
    allows a deposit/pro-forma workflow.
-   Derive amount from accepted quotation and approved additional work.
-   Store invoice line snapshots and tax/discount breakdown.
-   Issue invoice with unique tenant-scoped number.
-   Issued invoice is immutable except through credit/void/reissue
    process approved for MVP.
-   Send invoice through WhatsApp.

## 14.2 Payments

-   Support multiple partial payments.
-   Payment amount must be positive and cannot exceed outstanding
    balance unless overpayment policy is explicitly configured.
-   Store method, date/time, reference, notes, recorded by and proof
    attachment.
-   Online gateway payments must be confirmed by verified provider
    callbacks, not client claims.
-   Supervisor may record payment only if permission is enabled.
-   Supervisor cannot edit invoice amount, write off outstanding balance
    or refund.
-   Payment reversal/refund is a separately authorized and audited
    action.

## 14.3 Receipt and feedback

-   Issue receipt for successful/verified payment.
-   Send receipt/thank-you message.
-   Request rating and comments.
-   Feedback status is separate from job status.
-   Customer not responding to feedback must not keep the job open.

------------------------------------------------------------------------

# 15. Backend architecture

## 15.1 Recommended baseline stack

-   Backend: Node.js + TypeScript.
-   API: REST, versioned (`/api/v1`).
-   Database: PostgreSQL.
-   ORM: Prisma or an equivalent migration-capable ORM.
-   Queue/cache: Redis + BullMQ (or equivalent).
-   File storage: S3-compatible object storage.
-   Mobile: React Native.
-   Admin web: React.
-   WhatsApp: Meta Cloud API.
-   PDF: server-side HTML template + PDF renderer.
-   Push: Firebase Cloud Messaging where required.
-   Hosting: cloud provider selected by delivery/operations
    requirements.
-   Observability: structured logs, metrics, traces and error
    monitoring.

These are the recommended defaults, not a reason to force a rewrite if
an existing project has an approved compatible stack. Any stack
deviation should be recorded in an ADR.

## 15.2 Architecture style

Build a **modular monolith** with clear module boundaries. One
deployable backend initially, with separate domain/application modules
and shared infrastructure.

Do not split into microservices in MVP. Keep external integrations
behind adapters so they can be scaled/extracted later.

## 15.3 Cross-application architecture: reusable foundation

### 15.3.1 Foundational architectural decision

**FIELDO defines a reusable application foundation. The Service Management SaaS is the first application built on that foundation; it is not the foundation itself.**

The long-term objective is to build multiple independent applications using shared technical capabilities. A future Interior Design Management application is an explicit example. It must be able to reuse authentication, authorization, tenancy primitives, file/media handling, notifications, audit, observability, document-generation infrastructure, common UI components and selected generic utilities without depending on Service Management business modules.

The architecture has three logical layers:

1. **Reusable Foundation:** application-agnostic technical capabilities, contracts, infrastructure adapters and shared UI primitives.
2. **Application Domain:** independent business capabilities for each product. The first application is Service Management; a future application may be Interior Design, or another product.
3. **Application Experience:** each product's own web/mobile interfaces, navigation, branding, terminology and customer experience.

```text
                    REUSABLE FOUNDATION
  Identity & Access | Tenancy Primitives | Security & Policy
  Audit | Observability | Notifications | File/Media Storage
  Document Infrastructure | Background Jobs | Integration SDKs
  UI Design System | Common Form Controls | Generic Utilities
                            |
                 Versioned packages / contracts
                            |
             +--------------+----------------+
             |                               |
   SERVICE MANAGEMENT APP          INTERIOR DESIGN APP
   - Enquiries & customers          - Design clients & projects
   - Site inspections               - Rooms & spaces
   - Service catalogue              - Design concepts & revisions
   - Measurements/pricing           - Materials & specifications
   - Quotations                     - Estimates & proposals
   - Scheduling/jobs                - Project stages & approvals
   - Invoices/payments              - Project billing
             |                               |
   Independent application          Independent application
   experience and domain             experience and domain
```

### 15.3.2 What belongs in the reusable foundation

The foundation may contain the following packages. Build only the capabilities required by the first application; do not implement every item speculatively.

| Foundation package | Responsibility | Examples of reuse |
|---|---|---|
| Identity | Authentication, sessions, password reset, identity contracts | Sign-in for both applications |
| Authorization | RBAC primitives, permission evaluation, policy interfaces | App-specific roles and permissions |
| Tenancy | Tenant context, tenant lifecycle primitives, isolation helpers | Multi-tenant products that need tenant isolation |
| Security | Secret handling interfaces, secure defaults, input/security utilities | All applications |
| Audit | Actor, action, target, timestamp and change metadata | Audit trails across products |
| Observability | Structured logging, metrics, traces, correlation IDs | All applications |
| Notifications | Channel-neutral notification contracts and delivery orchestration | WhatsApp, email, push, in-app |
| File/media | Upload lifecycle, metadata, access control, signed URL interfaces | Site photos, design images, renders and documents |
| Document infrastructure | Template/render/delivery framework, storage and versioning primitives | Quotations, invoices, proposals, reports |
| Background jobs | Queue contracts, retries, idempotency and job instrumentation | PDF generation, media processing, notifications |
| Integration SDK | Provider adapter contracts, webhook verification primitives | WhatsApp, email, payment and storage providers |
| UI design system | Tokens, typography, buttons, inputs, cards, dialogs and layout primitives | Consistent but independently branded applications |
| Form primitives | Generic field rendering, validation integration and reusable controls | Inspection forms and project forms |
| Common utilities | Date/time, localization, money primitives, unit conversion where truly generic | Applications that require them |

Foundation packages must not contain industry-specific business rules, screens or domain entities. They should expose stable interfaces and sensible defaults, not dictate every application's workflow.

### 15.3.3 What must remain application-specific

**Service Management application owns:**
- Enquiries, customer/site operational records and conversations.
- Service catalogue, service pricing and cleaning/field-service terminology.
- Site visits, inspection templates and field measurements.
- Service-specific measurement interpretation and quotation rules.
- Supervisor assignment, service jobs, execution checklists and completion.
- Invoices, payments and feedback rules specific to this product.

**Future Interior Design application owns:**
- Design clients, projects, sites, rooms and spaces.
- Design briefs, concepts, revisions and approvals.
- Mood boards, 2D/3D assets, renders and visualization workflows.
- Material catalogues, finishes, specifications and design selections.
- Interior-specific measurements, estimation and material calculations.
- Project milestones, procurement/work packages and progress billing rules.

The Interior Design application must not import Service Management domain modules, database tables, controllers or workflows. The reverse is also true. Reuse technical capabilities through foundation contracts; do not reuse another application's business model merely because the names appear similar.

### 15.3.4 Shared utilities versus shared domain logic

Reuse a capability only at the correct abstraction level:

- **Measurement primitives may be shared:** decimal-safe arithmetic, unit definitions/conversion, dimension value objects, validation and measurement capture metadata.
- **Measurement business rules remain application-owned:** cleaning room calculations, wall/ceiling area interpretation, paint deductions, material consumption and interior-specific estimating.
- **Document infrastructure may be shared:** template rendering, PDF generation, document storage, version metadata and delivery.
- **Document content remains application-owned:** quotation, invoice, design proposal, estimate and project report templates and rules.
- **Workflow infrastructure may be shared:** state-machine execution primitives, transition validation hooks, audit and event publication.
- **Workflow definitions remain application-owned:** service job lifecycle versus interior design review and project milestone lifecycle.
- **Money primitives may be shared:** decimal arithmetic, currency representation and rounding utilities.
- **Commercial policies remain application-owned:** discounts, tax treatment, deposits, milestone billing and quotation approval rules.

Do not turn the foundation into a generic business platform with speculative abstractions. Extract common capabilities when a concrete second use case proves the abstraction.

### 15.3.5 Package and dependency rules

1. Foundation packages must be application-agnostic and must not import from `applications/*`.
2. Application domain packages may depend on foundation contracts and approved shared utilities, but never on another application's domain.
3. Shared packages must not contain application-specific labels, statuses, API routes, database tables or workflow transitions.
4. Application-specific implementations are injected through interfaces/ports or registered adapters.
5. Each application controls its own navigation, screens, branding, terminology and user journeys.
6. Applications may use different subsets of foundation capabilities. Do not force every app to adopt tenancy, WhatsApp or a particular UI framework if it does not need them.
7. Keep foundation package APIs small, documented and versioned. Use semantic versioning or an equivalent compatibility policy.
8. Breaking changes require migration notes, tests for every consuming application and an explicit version update.
9. Avoid circular dependencies. A foundation package must never call into an application to discover business rules.
10. Shared technical infrastructure does not imply shared business data or cross-application customer identity.

### 15.3.6 Data ownership and isolation across applications

- Each application owns its business schema/tables and migrations.
- Do not create one shared customer, project, service or quotation table for unrelated applications merely to maximize reuse.
- A multi-tenant application must enforce tenant isolation within its own data boundary using the controls in Section 5 and Section 17.
- Tenant identity/context may be supplied by the foundation, but application-specific authorization and ownership checks remain mandatory.
- Separate applications should have independent data access boundaries. They may share infrastructure services (for example, an object-storage service) through scoped namespaces, metadata and authorization controls.
- Do not allow an identity, tenant or file reference from one application to grant access to another application's data.
- Cross-application integrations, if ever required, must use explicit authenticated APIs/events and least-privilege scopes. They are not an MVP requirement.

### 15.3.7 Repository organization target

A monorepo is a practical starting point for shared TypeScript packages, but it is not a requirement to deploy all applications together. Use workspace tooling only when it adds value. The following is a target organization to evolve toward, not a demand to create empty packages before they are needed:

```text
fieldo-platform/
├── packages/
│   ├── foundation/
│   │   ├── identity/
│   │   ├── authorization/
│   │   ├── tenancy/
│   │   ├── security/
│   │   ├── audit/
│   │   ├── observability/
│   │   ├── notifications/
│   │   ├── file-storage/
│   │   ├── document-engine/
│   │   ├── background-jobs/
│   │   └── integration-contracts/
│   ├── shared-domain/
│   │   ├── money/
│   │   ├── units/
│   │   ├── measurement-primitives/
│   │   └── common-types/
│   └── ui/
│       ├── design-tokens/
│       ├── components/
│       └── form-primitives/
├── applications/
│   ├── service-management/
│   │   ├── backend/
│   │   ├── admin-web/
│   │   ├── mobile/
│   │   └── domain/
│   └── interior-design/              # future; not MVP
│       ├── backend/
│       ├── admin-web/
│       ├── mobile/
│       └── domain/
├── infrastructure/
│   ├── deployment/
│   ├── observability/
│   └── environments/
└── docs/
    ├── architecture/
    └── decisions/
```

The current Service Management implementation may begin as a modular monolith with `shared/` infrastructure inside its repository. Extract a package into `packages/foundation/` only when its interface is stable and a real reuse case exists. Do not perform a premature repository restructuring just to match this illustrative tree.

### 15.3.8 Delivery strategy for reusable foundation

| Stage | Deliverable | Scope |
|---|---|---|
| Foundation baseline | Stable technical contracts and essential shared capabilities | Only what Service Management MVP requires |
| Application 1 | Service Management SaaS | Complete deep-cleaning-first field-service workflow |
| Foundation hardening | Extract and generalize proven reusable components | Remove accidental application coupling; add package tests/versioning |
| Application 2 | Interior Design application | Separate domain and experience using selected foundation packages |
| Future applications | Additional products/verticals | Reuse proven foundation; add new capabilities only when justified |

The first application must remain the delivery priority. Interior Design is an architectural validation target for the future, not an expansion of Service Management MVP scope.

## 15.3 Logical architecture

``` text
Admin Mobile App       Supervisor Mobile App       Admin Web App
       |                        |                         |
       +------------------------+-------------------------+
                                |
                         API Gateway / Backend
                                |
             Authentication + Tenant Context + RBAC
                                |
                       Application Use Cases
                                |
   +----------------+-----------+-------------+----------------+
   |                |           |             |                |
Customer/Site   Enquiry/WA  Scheduling   Inspection/       Quotation/
Management      Conversation Appointment Measurement       Pricing
   |                |           |             |                |
   +----------------+-----------+-------------+----------------+
                                |
       Job Execution / Invoice / Payment / Feedback / Reporting
                                |
                   Domain Events + Transactional Outbox
                                |
       +------------------------+-----------------------------+
       |                        |                             |
   PostgreSQL              Redis/Queue                 Object Storage
       |                        |                             |
       +------------------------+-----------------------------+
                                |
                  Integration Adapters / Workers
                                |
             Meta WhatsApp / PDF / Push / Payment Gateway
```

## 15.4 Suggested module structure

``` text
src/
  app/
    server.ts
    routes.ts
    middleware/
      authentication.ts
      tenant-context.ts
      authorization.ts
      request-validation.ts
      error-handler.ts

  modules/
    platform/
      tenants/
      subscriptions/             # minimal platform hooks only if needed
    identity/
      users/
      roles/
      permissions/
      sessions/
    organizations/
      business-profile/
      settings/
      branches/                  # schema-ready; advanced branch workflows later
    customers/
    sites/
    service-catalogue/
    materials/
    enquiries/
    conversations/
    whatsapp/
    appointments/
    scheduling/
    staff/
    inspections/
    measurements/
    pricing/
    quotations/
    service-jobs/
    checklists/
    invoices/
    payments/
    receipts/
    feedback/
    notifications/
    documents/
    reports/
    audit/

  shared/
    database/
    tenant/
    events/
    outbox/
    queue/
    storage/
    messaging/
    pdf/
    units/
    money/
    validation/
    errors/
    logging/
    observability/
    security/

  workers/
    whatsapp-inbound.worker.ts
    whatsapp-outbound.worker.ts
    pdf.worker.ts
    notification.worker.ts
    media.worker.ts

  tests/
    unit/
    integration/
    tenant-isolation/
    e2e/
```

Each module should separate: - `domain`: entities, value objects, domain
rules. - `application`: use cases/commands/queries and ports. -
`infrastructure`: repositories, provider adapters and persistence. -
`presentation`: HTTP controllers/routes/schemas.

Avoid controllers containing business logic. Avoid direct database
access from UI-facing controllers.

## 15.5 Backend request lifecycle

1.  Authenticate user or validate trusted integration webhook.
2.  Resolve tenant context from trusted source.
3.  Authorize action using role/permission.
4.  Validate request schema.
5.  Execute application use case.
6.  Apply domain rules and tenant ownership checks.
7.  Persist transactionally.
8.  Write audit record/domain event/outbox record as appropriate.
9.  Return a stable response envelope.
10. Perform slow side effects asynchronously.

## 15.6 API conventions

-   REST endpoints under `/api/v1`.
-   Consistent pagination, filtering, sorting and error format.
-   Validate all request payloads.
-   Use idempotency keys for create/payment/webhook-sensitive commands.
-   Use optimistic concurrency/version fields where concurrent edits are
    possible.
-   Use explicit commands for workflow transitions.
-   Do not expose internal database IDs if public opaque IDs are
    preferable.
-   Never expose secrets, access tokens or raw provider credentials.
-   Generate OpenAPI specification and keep it aligned with
    implementation.

Example endpoint groups (illustrative, final naming may follow
repository conventions):

``` text
POST   /api/v1/auth/login
POST   /api/v1/auth/refresh
GET    /api/v1/me

GET    /api/v1/customers
POST   /api/v1/customers
GET    /api/v1/customers/{customerId}
POST   /api/v1/customers/{customerId}/sites

GET    /api/v1/enquiries
POST   /api/v1/enquiries
POST   /api/v1/enquiries/{id}/assign
POST   /api/v1/enquiries/{id}/request-inspection

GET    /api/v1/appointments/availability
POST   /api/v1/appointments
POST   /api/v1/appointments/{id}/confirm
POST   /api/v1/appointments/{id}/reschedule
POST   /api/v1/appointments/{id}/cancel

GET    /api/v1/inspections/{id}
POST   /api/v1/inspections/{id}/rooms
POST   /api/v1/inspections/{id}/measurements
POST   /api/v1/inspections/{id}/submit

GET    /api/v1/service-catalogue
POST   /api/v1/service-catalogue
POST   /api/v1/quotations
POST   /api/v1/quotations/{id}/submit
POST   /api/v1/quotations/{id}/send
POST   /api/v1/quotations/{id}/revisions

POST   /api/v1/quotations/{id}/customer-decision
POST   /api/v1/service-bookings
POST   /api/v1/jobs/{id}/start
POST   /api/v1/jobs/{id}/checklist-items
POST   /api/v1/jobs/{id}/complete

POST   /api/v1/invoices
POST   /api/v1/invoices/{id}/issue
POST   /api/v1/invoices/{id}/payments
GET    /api/v1/invoices/{id}/receipt

POST   /api/v1/webhooks/whatsapp
```

These are endpoint examples, not a mandate to expose every operation as
a generic update. Use dedicated commands for business transitions.

------------------------------------------------------------------------

# 16. Core domain entities and data model

The following is a conceptual model. Final schema names and
normalization are implementation decisions, but the ownership and
relationships must be preserved.

## 16.1 Platform and identity

-   `tenants`: business account, status, slug, timezone, currency.
-   `tenant_settings`: business profile, tax defaults, operational
    settings.
-   `users`: login identity.
-   `tenant_users`: user-to-tenant membership and role.
-   `roles`, `permissions`, `role_permissions`: authorization.
-   `tenant_whatsapp_integrations`: WhatsApp routing
    credentials/references.
-   `audit_logs`: actor, tenant, action, resource, timestamp, metadata.

## 16.2 Customer operations

-   `customers`: tenant-scoped customer identity/contact.
-   `customer_sites`: customer property/site addresses and property
    type.
-   `enquiries`: requested service, source, status and owner.
-   `conversations`: tenant/customer/channel conversation.
-   `messages`: inbound/outbound message records and provider IDs.
-   `appointments`: visit/service appointment records.
-   `staff_availability`: working hours and unavailability.
-   `staff_assignments`: assignment history and current assignment.

## 16.3 Catalogue and inspection

-   `service_categories`
-   `services`
-   `service_price_versions`
-   `materials` (basic catalogue only)
-   `room_templates`
-   `inspections`
-   `inspection_rooms`
-   `measurements`
-   `inspection_service_selections`
-   `media_assets`

## 16.4 Commercial and execution

-   `quotations`
-   `quotation_versions`
-   `quotation_lines`
-   `quotation_decisions`
-   `service_bookings`
-   `service_jobs`
-   `job_assignments`
-   `checklist_templates`
-   `checklist_items`
-   `job_checklist_results`
-   `invoices`
-   `invoice_lines`
-   `payments`
-   `receipts`
-   `feedback`
-   `notification_outbox`

## 16.5 Important data constraints

-   All tenant-owned rows carry tenant ownership.
-   Use foreign keys and tenant-consistent relationships; prevent a row
    in Tenant A from referencing a parent in Tenant B.
-   Phone number uniqueness is scoped to tenant.
-   WhatsApp `phone_number_id` mapping must be unique.
-   Provider message ID must be deduplicated in the correct
    integration/account scope.
-   Quotation version numbers unique within quotation.
-   Invoice/quotation numbering unique within tenant and relevant
    financial period/series.
-   Store money as decimal with explicit currency; never use
    floating-point.
-   Store timestamps in UTC; render in tenant timezone.
-   Use soft deletion only where appropriate; financial/audit records
    should not be casually deleted.
-   Maintain created/updated timestamps and actor IDs.
-   Store immutable snapshots for sent quotations and issued invoices.

------------------------------------------------------------------------

# 17. Security and privacy

## 17.1 Authentication

-   Secure password hashing using a modern adaptive algorithm.
-   Short-lived access tokens and securely rotated refresh tokens, or
    equivalent session design.
-   Revoke sessions on password reset/user deactivation.
-   Rate-limit login and sensitive endpoints.
-   Support MFA later; keep architecture compatible.

## 17.2 Authorization

-   Backend-enforced RBAC and resource ownership checks.
-   Supervisor data filtered by assignment and tenant.
-   Platform support access must be explicit, time-bounded where
    possible and audited.
-   Prevent insecure direct object reference (IDOR) by checking tenant
    and permission on every resource.

## 17.3 Secrets

-   Store Meta tokens, API keys and signing secrets in a managed secret
    store.
-   Database stores only secret references or encrypted credentials
    according to security policy.
-   Never log access tokens, passwords, payment credentials or sensitive
    message content unnecessarily.

## 17.4 Files and media

-   Private object storage by default.
-   Short-lived signed URLs.
-   Validate file type, size and content.
-   Scan uploads where feasible.
-   Tenant-scoped object keys and authorization.
-   Do not trust a client-provided object key.

## 17.5 Audit

Audit at minimum: - Login/security events. - User/role changes. - Tenant
configuration changes. - Rate/discount overrides and approvals. -
Appointment assignment/reschedule/cancel. - Quotation
issue/revision/approval/rejection. - Job completion and overrides. -
Invoice issue/void. - Payment recording/reversal. - WhatsApp integration
changes. - Support access.

## 17.6 Privacy

-   Collect only required customer/site information.
-   Define retention and deletion policies.
-   Protect addresses, phone numbers, photos and conversation content.
-   Provide tenant-level access boundaries.
-   Do not use one tenant's customer data to train or personalize
    another tenant's AI workflow.

------------------------------------------------------------------------

# 18. Reliability, performance and offline operation

## 18.1 Reliability

-   Use database transactions for critical state changes.
-   Use transactional outbox for notifications and integration events.
-   Retry transient external failures with bounded exponential backoff.
-   Dead-letter repeatedly failing jobs and provide operational
    visibility.
-   Webhooks must be idempotent.
-   Do not mark messages delivered unless provider confirms delivery
    status.
-   Use graceful degradation if WhatsApp, AI, PDF or push services are
    unavailable.

## 18.2 Performance

-   Index common tenant-scoped filters.
-   Paginate large lists.
-   Avoid N+1 database queries.
-   Use direct-to-object-storage uploads via signed URLs.
-   Generate PDFs and process media asynchronously.
-   Cache stable tenant configuration carefully with invalidation.
-   Do not cache tenant data without tenant-aware cache keys.

## 18.3 Offline supervisor mode

MVP should support basic offline capture for inspection data: - Cache
assigned appointments and necessary site data. - Save measurements,
notes and checklist drafts locally. - Queue media uploads and sync when
connectivity returns. - Show pending sync/error state. - Use
client-generated UUIDs/idempotency keys to avoid duplicate records. -
Resolve conflicts explicitly; never silently overwrite server-approved
data. - Do not allow offline actions that require real-time availability
or financial authorization to be treated as confirmed.

------------------------------------------------------------------------

# 19. AI boundaries

AI is an assistant for interpreting language and preparing structured
suggestions. It is not the system of record and does not own business
decisions.

Allowed in MVP: - Extract service intent and details from WhatsApp
messages. - Identify missing customer/site information. - Summarize
conversation for admin. - Suggest a reply based on tenant service
catalogue and policy. - Convert voice/text notes to structured draft
fields if implemented.

Not allowed without explicit human/backend validation: - Set or
negotiate final price. - Change service rates or discounts. - Confirm
appointment or supervisor assignment. - Approve quotation. -
Create/confirm service booking without deterministic validation. - Issue
invoice or refund. - Record payment as successful. - Bypass tenant
permissions or business policies.

Every AI suggestion must be validated against tenant-owned data and
business rules before it becomes a committed record.

------------------------------------------------------------------------

# 20. Notifications and document delivery

Notification channels: - WhatsApp for customer-facing updates. - Push
notifications for staff. - In-app notifications for admin/supervisor. -
Email may be added if required.

MVP events: - New enquiry. - Appointment
request/confirmation/reschedule/cancellation. - Supervisor assignment. -
Inspection submitted. - Quotation sent and customer decision. - Service
date confirmation. - Job assignment and completion. - Invoice issued. -
Payment receipt. - Feedback request.

Documents: - Quotation PDF. - Invoice PDF. - Payment receipt. - Job
completion summary/report.

Documents must be generated from immutable business snapshots and stored
privately.

------------------------------------------------------------------------

# 21. Reporting and dashboards

## 21.1 Admin dashboard

-   New/open enquiries.
-   Today's site visits.
-   Pending quotations.
-   Approved quotations awaiting service date.
-   Today's scheduled jobs.
-   In-progress jobs.
-   Pending invoices.
-   Amount collected/outstanding for selected period.
-   Quick actions and attention-needed list.

## 21.2 Supervisor dashboard

-   Today's assigned visits/jobs.
-   Next task.
-   Pending inspection drafts.
-   Jobs in progress.
-   Completed jobs.
-   Offline/sync status.

Do not expose tenant-wide revenue or unrelated staff data to supervisors
unless specifically permissioned.

## 21.3 MVP reports

-   Enquiry status summary.
-   Appointment/visit summary.
-   Quotation conversion summary.
-   Job completion summary.
-   Invoice and collection summary.
-   Supervisor workload summary.

Advanced analytics and custom report builder are Phase 2.

------------------------------------------------------------------------

# 22. Non-functional requirements and acceptance criteria

## 22.1 Tenant isolation

-   Given a user belongs to Tenant A, requests for Tenant B resources
    must return an authorization/not-found response without leaking
    record existence.
-   Same phone number in two tenants produces two separate customer
    records.
-   A WhatsApp message received by Tenant A's phone number is processed
    only in Tenant A.
-   Unknown/inactive phone number IDs are quarantined/rejected and never
    routed to a default tenant.
-   Background workers revalidate tenant ownership.

## 22.2 Measurement

-   Entering 12 ft × 10 ft immediately yields 120 sq ft.
-   Changing a dimension recalculates output.
-   Unit conversion yields equivalent quantities within defined
    precision.
-   Invalid/negative dimensions are rejected.
-   Original input values and calculated result are persisted.
-   Supervisor does not need to configure formulas.

## 22.3 Quotation

-   Backend calculation matches the configured quantity, rate, discount
    and tax rules.
-   A sent quotation version cannot be edited.
-   Revision creates a new version.
-   Approval is attached to the exact version.
-   Customer approval does not automatically confirm a service date.

## 22.4 Scheduling

-   A supervisor cannot be assigned overlapping confirmed work.
-   Concurrent booking attempts cannot double-book.
-   Admin override is permission-checked and audited.
-   Rescheduling retains history.

## 22.5 Payment

-   Partial payments update outstanding balance correctly.
-   Duplicate payment requests are prevented through idempotency.
-   Supervisor cannot change invoice total or write off balance.
-   Receipt corresponds to a verified payment.

## 22.6 Usability

-   Supervisor can open the next assigned task from home with minimal
    navigation.
-   Measurement entry is simple and calculator output is visible
    immediately.
-   App preserves drafts after temporary network loss.
-   Empty, loading, offline and error states are provided.

## 22.7 Engineering quality

-   Unit tests cover domain calculations and state transitions.
-   Integration tests cover persistence and tenant context.
-   Automated cross-tenant authorization tests exist.
-   API contract/OpenAPI is maintained.
-   Database migrations are versioned.
-   No secrets committed to source control.
-   Logs and metrics support production diagnosis.

------------------------------------------------------------------------

# 23. Testing strategy

## Unit tests

-   Measurement formulas and conversions.
-   Money/tax/discount calculation.
-   State transition rules.
-   Permission policy.
-   Tenant resolution mapping logic.
-   Slot availability and conflict rules.

## Integration tests

-   Repository tenant scoping.
-   Transactional quotation version creation.
-   Payment posting and balance updates.
-   Outbox creation and worker retries.
-   WhatsApp webhook signature and deduplication.
-   File authorization.

## Tenant-isolation tests

For every important entity, test: - Tenant A can access its record. -
Tenant B cannot access Tenant A's record. - Supervisor can access
assigned records only. - Background job cannot process mismatched tenant
records. - Unknown WhatsApp phone number ID is not routed.

## End-to-end tests

-   WhatsApp enquiry → customer → inspection → measurement → quotation →
    approval → service booking → job completion → invoice → payment →
    receipt.
-   Appointment conflict and rescheduling.
-   Offline inspection capture and sync.
-   Quote revision and old-version approval rejection.

------------------------------------------------------------------------

# 24. Delivery plan

The exact schedule must be estimated after repository and team
assessment. Suggested implementation sequence:

## Phase 1A --- Foundation

-   Project structure, configuration and environments.
-   Tenant model and tenant context.
-   Authentication, memberships, RBAC.
-   PostgreSQL schema/migrations.
-   Audit and observability foundation.
-   Tenant-isolation test harness.

## Phase 1B --- Customer, catalogue and WhatsApp

-   Customer/site management.
-   Service catalogue and pricing.
-   WhatsApp integration mapping.
-   Webhook verification, tenant routing and deduplication.
-   Conversation/message persistence.
-   Enquiry workflow and basic AI extraction.

## Phase 1C --- Appointment and inspection

-   Staff profiles and availability.
-   Appointment scheduling/assignment.
-   Supervisor mobile workflows.
-   Inspection, room and photo capture.
-   Built-in measurement engine.
-   Offline draft/sync baseline.

## Phase 1D --- Pricing and quotation

-   Backend pricing engine.
-   Quote generation and immutable versions.
-   PDF generation.
-   WhatsApp delivery.
-   Customer decision/approval.

## Phase 1E --- Service execution and finance

-   Service booking and job lifecycle.
-   Checklists and media.
-   Invoice generation.
-   Partial/full payments and receipts.
-   Feedback request/response.

## Phase 1F --- Admin experience and production readiness

-   Admin mobile and web screens.
-   Dashboards and MVP reports.
-   Permissions review.
-   Load/security/UAT.
-   Deployment, monitoring, backups and operational runbooks.

## Phase 2

-   Custom calculation builder and advanced measurement.
-   Advanced workflow/AI capabilities.
-   Customer portal/app.
-   Inventory, accounting, payroll and advanced branches.
-   Route optimization and advanced analytics.
-   Additional industry-specific modules.

------------------------------------------------------------------------

# 25. Antigravity IDE implementation instructions

Use this section as the standing instruction for AI-assisted
development.

## 25.1 Before coding

1.  Inspect the existing repository, package files, current architecture
    and implemented features.
2.  Do not overwrite or recreate working code without understanding it.
3.  Compare current code against this specification.
4.  Identify gaps and propose an incremental implementation plan.
5.  Confirm the existing stack and preserve compatible conventions.
6.  Create/update architecture notes and ADRs for deviations.
7.  Identify migrations and backward compatibility impact before schema
    changes.

## 25.2 During coding

- Treat the reusable foundation as application-agnostic. Do not put Service Management or cleaning-specific business logic in foundation packages.
- Keep the Service Management domain independent from any future application domain. Do not introduce Interior Design features into this MVP.
- Reuse technical capabilities through stable interfaces; do not couple applications through shared business tables or direct domain imports.
- Extract a shared package only when a concrete reuse case and stable contract exist; avoid speculative frameworks and empty abstractions.
- Keep application-specific screens, terminology, statuses, templates, pricing policies and workflows inside the owning application.

-   Implement one module/use case at a time.
-   Keep domain logic independent from HTTP, database and external
    providers.
-   Use dependency injection or explicit ports/adapters for
    integrations.
-   Add tenant context to every tenant-owned use case and repository
    operation.
-   Validate authorization and ownership in backend.
-   Use transactions for multi-record business operations.
-   Use idempotency for webhooks, payments and retryable commands.
-   Add tests with every business rule.
-   Keep API schemas and OpenAPI documentation current.
-   Do not add Phase 2 features unless explicitly instructed.
-   Do not fabricate placeholder success responses for real
    integrations.
-   Do not place secrets in code or `.env` committed to source control.
-   Use environment-specific configuration and secret management.
-   Keep code readable and avoid unnecessary abstractions.

## 25.3 Before declaring a task complete

-   Run formatting, linting, type checks and relevant tests.
-   Add/verify database migrations.
-   Verify tenant isolation and role permissions.
-   Verify error and retry handling.
-   Verify logs do not expose secrets or sensitive customer data.
-   Update API documentation and this document if behaviour changed.
-   Report files changed, tests run, known gaps and decisions required.

## 25.4 Do not do these things

- Do not treat the Service Management application as the reusable foundation itself.
- Do not put cleaning, painting or interior-design business rules inside application-agnostic foundation packages.
- Do not make the future Interior Design application depend on Service Management modules or business tables.
- Do not create a shared cross-application customer/project/service database solely for code reuse.
- Do not over-engineer a plugin marketplace or universal workflow/formula engine in the MVP.

-   Do not implement custom formulas in MVP.
-   Do not create microservices in MVP.
-   Do not use a global customer identity across tenants.
-   Do not route WhatsApp messages using sender phone number alone.
-   Do not trust tenant IDs from the frontend.
-   Do not allow an unknown WhatsApp number to map to a default tenant.
-   Do not let AI execute transactions directly.
-   Do not calculate financial totals only in the frontend.
-   Do not overwrite sent quotation or issued invoice snapshots.
-   Do not use floating-point arithmetic for money.
-   Do not treat quote approval as confirmed booking.
-   Do not expose all tenant records to supervisors.
-   Do not silently change approved requirements.

## 25.5 Suggested first Antigravity task

"Read `FIELDO.md` completely. Inspect the current repository without changing files. Produce a gap analysis mapping existing code to each MVP module and requirement in the document. Identify the current stack, architecture, database schema, authentication and tenant-isolation approach. Separately classify existing components as (a) reusable foundation candidates, (b) Service Management domain capabilities, or (c) application experience. Identify any cleaning/service-specific logic incorrectly placed in shared infrastructure. Propose an incremental plan that preserves the working application, establishes clean foundation contracts and avoids premature package extraction. List risks, missing modules, conflicting decisions and required migrations. Do not implement Phase 2 or Interior Design features. Do not modify code until the gap analysis is presented."

### 25.6 Foundation-boundary review for every implementation task

Before implementing a feature, Antigravity must answer:

1. Is this a generic technical capability, a reusable primitive, or Service Management business logic?
2. If reusable, is there a concrete consumer beyond the current feature, and can the contract be expressed without application-specific language?
3. Does the proposed change introduce a dependency from foundation into an application, or from one application into another?
4. Are data ownership, tenant isolation, authorization and package compatibility preserved?
5. Is the abstraction needed now, or should it remain inside the Service Management modular monolith until a second real use case exists?

Do not extract speculative abstractions. Record material architectural choices as ADRs and update `FIELDO.md`.

------------------------------------------------------------------------

# 26. Open decisions to confirm before production

These are product/business choices that should be confirmed rather than
guessed during implementation:

1.  Initial deployment country/currency/tax rules and legal invoice
    requirements.
2.  Whether one tenant can have multiple branches in MVP or only one
    operational location.
3.  Whether one tenant can connect more than one WhatsApp number in MVP.
4.  Whether customer quotation approval uses a secure web page, WhatsApp
    interactive response, or both.
5.  Appointment slot duration, buffer and working-hours defaults.
6.  Whether a deposit/advance payment is required before service.
7.  Whether invoice is always generated after completion or some tenants
    require advance invoices.
8.  Exact supervisor permissions for payment recording, rate editing and
    discounts.
9.  Data retention and customer media retention period.
10. Required languages and regional formats for initial release.
11. Whether online payment gateway is part of MVP or payment recording
    is manual initially.
12. Final PDF branding and quotation/invoice numbering format.
13. Whether to adopt workspace/monorepo tooling immediately; default recommendation is to begin with the existing Service Management repository and introduce workspace tooling when shared packages have proven consumers.

Until confirmed, build configurable defaults and avoid hardcoding
assumptions.

------------------------------------------------------------------------

# 27. Definition of MVP complete

MVP is ready for pilot when a tenant can independently:

1.  Activate its business and configure its profile, staff, services,
    rates and WhatsApp number.
2.  Receive a WhatsApp enquiry and have it routed to the correct tenant.
3.  Identify/create a customer and site without exposing another
    tenant's records.
4.  Schedule and assign an inspection without double-booking.
5.  Capture room measurements and photos through the supervisor app.
6.  Get automatic standard calculations without formula setup.
7.  Generate a correct quotation from measurements and configured rates.
8.  Send the quotation and record a decision against its exact version.
9.  Confirm a service date and create/assign a job.
10. Complete the service checklist and capture before/after evidence.
11. Generate an invoice, record payments and issue a receipt.
12. Request and track customer feedback.
13. Operate the workflow with role-based access and tenant isolation.
14. Recover from transient network/integration failures without losing
    committed business data.
15. Keep application-specific business logic out of reusable technical foundation code, with clear documented boundaries and no dependency on a future Interior Design application.

**Final product rule:** MVP should be a dependable, tenant-isolated
service operations platform with a frictionless WhatsApp entry point and
a very simple field measurement workflow. Advanced formula design, broad
ERP features and autonomous AI operations belong to later phases.


------------------------------------------------------------------------

# 28. Architecture decision summary — reusable multi-application foundation

The following decisions are normative unless changed through an ADR:

- FIELDO is the product/foundation architecture specification; Service Management is Application 1.
- The reusable foundation contains technical capabilities and generic primitives, not vertical business logic.
- Interior Design is a future independent application and is explicitly outside the current MVP.
- Service Management and Interior Design may consume shared packages, but must not depend on each other's domain modules, schemas or workflows.
- Shared utilities must remain genuinely generic. Industry-specific calculations, templates, statuses, pricing and processes stay with the owning application.
- Build only the foundation capabilities needed for Application 1; validate and refine them when Application 2 is designed.
- Prefer a modular monolith for Application 1. A monorepo/workspace and package extraction are organizational choices to introduce when they provide real value, not prerequisites for MVP.
- Keep separate application data ownership and explicit security boundaries even when infrastructure is shared.

**Antigravity must follow these boundaries throughout implementation. If a requirement appears to conflict with them, stop and propose an ADR rather than silently coupling the applications.**
