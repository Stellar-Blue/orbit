# ISO 9001 QMS vs Orbit: gap analysis and proposals

Sources: the StellarBlue QMS (Εγχειρίδιο, ΓΕΝ.01–ΓΕΝ.11, ΕΠΙΧ.01–ΕΠΙΧ.06, v1.0 of 01.06.2026) and the
"Εφαρμογή 2026" registers, compared with the Orbit schema (`supabase/migrations`) and routes (`src/app`)
on `main` at `f46d329`.

## 1. Where the QMS keeps its records today

| Where | Records |
|---|---|
| Linear, GitHub, Productlane, Sentry | ΕΠΙΧ.03 specs, reviews, releases; ΕΠΙΧ.04 projects, milestones, UAT; ΕΠΙΧ.05 tickets and SLA times; complaints (label "Complaint") |
| Orbit (named in ΓΕΝ.05, ΕΠΙΧ.01, ΕΠΙΧ.06, and as an audit-sampling tool in ΓΕΝ.02) | Offers, contracts, MSA, SLA, DPA, NDA |
| Excel / Word in the SharePoint "ISO 9001" folder | Everything else: review minutes, audit programme and reports, objectives and KPIs, the ΓΕΝ.04 action register, master list of documents, records catalogue, external documents, legislation, training register and competence matrix, training attendance, job descriptions, maintenance log, risk/opportunity registers and action plans, supplier list and evaluation, tender tracker, offer/contract review checklists |
| Microsoft Forms | Customer satisfaction survey (Σ2) |

Linear, GitHub and Productlane already give timestamped history, which is the audit evidence the
procedures rely on. Orbit should not duplicate them. The gap is the third row: about 15 spreadsheets and
forms with no workflow, no reminders, no owner tracking and no links between them.

## 2. What Orbit cannot track today

### 2.1 Records the QMS says live in Orbit, but Orbit does not fully support

| Requirement | Procedure | Orbit today | Gap |
|---|---|---|---|
| Offer with a unique reference number and version numbering | ΕΠΙΧ.01 | `counterparty_documents` has `reference` and `category offer/contract/other`; no version | No offer versioning, no link from offer version to the signed contract |
| Offer Review Checklist, approved by Διοίκηση before sending | ΕΠΙΧ.01, ΕΠΙΧ.02 | Nothing | No checklist, no approval record (who, when) |
| Contract Review Checklist before signing, including later requirement changes | ΕΠΙΧ.01 | Nothing | Same |
| MSA, SLA, DPA, NDA kept per customer | ΕΠΙΧ.01, ΕΠΙΧ.06 | `category` only allows offer, contract, other; `contract_documents.doc_type` is free | Cannot tell which customers lack a signed DPA, which ΕΠΙΧ.06 requires for every customer |
| Retention: contract duration + 5 years | ΓΕΝ.05, ΕΠΙΧ.01 | Documents can be deleted at any time | No retention date and no delete lock |
| Contract notice and renewal alerts | (contract control) | `/api/cron/alerts` is a stub that returns success and checks nothing | Notice deadlines are computed (`notice_deadline`) but nobody is told |
| End of contract: data export within 30 days, deletion within 60 days, written confirmation (5 years) | ΕΠΙΧ.06 | Nothing | No deadlines and no evidence record |

### 2.2 People records (ΓΕΝ.06) — partly covered

Orbit covers: employee master data, `employee_contracts`, `employee_documents` (degrees, certifications,
with review status and `expires_on`), `job_roles` and `profile_role_history`, ERGANI fields.

Missing:
- Job descriptions (Ε.ΓΕΝ.06-01): responsibilities, required and desired qualifications, reporting lines,
  approval and update dates, and the employee's acknowledgement. Orbit has role names only.
- Training register (Ε.ΓΕΝ.06-02): planned vs held trainings, internal/external, material.
- Training attendance (Ε.ΓΕΝ.06-03): today a signed Word sheet per session.
- Effectiveness evaluation: «Πολύ Καλά / Καλά / Μέτρια»; «Μέτρια» means one more month of training and a
  re-rating. Nothing tracks the follow-up.
- Competence matrix (Πίνακας Επάρκειας): employee × responsibility. Also the measure for the ΓΕΝ.09 risk
  "dependence on key people" (two people per critical module).
- Annual awareness: policy, objectives, culture and ethics at onboarding and at least yearly. No
  acknowledgement record.
- Onboarding/offboarding checklist: confidentiality clause signed, Entra ID account, ERGANI E3, job
  description handed over; on exit, all access removed the same day (ΓΕΝ.06, ΕΠΙΧ.06). Orbit has
  `end_date` and `status departed` but no checklist or evidence.
- `employee_documents.doc_type` has no value for CV or signed confidentiality agreement, which ΓΕΝ.06
  lists for the personnel file (Α.ΓΕΝ.06-01).
- Expiring certifications: `expires_on` is stored but no alert runs.

### 2.3 Suppliers (ΓΕΝ.11) — partly covered

Orbit has `counterparties` (clients and suppliers), supplier contracts (`contracts.direction = cost`) and a
tiering score (`counterparty_tiers`). The tiering engine scores commercial value; it is not the ISO
evaluation.

