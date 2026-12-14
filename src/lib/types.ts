import type { AvatarConfig } from '@/lib/avatar';

export type EmploymentType = 'full_time' | 'part_time' | 'contractor' | 'intern';
export type UserRole = 'employee' | 'admin';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'cancellation_requested' | 'in_progress' | 'taken' | 'expired';
export type LeaveOrigin = 'employee_request' | 'mandatory' | 'admin_entry';
export type ErganiStatus = 'not_required' | 'pending' | 'submitted' | 'needs_amendment';
export type RemoteMode = 'office' | 'remote_gr' | 'remote_abroad';
export type PolicyPeriod = 'week' | 'month' | 'quarter' | 'year';
export type ContractDirection = 'revenue' | 'cost';
export type ContractStatus = 'draft' | 'in_negotiation' | 'active' | 'expiring' | 'expired' | 'terminated';

export interface Team {
  id: string;
  name: string;
  lead_profile_id?: string;
}

export interface CompanyProfile {
  id: number;
  name: string;
  vat_number: string | null;
  logo_url: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ProfileSensitive {
  profile_id: string;
  afm: string;
  amka: string;
  ama_efka: string;
  iban: string;
  /** Payout bank name, e.g. Eurobank Ergasias. Optional. */
  bank_name?: string | null;
  /** SWIFT/BIC of the payout bank, 8 or 11 characters. Optional. */
  bank_swift?: string | null;
  address: string;
  birth_date: string;
  id_number?: string;
}

export interface Profile {
  id: string;
  auth_user_id?: string;
  first_name: string;
  last_name: string;
  name_el: string;
  work_email: string;
  /** Directory-level contact phone (non-sensitive, visible to staff like work email). */
  phone?: string | null;
  /**
   * Legacy free-text job title (defaulted to a meaningless "Team Member"). Superseded by the
   * effective-dated Role & Seniority assignment in `profile_role_history`; no longer written
   * from the People directory and only kept so historic rows still read back.
   */
  title?: string | null;
  team_id: string;
  team?: Team;
  manager_id?: string;
  employment_type: EmploymentType;
  start_date: string;
  end_date?: string;
  status: 'active' | 'on_leave' | 'departed';
  photo_url?: string | null;
  /** The choices behind a made avatar (see `src/lib/avatar.ts`); null when the photo is an upload. */
  avatar_config?: AvatarConfig | null;
  work_schedule: string[];
  role: UserRole; // joined from user_roles
  contracted_weekly_hours?: number | null;
  onboarding_completed_at?: string | null; // integration onboarding gate marker
  slack_required?: boolean; // admin-controlled: must this user connect Slack?
  sensitive?: ProfileSensitive; // admin only
}

export interface PaymentType {
  id: string;
  code: string;
  name_el: string;
  name_en: string;
  is_statutory: boolean;
  is_recurring_monthly: boolean;
  /** `null` clears an existing statutory month (the DB column is nullable). */
  default_period_month?: number | null;
  default_multiplier?: number | null;
  applies_to: EmploymentType[];
  active: boolean;
  sort_order: number;
}

export interface SalaryRecord {
  id: string;
  profile_id: string;
  valid_from: string;
  valid_to?: string;
  basis: 'monthly_gross' | 'daily_rate' | 'fixed_fee' | 'fee';
  gross_amount: number;
  currency: string;
  employer_cost_pct?: number | null;
  employer_cost_multiplier?: number | null;
  /** Absolute monthly employer cost in EUR (full company cost − gross). Preferred over the legacy multiplier. */
  employer_cost_amount?: number | null;
  /**
   * Optional total company cost per month as the accountant bills it. Not always known, so it is
   * filled in later. `gross_amount` is the NET, the gross is derived (net + employer cost).
   */
  full_company_cost?: number | null;
  note?: string;
  /**
   * Ledger entry kind. `base` (default) = the base rate; `recurring_extra` = a contractual monthly
   * extra (benefit); `one_time_bonus` = a single-month bonus. Everything paid is a ledger row.
   */
  entry_type?: 'base' | 'recurring_extra' | 'one_time_bonus';
  /** Extra/bonus name — the payroll draft note. NULL for base rows. */
  label?: string | null;
  /** Optional Dynamic Payment Type a recurring extra / one-off bonus is filed under. */
  payment_type_id?: string | null;
}

export interface EmployeeContract {
  id: string;
  profile_id: string;
  contract_type: 'indefinite' | 'fixed_term' | 'contractor';
  title?: string;
  start_date: string;
  end_date?: string | null;
  auto_renew: boolean;
  notice_days: number;
  status: 'active' | 'expired' | 'terminated';
  notes?: string | null;
  created_at?: string;
}

export type EmployeeDocumentType = 'degree' | 'certification' | 'language' | 'other';
export type EmployeeDocumentStatus = 'pending' | 'verified' | 'rejected';

/** A qualification document an employee uploaded: degree, certification or language certificate. */
export interface EmployeeDocument {
  id: string;
  profile_id: string;
  doc_type: EmployeeDocumentType;
  title: string;
  issuer: string | null;
  issued_on: string | null;
  expires_on: string | null;
  file_name: string;
  /** Object path inside the private `employee-documents` bucket: `<auth uid>/<uuid>_<name>`. */
  storage_path: string;
  file_size: number | null;
  mime_type: string | null;
  status: EmployeeDocumentStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
}

export interface PaymentDocumentType {
  id: string;
  code: string;
  label: string;
  emoji: string;
  is_default: boolean;
  active: boolean;
  sort_order: number;
  created_at?: string;
}

export interface PaymentDocument {
  id: string;
  name: string;
  type: 'payslip' | 'receipt' | 'invoice' | 'tax_sheet' | 'other' | string;
  size: string;
  uploaded_at: string;
  url?: string;
}

export interface PaymentRecord {
  id: string;
  profile_id: string;
  period: string; // YYYY-MM
  payment_type_id: string;
  payment_type?: PaymentType;
  gross: number;
  net: number;
  employer_contributions: number;
  total_cost: number;
  payment_date: string;
  /** One settlement can arrive as several transfers. Read it with `bankReferences()`. */
  bank_reference?: string[];
  status: 'planned' | 'paid' | 'cancelled';
  note?: string;
  documents?: PaymentDocument[];
}

export interface LeaveType {
  id: string;
  code: string;
  name_en: string;
  name_el: string;
  counts_against_balance: boolean;
  requires_document: boolean;
  requires_approval: boolean;
  colour: string;
  min_notice_days?: number;
  allow_retroactive?: boolean;
  sort_order?: number;
  is_hidden?: boolean;
}

export interface LeaveEntitlement {
  id: string;
  profile_id: string;
  year: number;
  entitlement_days: number;
  carried_over_days: number;
  carryover_expires_on?: string;
  /**
   * TRUE when an admin typed the carried-over value: the automatic carry-over calculation leaves
   * these rows alone. FALSE/absent rows are kept in sync with the calculation.
   */
  carryover_is_manual?: boolean;
}

/** Company-wide leave policy (singleton row). default_annual_days is the default per-year allowance. */
export interface LeavePolicy {
  id: boolean;
  default_annual_days: number;
  /** Cap on days carried into the next year. `null` = uncapped, `0` = no carry-over. */
  max_carryover_days?: number | null;
  /** Months into the new year that carried days stay usable (3 = 31 March). `null` = never expires. */
  carryover_expiry_months?: number | null;
  /** How long before the deadline the employee is warned about the expiring pot. Default 3. */
  carryover_warning_months?: number;
  /** Book whatever is left of an expiring pot on the last working days before it expires. */
  carryover_auto_book?: boolean;
  updated_at?: string;
  updated_by?: string | null;
}

export interface MandatoryLeave {
  id: string;
  name: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  status: 'draft' | 'published' | 'cancelled';
  created_by?: string;
  note?: string;
}

export interface LeaveRequest {
  id: string;
  profile_id: string;
  leave_type_id: string;
  leave_type?: LeaveType;
  start_date: string;
  end_date: string;
  half_day_start: boolean;
  half_day_end: boolean;
  working_days: number;
  status: LeaveStatus;
  origin: LeaveOrigin;
  mandatory_leave_id?: string;
  note?: string;
  document_url?: string;
  decided_by?: string;
  decided_at?: string;
  ergani_status: ErganiStatus;
  ergani_submitted_at?: string;
  rejection_reason?: string;
  admin_edit_reason?: string;
  /** TRUE for rows Orbit booked automatically to save an expiring carry-over pot. */
  is_auto_carryover?: boolean;
  detached?: boolean;
  linked_request_id?: string;
}

export interface PublicHoliday {
  id: string;
  date: string;
  name_el: string;
  name_en: string;
  scope: 'national' | 'thessaloniki';
  year: number;
}

export interface RemoteDay {
  id: string;
  profile_id: string;
  date: string;
  mode: RemoteMode;
  location?: string;
  note?: string;
  ergani_status: ErganiStatus;
  ergani_submitted_at?: string;
}

export interface RemotePattern {
  id: string;
  profile_id: string;
  weekday: string;
  mode: RemoteMode;
  valid_from: string;
  valid_to?: string;
}

/** One away-span on the company calendar, as returned by the `company_calendar` RPC. */
export interface CompanyCalendarSpan {
  kind: 'leave' | 'remote';
  profile_id: string;
  /** Set for leave spans; the request row itself stays readable to admins and its owner only. */
  leave_request_id: string | null;
  start_date: string;
  end_date: string;
  /** Remote mode for remote spans, null for leave. */
  mode: RemoteMode | null;
  /** Declared city for `remote_abroad`, null otherwise. */
  location: string | null;
}

export interface RemotePolicy {
  id: string;
  scope_type: 'company' | 'team' | 'employee';
  scope_id?: string;
  max_days_per_month?: number;
  max_days: number;
  period_type: PolicyPeriod;
  counts_leave?: boolean;
  /** Company-wide rule: remote days must be registered N calendar days in advance (0 = disabled). */
  registration_advance_days?: number;
  created_at?: string;
}

export interface RemoteAmendmentRequest {
  id: string;
  profile_id: string;
  date: string;
  requested_mode: 'office' | 'remote_gr' | 'remote_abroad';
  current_mode?: 'office' | 'remote_gr' | 'remote_abroad';
  location?: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at?: string;
  decided_at?: string;
  decided_by?: string;
}

export interface RemoteQuotaRequest {
  id: string;
  profile_id: string;
  date: string;
  requested_mode: 'office' | 'remote_gr' | 'remote_abroad';
  location?: string;
  reason?: string;
  period_used?: number;
  period_max?: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  created_at?: string;
  decided_at?: string;
  decided_by?: string;
}

/**
 * Coverage rule: at most `max_remote_per_day` members may be remote, and at most
 * `max_leave_per_day` members may be on leave, on the same calendar day.
 * A group is backed either by a Team (membership follows profiles.team_id) or by a
 * hand-picked member list in coverage_group_members. NULL cap = that kind is unrestricted.
 */
export interface CoverageGroup {
  id: string;
  name: string;
  scope_type: 'team' | 'custom';
  team_id: string | null;
  max_remote_per_day: number | null;
  max_leave_per_day: number | null;
  active: boolean;
  created_at?: string;
}

export interface CoverageGroupMember {
  group_id: string;
  profile_id: string;
}

/** One day of a group's absence load, as returned by the `coverage_load` RPC. */
export interface CoverageLoadRow {
  day: string;
  remote_count: number;
  leave_count: number;
  remote_names: string | null;
  leave_names: string | null;
}

/**
 * Employee asks for admin approval after a coverage rule blocked a leave request.
 * Approving it files the leave as an admin entry.
 */
export interface LeaveExceptionRequest {
  id: string;
  profile_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  working_days: number;
  /** Leave reason the employee typed in the blocked request. */
  note?: string | null;
  /** Auto-generated explanation of the coverage conflict. */
  reason?: string | null;
  group_id?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  created_at?: string;
  decided_at?: string | null;
  decided_by?: string | null;
}

export interface AttioLink {
  id: string;
  counterparty_id: string;
  attio_record_id: string;
  attio_object?: string;
  link_status: 'linked' | 'pending_review' | 'unlinked';
  linked_at?: string;
  last_inbound_at?: string;
  last_outbound_at?: string;
  orbit_arr?: number;
  orbit_active_contracts?: number;
  orbit_next_renewal?: string;
}

export interface AttioEvent {
  id: string;
  attio_event_id: string;
  event_type: string;
  payload: any;
  received_at?: string;
  processed_at?: string;
  status: 'processed' | 'skipped' | 'failed' | 'pending_review';
  error?: string;
}

export interface CounterpartyContact {
  id: string;
  counterparty_id: string;
  name: string;
  email?: string;
  phone?: string;
  role?: string;
  attio_person_id?: string;
  created_at?: string;
}

export interface Role {
  id: string;
  name: string;
  slug: string;
  attio_id?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CounterpartyRole {
  counterparty_id: string;
  role_id: string;
  role?: Role;
}

export interface Counterparty {
  id: string;
  legal_name: string;
  trade_name?: string;
  afm?: string;
  vat_number?: string;
  vat_valid?: boolean;
  vat_checked_at?: string;
  registration_number?: string;
  doy?: string;
  country: string;
  address?: string;
  website_domain?: string;
  status?: 'active' | 'archived';
  is_internal?: boolean;
  sync_to_attio?: boolean;
  notes?: string;
  attio_link?: AttioLink;
  contacts?: CounterpartyContact[];
  // Derived helper field in UI
  derived_role?: 'client' | 'supplier' | 'both' | 'none yet';
  // Computed tiering state (enriched client-side)
  tier?: CounterpartyTierState;
  // Multiple explicit roles
  roles?: Role[];
}

export type TierModel = 'client' | 'supplier';

export interface CounterpartyTierState {
  tier_index: number | null;
  tier_count: number;
  score: number | null;
  breakdown: Record<string, unknown>;
  computed_at?: string;
  label: string;
  color: string;
  overridden: boolean;
  override_tier_index?: number | null;
  override_reason?: string;
  override_expires_on?: string;
}

export interface TierModelVersion {
  id: string;
  model: TierModel;
  tier_count: number;
  config: Record<string, unknown>;
  created_by?: string | null;
  created_at?: string;
  active: boolean;
}

export interface CounterpartyTierRow {
  counterparty_id: string;
  model: TierModel;
  tier_index: number | null;
  tier_count: number;
  score: number | null;
  breakdown: Record<string, unknown>;
  model_version_id?: string | null;
  computed_at?: string;
}

export interface CounterpartyTierHistoryRow {
  id: string;
  counterparty_id: string;
  model: TierModel;
  old_tier_index: number | null;
  new_tier_index: number | null;
  old_tier_count: number | null;
  new_tier_count: number | null;
  old_score: number | null;
  new_score: number | null;
  cause: 'data_change' | 'config_change' | 'override';
  model_version_id?: string | null;
  changed_at?: string;
}

export interface CounterpartyTierOverride {
  id: string;
  counterparty_id: string;
  model: TierModel;
  tier_index: number | null;
  reason: string;
  expires_on?: string | null;
  created_by?: string | null;
  created_at?: string;
}

export interface Contract {
  id: string;
  counterparty_id: string;
  counterparty?: Counterparty;
  direction: ContractDirection;
  reference: string;
  type: string;
  status: ContractStatus;
  signed_on?: string;
  starts_on: string;
  ends_on?: string;
  auto_renews: boolean;
  renewal_term_months?: number;
  notice_period_days: number;
  notice_deadline?: string;
  value?: number;
  currency: string;
  billing_cadence: 'monthly' | 'quarterly' | 'annual' | 'milestone' | 'one_off';
  invoice_timing?: 'start_of_period' | 'end_of_period' | 'upon_milestone' | string;
  vat_treatment: 'domestic_24' | 'intra_eu_reverse_charge' | 'non_eu';
  owner_profile_id?: string;
  owner_profile?: Profile;
  product?: string;
  parent_contract_id?: string;
  /** Our position on the deal: prime, subcontractor under another vendor, or intercompany resale. */
  supply_role?: 'prime' | 'subcontractor' | 'intercompany';
  /** Ultimate client the work serves when we are not prime (e.g. VEB under Uni Systems). Never invoiced. */
  end_customer_id?: string | null;
  end_customer?: Counterparty;
  /** The prime contractor's own contract / PO number (flow-down reference). */
  prime_contract_ref?: string | null;
  /** Share of the billed amount the prime contractor retains, in percent. */
  prime_fee_pct?: number | null;
  notes?: string;
  /** Legacy single attachment (pre multi-document dossier); `counterparty_documents` is the source of truth. */
  document_name?: string;
  document_url?: string;
  document_uploaded_at?: string;
  discount_pct?: number;
  term_years?: number;
  service_start_date?: string;
  payment_terms_days?: number;
  lines?: ContractLine[];
  groups?: ContractLineGroup[];
  schedule?: ContractSchedule[];
}

/** How a space type is booked: one seat for the whole day, or seats inside a timed session. */
export type SpaceBookingMode = 'whole_day' | 'time_range';

/** Admin-configurable room kind (desk area, conference room, pod…). */
export interface SpaceType {
  id: string;
  name: string;
  booking_mode: SpaceBookingMode;
  color: string;
  sort_order: number;
  active: boolean;
  created_at?: string;
  spaces?: Space[];
}

/** An Outlook meeting that could not be mirrored into the room's sessions. */
export interface RoomClash {
  date: string;
  startsAt: string;
  endsAt: string;
  subject: string | null;
  organizer: string | null;
}

/** A declarable, bookable room. `capacity` is how many seats it holds. */
export interface Space {
  id: string;
  name: string;
  type_id: string;
  capacity: number;
  location?: string | null;
  notes?: string | null;
  active: boolean;
  created_by?: string | null;
  created_at?: string;
  /** Floor-plan geometry, in metres. Rooms without a floor are only listed, never drawn. */
  floor_id?: string | null;
  pos_x?: number;
  pos_z?: number;
  room_width?: number;
  room_depth?: number;
  room_height?: number;
  rotation?: number;
  /** Wall a meeting room's screen hangs on; `none` draws no screen. */
  screen_wall?: ScreenWall;
  /** Footprint: a plain rectangle, or an L cut out of one corner. */
  room_shape?: RoomShape;
  /** Size of the missing corner of an L-shaped room, in metres. */
  notch_width?: number;
  notch_depth?: number;
  notch_corner?: RoomCornerName;
  /** Outlook room mailbox whose meetings sync with this room's sessions. */
  outlook_email?: string | null;
  outlook_subscription_id?: string | null;
  outlook_subscription_expires_at?: string | null;
  outlook_synced_at?: string | null;
  outlook_sync_error?: string | null;
  outlook_clashes?: RoomClash[];
  outlook_sync_started_at?: string | null;
  outlook_sync_pending?: boolean;
  space_type?: SpaceType;
  sessions?: SpaceSession[];
  seats?: SpaceSeat[];
  desks?: SpaceDesk[];
}

/** A floor (or office) the 3D plan draws; rooms hang off exactly one floor. */
export interface OfficeFloor {
  id: string;
  name: string;
  /** Floor slab size in metres. */
  width: number;
  depth: number;
  sort_order: number;
  active: boolean;
  created_at?: string;
}

/** A room is a rectangle, or an L with one corner cut away. */
export type RoomShape = 'rect' | 'l';

/** Which corner of the bounding box an L-shaped room is missing. */
export type RoomCornerName = 'nw' | 'ne' | 'sw' | 'se';

/** The wall a room's screen hangs on. */
export type ScreenWall = 'none' | 'n' | 's' | 'w' | 'e';

/** A desk drawn inside a room. Furniture only — seats are booked, desks are not. */
export interface SpaceDesk {
  id: string;
  space_id: string;
  label?: string | null;
  description?: string | null;
  /** Centre of the desk, metres from the room centre: X east, Z south. */
  x: number;
  z: number;
  width: number;
  depth: number;
  rotation: number;
  /** Draw a screen and keyboard on the desk. Shared tables usually have neither. */
  has_monitor?: boolean;
  active: boolean;
  created_at?: string;
}

/** A chair drawn inside a room. Optional on a booking; one seat per room per day. */
export interface SpaceSeat {
  id: string;
  space_id: string;
  label?: string | null;
  /** Metres from the room centre: X east, Z south. */
  x: number;
  z: number;
  rotation: number;
  active: boolean;
  created_at?: string;
}

/** The window the first booker defined for a time-range space on one day. */
export interface SpaceSession {
  id: string;
  space_id: string;
  session_date: string;
  /** `HH:MM:SS` from Postgres. */
  starts_at: string;
  ends_at: string;
  title?: string | null;
  /** Free-text agenda shown with the session and carried into the invitations. */
  description?: string | null;
  /** `outlook` sessions are imported from the room mailbox and managed in Outlook. */
  source?: 'orbit' | 'outlook';
  outlook_ical_uid?: string | null;
  outlook_series_id?: string | null;
  outlook_event_id?: string | null;
  created_by?: string | null;
  created_at?: string;
  space?: Space;
  bookings?: SpaceBooking[];
}

/** How one delivery attempt for an invitation ended. `skipped` means the channel did not apply. */
export type SessionInviteStatus = 'sent' | 'failed' | 'skipped';

/**
 * One person invited to a timed session. An Orbit user (`profile_id` set) is reached on Slack; an
 * external address can only be reached through the Outlook meeting invite, so it is always sent.
 */
export interface SpaceSessionInvite {
  id: string;
  session_id: string;
  invited_by?: string | null;
  profile_id?: string | null;
  email: string;
  name?: string | null;
  slack_status: SessionInviteStatus;
  outlook_status: SessionInviteStatus;
  slack_error?: string | null;
  outlook_error?: string | null;
  outlook_event_id?: string | null;
  created_at?: string;
  profile?: Profile;
}

/** What one invite attempt did — the stored invitation plus the seat the API managed to book. */
export interface SessionInviteOutcome extends SpaceSessionInvite {
  /** `away` means the invitee had leave or remote work that day, so no seat applies. */
  seat?: 'booked' | 'already' | 'full' | 'away' | 'none' | 'failed';
  /** Why the seat was not booked, when the API knows. */
  seat_error?: string;
}

/** One seat held by one person in one space on one date. */
export interface SpaceBooking {
  id: string;
  space_id: string;
  session_id?: string | null;
  profile_id: string;
  booking_date: string;
  /** The chair taken, when the person picked one on the floor plan. */
  seat_id?: string | null;
  note?: string | null;
  created_by?: string | null;
  created_at?: string;
  profile?: Profile;
  space?: Space;
  session?: SpaceSession;
  seat?: SpaceSeat;
}

export interface CatalogModule {
  id: string;
  name: string;
  sort_order: number;
  active: boolean;
  created_at?: string;
}

export interface CatalogItem {
  id: string;
  module_id: string;
  name: string;
  default_unit_price: number;
  unit_label: string;
  default_frequency: 'monthly' | 'quarterly' | 'annual' | 'one_time';
  active: boolean;
  pricing_kind?: 'unit' | 'man_hours';
  role?: string | null;
  seniority?: 'junior' | 'mid' | 'senior' | null;
  created_at?: string;
}

export interface ContractLine {
  id: string;
  contract_id: string;
  catalog_item_id?: string | null;
  group_id?: string | null;
  name: string;
  unit_price: number;
  quantity: number;
  unit_label: string;
  frequency: 'monthly' | 'quarterly' | 'annual' | 'one_time';
  note?: string | null;
  monthly_quantities?: { [period: string]: number } | null;
  apply_discount?: boolean;
  min_monthly_charge?: number | null;
  /** When this line is invoiced: 'start_of_period' (advance), 'end_of_period' (arrears) or null to inherit the contract's timing. */
  invoice_timing?: 'start_of_period' | 'end_of_period' | null;
  /** First month this line charges (YYYY-MM-DD); null = from the contract's own start. */
  starts_on?: string | null;
  /** Last month this line charges (YYYY-MM-DD, inclusive); null = until the contract's own end. */
  ends_on?: string | null;
  line_kind?: 'unit' | 'man_hours';
  role?: string | null;
  seniority?: 'junior' | 'mid' | 'senior' | null;
}

export interface ContractLineGroup {
  id: string;
  contract_id: string;
  name: string;
  min_monthly_charge?: number | null;
  sort_order?: number;
  created_at?: string;
}

export interface ContractTimesheet {
  id: string;
  profile_id: string;
  contract_id: string;
  contract_line_id?: string | null;
  work_date: string; // YYYY-MM-DD
  hours: number; // fractional hours, minutes supported (7.5 = 7h30m)
  note?: string | null;
  created_at?: string;
  updated_at?: string;
  contract?: Contract;
  contract_line?: ContractLine;
  profile?: Profile;
}

// --- Timesheet v2 (§13 of orbit-timesheet-requirements.md) ---
export interface JobRole {
  id: string;
  name: string;
  active: boolean;
  sort_order: number;
  created_at?: string;
}

export interface SeniorityLevel {
  id: string;
  name: string;
  rank: number;
  active: boolean;
  created_at?: string;
}

export interface ProfileRoleHistory {
  id: string;
  profile_id: string;
  job_role_id: string;
  seniority_id: string;
  valid_from: string;
  valid_to?: string | null;
  created_at?: string;
}

export interface RateCard {
  id: string;
  name: string;
  currency: string;
  contract_id?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  is_default: boolean;
  notes?: string | null;
  created_at?: string;
}

export interface RateCardEntry {
  id: string;
  rate_card_id: string;
  job_role_id: string;
  seniority_id: string;
  hourly_rate?: number | null;
  daily_rate?: number | null;
  created_at?: string;
}

export type ProjectStatus = 'planned' | 'in_progress' | 'done' | 'active' | 'on_hold' | 'completed' | 'archived';

/** Friendly labels + badge styling for the delivery lifecycle (legacy values included). */
export const PROJECT_STATUS_META: Record<ProjectStatus, { label: string; badge: string }> = {
  planned: { label: 'Planned', badge: 'bg-slate-100 text-slate-700 border-slate-200' },
  in_progress: { label: 'In Progress', badge: 'bg-blue-50 text-[var(--accent)] border-blue-200' },
  done: { label: 'Done', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  active: { label: 'Active (legacy)', badge: 'bg-blue-50 text-[var(--accent)] border-blue-200' },
  on_hold: { label: 'On Hold', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  completed: { label: 'Completed (legacy)', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  archived: { label: 'Archived', badge: 'bg-slate-100 text-slate-500 border-slate-200' },
};
export interface Project {
  id: string;
  contract_id?: string | null;
  name: string;
  code?: string | null;
  status: ProjectStatus;
  owner_profile_id?: string | null;
  default_billable: boolean;
  budget_hours?: number | null;
  /** Effort budget in days, entered alongside the hours budget. */
  budget_days?: number | null;
  budget_value?: number | null;
  /** Planned window (starts_on/ends_on) and the dates the work really ran. */
  starts_on?: string | null;
  ends_on?: string | null;
  actual_start_on?: string | null;
  actual_end_on?: string | null;
  /** Free-text notes, e.g. the initial CR amount behind an after-commission budget value. */
  notes?: string | null;
  created_at?: string;
  contract?: Contract;
  owner_profile?: Profile;
}

export interface ProjectLink {
  id: string;
  project_id: string;
  title?: string | null;
  url: string;
  /** Icon hint: 'linear' | 'docs' | 'repo' | 'other'. */
  kind?: string | null;
  created_at?: string;
  created_by?: string | null;
}

export interface ProjectDocument {
  id: string;
  project_id: string;
  file_name: string;
  storage_path: string;
  url?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  uploaded_by?: string | null;
  uploaded_at?: string;
}

export type WorkItemKind = 'feature' | 'epic' | 'task' | 'workstream';
export interface WorkItem {
  id: string;
  project_id: string;
  name: string;
  kind: WorkItemKind;
  linear_issue_id?: string | null;
  status: 'open' | 'in_progress' | 'done' | 'blocked';
  budget_hours?: number | null;
  created_at?: string;
}

export interface ProjectAssignment {
  id: string;
  project_id: string;
  profile_id: string;
  job_role_id: string;
  seniority_id: string;
  rate_override?: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
  created_at?: string;
}

export interface ProjectRoleForecast {
  id: string;
  project_id: string;
  job_role_id: string;
  seniority_id: string;
  forecast_hours: number;
  created_at?: string;
  updated_at?: string;
}

export type TimeEntryStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'locked';
export interface TimeEntry {
  id: string;
  profile_id: string;
  work_date: string; // YYYY-MM-DD
  minutes: number;
  project_id: string;
  work_item_id?: string | null;
  note?: string | null;
  billable: boolean;
  status: TimeEntryStatus;
  job_role_id?: string | null;
  seniority_id?: string | null;
  billing_rate?: number | null;
  rate_source?: string | null;
  cost_rate?: number | null;
  currency: string;
  submitted_at?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  locked_at?: string | null;
  invoice_id?: string | null;
  anomaly_flags?: unknown[];
  created_at?: string;
  updated_at?: string;
  project?: Project;
  work_item?: WorkItem;
}

export interface TimesheetPeriod {
  id: string;
  period: string; // YYYY-MM
  status: 'open' | 'closed';
  closed_by?: string | null;
  closed_at?: string | null;
  created_at?: string;
}

export interface ContractSchedule {
  id: string;
  contract_id: string;
  period: string; // Format YYYY-MM
  amount: number;
}

/** What a counterparty document is: an offer we sent, a contract copy, or anything else. */
export type CounterpartyDocumentCategory = 'offer' | 'contract' | 'other';

/** One file in a counterparty's document register, including contract dossier files. */
export interface CounterpartyDocument {
  id: string;
  /** Random reference the client can quote back, e.g. DOC-2026-482917. Empty only for a legacy contract attachment. */
  reference: string;
  counterparty_id: string;
  /** Set for contract copies; null for offers and other documents. */
  contract_id?: string | null;
  category: CounterpartyDocumentCategory;
  title: string;
  document_date?: string | null;
  notes?: string | null;
  /** Original file name. */
  file_name: string;
  /** Bucket the file was stored in: `counterparty-documents` or `contract-documents`. */
  storage_bucket: string;
  /** Supabase Storage object path, or a legacy data:/public URL. */
  storage_path: string;
  file_size?: number | null;
  mime_type?: string | null;
  uploaded_by?: string | null;
  uploaded_at?: string;
  created_at?: string;
}

export type InvoiceDirection = 'outgoing' | 'incoming';
export type InvoiceType = 'invoice' | 'credit_note' | 'proforma' | 'debit_note';
export type InvoiceStatus = 'draft' | 'registered' | 'sent_received' | 'partially_paid' | 'paid' | 'disputed' | 'resolved' | 'cancelled';

export interface InvoiceCategory {
  id: string;
  name: string;
  description?: string | null;
  is_default: boolean;
  created_at?: string;
}

export interface InvoiceDocument {
  id: string;
  invoice_id: string;
  storage_path: string;
  file_name: string;
  version: number;
  uploaded_by?: string | null;
  uploaded_at?: string;
  url?: string;
}

export interface InvoicePayment {
  id: string;
  invoice_id: string;
  paid_on: string;
  amount: number;
  bank_reference?: string | null;
  note?: string | null;
  created_at?: string;
}

/** Money received/paid without a tax document (intercompany transfers, deposits). */
export interface Receipt {
  id: string;
  counterparty_id: string;
  direction: "incoming" | "outgoing";
  amount: number;
  currency: string;
  fx_rate: number;
  amount_eur: number;
  received_on: string;
  /** Period the money covers — drives the revenue schedule coverage box. */
  period_from?: string | null;
  period_to?: string | null;
  method?: string | null;
  bank_reference?: string | null;
  note?: string | null;
  contract_ids: string[];
  project_ids: string[];
  /** Invoice the money settles, when one was eventually issued. */
  invoice_id?: string | null;
  created_by?: string | null;
  created_at?: string;
  counterparty?: Counterparty;
  invoice?: Invoice;
}

export interface InvoiceAllocation {
  id: string;
  invoice_id: string;
  contract_id: string;
  period: string; // YYYY-MM
  amount: number;
  created_at?: string;
}

export interface InvoiceLink {
  id: string;
  invoice_id: string;
  title: string | null;
  url: string;
  created_at: string;
  created_by?: string;
}

/** One billed item on an invoice: its amount, the months it covers, and the agreement fee or project it bills. */
export interface InvoiceLine {
  id: string;
  description?: string | null;
  /** Net amount in the invoice currency. */
  amount: number;
  period_from?: string | null;
  period_to?: string | null;
  /** Agreements whose own fee the line bills — a line can bill several, with projects alongside. */
  contract_ids?: string[] | null;
  /** Projects (change requests) the line bills. */
  project_ids?: string[] | null;
  /** Optional detail: the contract pricing lines (charge lines) this line bills. */
  charge_line_ids?: string[] | null;
  /** Lines saved before a line could bill several things: one agreement fee, or one project. */
  contract_id?: string | null;
  project_id?: string | null;
}

export interface Invoice {
  id: string;
  direction: InvoiceDirection;
  counterparty_id: string;
  counterparty?: Counterparty;
  contract_id?: string | null;
  /** Every agreement the invoice bills; `contract_id` mirrors the first entry (legacy primary). */
  contract_ids?: string[] | null;
  /** Projects (change requests) the invoice bills, possibly across several agreements. */
  project_ids?: string[] | null;
  /** Line items; when present they say exactly how much of the net goes to which agreement or project. */
  lines?: InvoiceLine[] | null;
  contract?: Contract;
  type: InvoiceType;
  credits_invoice_id?: string | null;
  credits_invoice?: Invoice;
  invoice_number: string;
  mark?: string | null;
  // AADE myDATA QR verification-page URL (myDATA-mirrored invoices only; opens the public
  // ΑΑΔΕ "Επιβεβαίωση Παραστατικού" page — the only document AADE serves for ERP-channel docs).
  qr_url?: string | null;
  internal_ref?: string | null;
  category?: string | null;
  issue_date: string;
  due_date: string;
  period_from?: string | null;
  period_to?: string | null;
  reference_period?: string | null;
  currency: string;
  fx_rate: number;
  net: number;
  vat_amount: number;
  vat_rate: string;
  gross: number;
  gross_eur: number;
  notes?: string | null;
  status: InvoiceStatus;
  missing_document?: boolean;
  links?: InvoiceLink[];
  allocations?: InvoiceAllocation[];
  payments?: InvoicePayment[];
  category_id?: string | null;
  budget_category?: BudgetCategory;
  created_by?: string | null;
  created_via?: 'ui' | 'mcp' | 'api';
  created_at?: string;
  documents?: InvoiceDocument[];
}

export interface BudgetCategory {
  id: string;
  name: string;
  direction: 'expense' | 'income';
  sort_order: number;
  active: boolean;
  created_at?: string;
}

export interface Budget {
  id: string;
  fiscal_year: number;
  status: 'draft' | 'active' | 'archived';
  revision_of?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BudgetLine {
  id: string;
  budget_id: string;
  category_id: string;
  period: string; // YYYY-MM
  amount: number;
  currency: string;
  source_type: 'manual' | 'contract' | 'payroll';
  source_id?: string | null;
  created_at?: string;
}

export interface RecurringCommitment {
  id: string;
  category_id: string;
  name: string;
  amount: number;
  frequency: 'monthly' | 'quarterly' | 'yearly';
  start_date: string;
  end_date?: string | null;
  created_at?: string;
}

// Orbit Invoice MCP Server & AI Operator Types (§2, §4, §5)
export type McpErrorCode = 
  | 'DUPLICATE_INVOICE'
  | 'VALIDATION_ARITHMETIC'
  | 'VALIDATION_DATES'
  | 'UNKNOWN_COUNTERPARTY'
  | 'CONTRACT_MISMATCH'
  | 'ALLOCATION_OUT_OF_RANGE'
  | 'CREDIT_TARGET_INVALID'
  | 'DOCUMENT_TOO_LARGE'
  | 'DOCUMENT_TYPE_INVALID'
  | 'OVERPAYMENT'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'IDEMPOTENT_REPLAY'
  | 'INTERNAL_ERROR';

export interface McpErrorResponse {
  code: McpErrorCode;
  field?: string;
  message: string;
  hint: string;
  existing_record?: any;
}

export interface McpToolCall {
  id: string;
  tool_name: string;
  user_id?: string | null;
  duration_ms: number;
  outcome_code: string;
  idempotency_key?: string | null;
  error_details?: McpErrorResponse | null;
  created_at?: string;
}

