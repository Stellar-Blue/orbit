/**
 * Verification for linking myDATA imports to the draft they were prepared as.
 *
 *   node --import ./scripts/lib/ts-alias-loader.mjs scripts/verify-mydata-draft-match.mjs
 *
 * The database update itself (draft row takes the MARK, number and amounts) is checked against dev.
 */

import { matchImportedToDrafts } from '@/lib/integrations/mydata';

let passed = 0;
let failed = 0;
function assert(condition, name, details = '') {
  if (condition) {
    console.log(`✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`❌ [FAIL] ${name}`);
    if (details) console.error(`          └─ ${details}`);
    failed++;
  }
}

const imported = (overrides = {}) => ({
  mark: '400016010856348', invoice_number: 'Β-18', counterparty_id: 'cp-efos', direction: 'outgoing', type: 'invoice', net: 16416, ...overrides,
});
const draft = (overrides = {}) => ({
  id: 'draft-1', invoice_number: 'EFOS-DRAFT', counterparty_id: 'cp-efos', direction: 'outgoing', type: 'invoice', net: '16416', ...overrides,
});

const single = matchImportedToDrafts([imported()], [draft(), draft({ id: 'other-cp', counterparty_id: 'cp-other' }), draft({ id: 'other-net', net: 16416.01 })]);
assert(single.matches.get('400016010856348')?.id === 'draft-1' && single.ambiguous.length === 0,
  'The one draft of the same counterparty and net to the cent is matched', JSON.stringify([...single.matches]));

const none = matchImportedToDrafts([imported()], [draft({ direction: 'incoming' }), draft({ id: 'credit', type: 'credit_note' })]);
assert(none.matches.size === 0 && none.ambiguous.length === 0, 'A draft of another direction or type is not a match');

const twoDrafts = matchImportedToDrafts([imported()], [draft(), draft({ id: 'draft-2' })]);
assert(twoDrafts.matches.size === 0 && twoDrafts.ambiguous.length === 1, 'Two matching drafts link nothing and are reported');

const twoImports = matchImportedToDrafts([imported(), imported({ mark: '400016010856349', invoice_number: 'Β-19' })], [draft()]);
assert(twoImports.matches.size === 0 && twoImports.ambiguous.length === 2, 'Two imports wanting one draft link nothing and are reported');

console.log('\n================================================================');
console.log(`${passed} passed · ${failed} failed`);
console.log('================================================================');
process.exit(failed === 0 ? 0 : 1);