Missing:
- Criticality (Κρίσιμος / Λοιπός), "processes customer data" (Ναι/Όχι) and the reason for criticality.
- Evaluation per period: chosen criteria, weights 0.1–1 summing to 1, scores 10–100, weighted total, band
  (< 50 possible removal, 50–60 corrective action needed, 60–70 average, 70–85 good, > 85 excellent), and
  "any single criterion < 50 = removal candidate".
- Next evaluation date (critical suppliers yearly) and an approved / rejected supplier list with the reason
  and the Διοίκηση decision.
- Subprocessor list for DPAs (ΕΠΙΧ.06: Azure, M365, Productlane, Linear) — it can come from the same flag.

### 2.4 Not tracked anywhere in Orbit

| Process | Records | What a system must do |
|---|---|---|
| ΓΕΝ.04 Nonconformities, complaints, corrective actions, improvement proposals | Ε.ΓΕΝ.04-01 | Register with type, source, standard, detected by, owner, cause, action, deadline, completion and evidence, effectiveness evaluator and result; three decisions for proposals (accepted, rejected, deferred with re-review date); link to Linear issue (`ENG-1234`) and Productlane request; overdue reminders. Every other process feeds into this one. |
| ΓΕΝ.09 Risks and opportunities | Ε.ΓΕΝ.09-01/02/03 | Register; score = severity × likelihood (opportunity: benefit × feasibility), bands 1–4 / 5–12 / 13–25; action plan required for high; owner, deadline, review dates (yearly and on significant change) |
| ΓΕΝ.03 Objectives and KPIs | Ε.ΓΕΝ.03-01 | Objectives per period, formula, target, owner, frequency (Σ1 quarterly, Σ2 yearly, Σ3 monthly, Σ4 quarterly), measured values, analysis text; missing the target twice in a row creates a nonconformity |
| ΓΕΝ.02 Internal audits | Ε.ΓΕΝ.02-01/02 | Yearly programme covering every process, approved by Διοίκηση; auditor must not audit own work; notify 3 weeks before; at least 20 days before the review; findings graded major / minor / observation, each nonconformity into ΓΕΝ.04; auditee sign-off; re-check |
| ΓΕΝ.01 Management review | Ε.ΓΕΝ.01-01 | At least yearly; inputs gathered 1 week before from KPIs, audits, actions, complaints, P1/P2, suppliers, risks, training, legislation; decisions with owner and deadline that flow into ΓΕΝ.04; signed by attendees, approved by Διοίκηση |
| ΓΕΝ.05 Document control | Ε.ΓΕΝ.05-01…04 | Master list (code, title, version, date, change description, approval), records catalogue (retention, owner, system), external documents and legislation with validity dates; obsolete versions marked |
| ΓΕΝ.07 Customer satisfaction | MS Forms results | Yearly survey per active customer plus after each go-live; score 1–5 mean (Σ2); any 1–2 answer, NPS 0–6 or a complaint means the account owner calls back within 10 working days and a ΓΕΝ.04 record with source "Ικανοποίηση πελάτη" |
| ΓΕΝ.08 Equipment and facilities | Ε.ΓΕΝ.08-01 | Equipment list (laptops, office), maintenance plan and frequency (air conditioning yearly), fault log, replaced parts, supporting invoices; licence and subscription expiry |
| ΓΕΝ.10 External communication | Α.ΓΕΝ.10-01 | Log of external queries, Διοίκηση-approved replies, certification-body contacts |
| ΕΠΙΧ.02 Tenders | Tender tracker | Buyer, subject, deadline, conditions, go/no-go decision, bid owner, approval, submission proof, outcome and reason; weekly report to Διοίκηση |
| ΕΠΙΧ.06 Data protection | Restore-test log, data incidents (5 years) | Yearly restore test with result; data incident log with the 48-hour customer-notification deadline |

### 2.5 Cross-cutting gaps

- Roles: Orbit has only `employee` and `admin`. The QMS needs at least ΥΔΠ (quality manager), Διοίκηση
  (approver), account owner and evaluator. Approvals ("approved by Διοίκηση") cannot be recorded against a
  role today.
- Audit trail: `audit_log` triggers cover salaries, payments, contracts, leave, employee and counterparty
  documents, but not invoices, counterparties, remote days or timesheets. Deleting a profile sets
  `actor_profile_id` to null, so the record loses who did it.
- Retention vs deletion: `admin_delete_profile` hard-deletes a person, while ΓΕΝ.06 keeps the personnel
  file "for as long as the law requires".
- No reminder engine: the `alerts` and `rollover` crons are stubs. Every ISO deadline (reviews, audits,
  evaluations, expiry, overdue actions) needs one.

## 3. Proposed features, in order

Order by audit value per effort. Each new register reuses Orbit's patterns: Supabase table with RLS and
`audit_trigger_func`, AG Grid list with Excel export, Slack DM reminders through `integration_outbox`,
dates on the company calendar.

### Phase 1 — the hub and the existing Orbit records

1. **Quality actions register (ΓΕΝ.04).** One table replacing Ε.ΓΕΝ.04-01, keeping its columns and its
   LISTS sheet values as enums. Fields for Linear and Productlane references so bugs and complaints are
   linked, not copied. Status: open → action planned → implemented → effectiveness verified → closed
   (or reopened). Overdue Slack reminders to the owner; repeated delay escalates to Διοίκηση. Every later
   feature (audits, review, KPIs, risks, surveys, suppliers) creates records here.
2. **Contract compliance pack (ΕΠΙΧ.01, ΕΠΙΧ.06).**
   - Document types MSA, SLA, DPA, NDA, technical offer, financial offer; version number on offers.
   - Offer Review and Contract Review checklists as forms on the offer/contract, with the approver and
     timestamp (this is the Διοίκηση approval evidence).
   - Warning on any active client without a signed DPA.
   - Implement the `alerts` cron: notice deadlines, contract ends, missing DPA.
   - `retain_until` = contract end + 5 years; block deletion before it.
   - End-of-contract checklist: export sent (≤ 30 days), data deleted (≤ 60 days), confirmation file.
3. **Supplier evaluation (ΓΕΝ.11)** on top of `counterparties`: criticality, processes-customer-data flag,
   yearly evaluation with weighted criteria and bands, approved/rejected list, next-evaluation reminder,
   "score < 60" creates a ΓΕΝ.04 record. The same flag gives the DPA subprocessor list.

### Phase 2 — people (extends existing HR)

4. **Job descriptions** on `job_roles` (responsibilities, qualifications, reporting lines, versions) with
   employee acknowledgement.
5. **Training and competence:** training sessions with in-app attendance confirmation (replaces signed
   Ε.ΓΕΝ.06-03), effectiveness rating with the one-month follow-up for «Μέτρια», competence matrix per
   role and person, annual policy/awareness acknowledgement (also covers ΓΕΝ.10 policy communication).
6. **Onboarding/offboarding checklists** with evidence; offboarding "access removed" due the same day.
   Add `cv` and `confidentiality_agreement` document types; daily expiry alerts for certifications.

### Phase 3 — management system cycle

7. **Risks and opportunities register (ΓΕΝ.09)** with computed scores and bands, action plans as ΓΕΝ.04
   records, review reminders.
8. **Objectives and KPIs (ΓΕΝ.03):** per-period targets and manual entry of measured values first; the
   "two misses in a row" rule raises a ΓΕΝ.04 record automatically. Pulling Σ1/Σ3/Σ4 from Linear,
   Productlane and GitHub is a later step.
9. **Internal audit programme and reports (ΓΕΝ.02):** yearly plan per process, auditor-independence check,
   findings into ΓΕΝ.04, auditee sign-off.
10. **Management review (ΓΕΝ.01):** a review record that pre-fills its input pack from items 1–9 (open
    actions, KPI results, supplier bands, risk status, audit findings, training) and turns decisions into
    ΓΕΝ.04 records. Saves the most manual work of the whole cycle.
11. **ISO annual calendar:** generated deadlines on the company calendar with Slack reminders — risk review
    and KPI recalculation, audit notice 3 weeks ahead, audit ≥ 20 days before the review, training needs
    2 weeks before, inputs 1 week before, satisfaction survey, supplier evaluations.

### Phase 4 — smaller registers

12. **Document register (ΓΕΝ.05):** master list, records catalogue, external documents and legislation as
    metadata with links to SharePoint (files stay in SharePoint). Review-date reminders.
13. **Customer satisfaction (ΓΕΝ.07):** survey round per active client, import of Forms results, low-score
    and NPS triggers with the 10-working-day follow-up, Σ2 written to item 8.
14. **Equipment and licences (ΓΕΝ.08):** assets assigned to employees (feeds offboarding), maintenance and
    fault log, licence renewal dates.
15. **Data-protection logs (ΕΠΙΧ.06):** yearly restore test, data-incident log with the 48-hour timer.
16. **Tender tracker (ΕΠΙΧ.02):** only if Attio cannot hold it; see open questions.

### Platform fixes worth doing alongside

- Add a `quality_manager` role (or approval permissions) so approvals carry a role.
- Extend `audit_log` triggers to invoices and counterparties; keep the actor name when a profile is deleted.
- Replace hard profile deletion with anonymisation after the legal retention period.

## 4. Deliberately left in other tools

ΕΠΙΧ.03 (spec → review → QA → release), ΕΠΙΧ.04 (project milestones, UAT, acceptance) and ΕΠΙΧ.05
(tickets, SLA clocks, outage notices) stay in Linear, GitHub and Productlane, which already keep the
history auditors sample. Orbit only needs links to them: the Linear project on the contract, the
software version per customer, and the Linear/Productlane IDs on ΓΕΝ.04 records.

## 5. Open questions

- Is Orbit meant to become the QMS system of record, or stay a contracts/HR tool with the QMS in
  SharePoint? This decides whether Phases 3–4 are worth building.
- Tenders: Attio (already the CRM) or Orbit?
- Should KPI values be entered by hand, or pulled from Linear, Productlane and GitHub APIs (new
  integrations)?
- Who may approve as Διοίκηση in the app: both founders, or named people only?
