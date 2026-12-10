/**
 * FreedomCRM — Google Apps Script Backend
 * Deploy as Web App: Execute as "Me", Access: "Anyone"
 * Then paste the Web App URL into index.html CONFIG.APPS_SCRIPT_URL
 */

// ══════════════════════════════════════════════════════════════════
// CONFIGURATION — 3 state sheet IDs
// ══════════════════════════════════════════════════════════════════
// The three that already exist. Anything else is created on first upload and
// recorded in Script Properties — 50 empty spreadsheets would mean 50
// openById calls on every stats run, which does not fit in the execution
// limit. States nobody has uploaded to simply do not exist yet.
// Set the instant the script body begins running. Comparing this with the
// time doGet is entered separates our top-level cost from container startup.
const BOOT_T0 = Date.now();

// Production's first three spreadsheets, from before the registry existed.
const SHEET_SEED_PROD = {
  AZ: '16XtlVoT_4XxtPzfH9THF0f9eWnpN4-g6LSJ7Jkeqdic',
  VA: '1Rofg1YZwb1l7RN2pZ9_LbBoP28_zOLeakYGJqSqaFoc',
  OH: '1Z8qf3oprwWpek3LdDCEJnEjOs2OE1eJdJc2mqsVoB4M'
};

// Set ENV_LABEL to STAGING in the staging project's Script Properties. It is
// the only difference between the two projects — this file stays identical.
function envLabel_() {
  return String(PropertiesService.getScriptProperties()
    .getProperty('ENV_LABEL') || '').trim();
}

// Spreadsheet names carry the label so Drive and the tab bar say which world
// you are in. Production leaves ENV_LABEL unset and its names never change.
function envPrefix_() {
  const l = envLabel_();
  return l ? '[' + l + '] ' : '';
}

// Critically, a labelled project inherits none of production's spreadsheets.
// Without this, staging would skip creating AZ/VA/OH — ensureStateSheet_ sees
// them already registered — and read and write the live lead books instead.
// Staging keeps its whole registry in Script Properties.
function seedRegistry_() {
  return envLabel_() ? {} : SHEET_SEED_PROD;
}

function stateRegistry_() {
  let extra = {};
  try {
    extra = JSON.parse(PropertiesService.getScriptProperties().getProperty('STATE_SHEETS') || '{}');
  } catch (e) {}
  return Object.assign({}, seedRegistry_(), extra);
}

// Read on first use, not at script load. Every execution parses this file,
// so anything at the top level is paid by every request — including the ping
// whose whole purpose is to be cheap. Cached per execution.
let _sheets = null;
function sheets_() {
  if (!_sheets) _sheets = stateRegistry_();
  return _sheets;
}

const US_STATES = {
  AL:'Alabama', AK:'Alaska', AZ:'Arizona', AR:'Arkansas', CA:'California',
  CO:'Colorado', CT:'Connecticut', DE:'Delaware', DC:'District of Columbia',
  FL:'Florida', GA:'Georgia', HI:'Hawaii', ID:'Idaho', IL:'Illinois',
  IN:'Indiana', IA:'Iowa', KS:'Kansas', KY:'Kentucky', LA:'Louisiana',
  ME:'Maine', MD:'Maryland', MA:'Massachusetts', MI:'Michigan', MN:'Minnesota',
  MS:'Mississippi', MO:'Missouri', MT:'Montana', NE:'Nebraska', NV:'Nevada',
  NH:'New Hampshire', NJ:'New Jersey', NM:'New Mexico', NY:'New York',
  NC:'North Carolina', ND:'North Dakota', OH:'Ohio', OK:'Oklahoma', OR:'Oregon',
  PA:'Pennsylvania', RI:'Rhode Island', SC:'South Carolina', SD:'South Dakota',
  TN:'Tennessee', TX:'Texas', UT:'Utah', VT:'Vermont', VA:'Virginia',
  WA:'Washington', WV:'West Virginia', WI:'Wisconsin', WY:'Wyoming'
};

// Creates a state's spreadsheet the first time leads arrive for it.
function ensureStateSheet_(code) {
  code = String(code || '').toUpperCase();
  if (!US_STATES[code]) return '';
  if (sheets_()[code]) return sheets_()[code];

  const lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (e) { return ''; }
  try {
    // Re-read: another request may have created it while we waited.
    const fresh = stateRegistry_();
    if (fresh[code]) { sheets_()[code] = fresh[code]; return fresh[code]; }

    const ss = SpreadsheetApp.create(
      envPrefix_() + 'FreedomCRM Leads — ' + US_STATES[code] + ' (' + code + ')');
    setupTabs(ss, code);

    const reg = {};
    const seeded = seedRegistry_();
    Object.keys(fresh).forEach(function(k) { if (!seeded[k]) reg[k] = fresh[k]; });
    reg[code] = ss.getId();
    PropertiesService.getScriptProperties().setProperty('STATE_SHEETS', JSON.stringify(reg));
    sheets_()[code] = ss.getId();
    return ss.getId();
  } finally {
    lock.releaseLock();
  }
}

// Row count per state, kept in Script Properties. Opening a spreadsheet
// costs about a second; with every state created that is a minute per stats
// run. Counts only change on upload, so they are cheap to keep accurate.
function stateCounts_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('STATE_ROWS');
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

function bumpStateCount_(code, delta) {
  const counts = stateCounts_() || {};
  counts[code] = Math.max(0, (counts[code] || 0) + delta);
  PropertiesService.getScriptProperties().setProperty('STATE_ROWS', JSON.stringify(counts));
}

// States worth opening. Without counts yet, every registered state — being
// slow is survivable, silently skipping a state with leads in it is not.
function activeStates_() {
  const counts = stateCounts_();
  const all = Object.keys(sheets_());
  if (!counts) return all;
  return all.filter(function(code) { return (counts[code] || 0) > 0; });
}

// Recount from the sheets themselves. Run after creating states in bulk, or
// any time the counts look wrong.
function recountStates() {
  const counts = {};
  Object.keys(sheets_()).forEach(function(code) {
    try {
      const sh = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
      counts[code] = sh ? Math.max(0, sh.getLastRow() - 1) : 0;
    } catch (e) { counts[code] = 0; }
  });
  PropertiesService.getScriptProperties().setProperty('STATE_ROWS', JSON.stringify(counts));
  const withLeads = Object.keys(counts).filter(function(k) { return counts[k] > 0; });
  const msg = 'Counted ' + Object.keys(counts).length + ' states. With leads: ' +
              withLeads.map(function(k) { return k + '(' + counts[k] + ')'; }).join(', ');
  Logger.log(msg);
  return msg;
}

// Creates every remaining state up front. Safe because the hot loops skip
// states with no rows — without that this would put a minute of spreadsheet
// opens into every stats call.
function createAllStateSheets() {
  if (envLabel_()) {
    const msg = envLabel_() + ' does not need 51 spreadsheets cluttering Drive.' +
                '\nRun createTestStateSheets() instead — Ohio and Arizona only.';
    Logger.log(msg);
    return msg;
  }
  const made = [];
  Object.keys(US_STATES).forEach(function(code) {
    if (sheets_()[code]) return;
    const id = ensureStateSheet_(code);
    if (id) made.push(code);
    Utilities.sleep(200);   // Drive dislikes 48 creations back to back
  });
  recountStates();
  const msg = made.length
    ? 'Created ' + made.length + ' state sheets: ' + made.join(', ')
    : 'Every state already had a sheet.';
  Logger.log(msg);
  return msg;
}

// Run this first in any project you are unsure about. Getting ENV_LABEL wrong
// is silent — staging without it reads the live lead books — so this says out
// loud which world the editor you are sitting in belongs to.
function whereAmI() {
  const props = PropertiesService.getScriptProperties();
  const label = envLabel_();
  const reg   = stateRegistry_();
  const auth  = props.getProperty('AUTH_SHEET_ID');

  const lines = [
    label ? '=== ' + label + ' ===' : '=== PRODUCTION ===',
    'Code version: ' + CODE_VERSION +
      '   (compare against what ping reports — if they differ, the deployment' +
      ' was never given a new version)',
    label
      ? 'ENV_LABEL is set. New spreadsheets are named "' + envPrefix_() + '…".'
      : 'ENV_LABEL is NOT set. This project owns the real agents\' leads.',
    '',
    'States registered: ' + (Object.keys(reg).length
      ? Object.keys(reg).sort().join(', ') : 'none yet'),
    'Auth spreadsheet:  ' + (auth || 'none yet — run setupAuth()')
  ];

  // The failure worth catching: a labelled project holding production's ids.
  const inherited = Object.keys(reg).filter(function(c) {
    return SHEET_SEED_PROD[c] && reg[c] === SHEET_SEED_PROD[c];
  });
  if (label && inherited.length) {
    lines.push('',
      '*** STOP — this project points at PRODUCTION sheets for ' +
      inherited.join(', ') + '.',
      '*** ENV_LABEL was set after those states were registered.',
      '*** Delete this project and its spreadsheets and start again.');
  }
  if (auth) {
    try {
      lines.push('Auth sheet name:   ' + SpreadsheetApp.openById(auth).getName());
    } catch (e) { lines.push('Auth sheet:        unreadable (' + e.message + ')'); }
  }

  const msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}

// Testing needs two states, not fifty-one: one to work in and a second to prove
// the picker, the mixed-file split and the wrong-state correction still behave.
const TEST_STATES = ['OH', 'AZ'];

function createTestStateSheets() {
  if (!envLabel_()) {
    const msg = 'Refusing: ENV_LABEL is not set, so this is production.' +
                '\nSet ENV_LABEL to STAGING in Script Properties first.';
    Logger.log(msg);
    return msg;
  }
  const made = [];
  TEST_STATES.forEach(function(code) {
    if (sheets_()[code]) return;
    if (ensureStateSheet_(code)) made.push(code);
    Utilities.sleep(200);
  });
  recountStates();
  const msg = made.length
    ? 'Created: ' + made.join(', ') + ' (named "' + envPrefix_() + 'FreedomCRM Leads — …")'
    : 'Ohio and Arizona already exist.';
  Logger.log(msg);
  return msg;
}

// States with leads this user can actually dial. Cached briefly: the picker
// is hit on every sign-in and this reads every registered spreadsheet.
function listStates_(me) {
  const cache = CacheService.getScriptCache();
  const key = 'states_' + (me ? me.id : 'anon') + '_' + statesVersion_();
  const hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }

  const states = [];
  activeStates_().forEach(function(code) {
    let available = 0, total = 0;
    try {
      const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
      const lr = sheet ? sheet.getLastRow() : 0;
      if (lr >= 2) {
        const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
        data.forEach(function(row) {
          if (!canSee_(row, me)) return;
          total++;
          const st = String(row[ix_('Status')] || '').toLowerCase();
          if (DIALABLE.indexOf(st) === -1) return;
          // A lead this user already holds still counts for them. Excluding
          // every locked row made a state disappear from the picker of the one
          // agent working it — reserve a stack, refresh, and your own leads
          // become unreachable.
          const lockedBy = String(row[ix_('Locked By')] || '');
          if (lockedBy && !lockOwnerIsMe_(lockedBy, me)) return;
          available++;
        });
      }
    } catch (e) { return; }
    states.push({ code: code, name: US_STATES[code] || code, available: available, total: total });
  });

  states.sort(function(a, b) { return b.available - a.available || a.name.localeCompare(b.name); });
  const out = { states: states, all: US_STATES };
  // Short: a release by one agent makes leads available to everyone else, and
  // nobody should stare at a stale picker waiting for it to catch up.
  cache.put(key, JSON.stringify(out), 30);
  return out;
}

// Cached counts are per user, but the thing they count is shared: unsharing a
// batch changes what someone else can see, and their cache key is not one this
// request could name. So the version forms part of every key and bumping it
// retires all of them at once.
function statesVersion_() {
  try {
    const c = CacheService.getScriptCache();
    let v = c.get('states_ver');
    if (!v) { v = String(Date.now()); c.put('states_ver', v, 21600); }
    return v;
  } catch (e) { return '0'; }
}

function invalidateStates_(me) {
  try { CacheService.getScriptCache().put('states_ver', String(Date.now()), 21600); } catch (e) {}
}
const BATCH_SIZE = 5;
const LOCK_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours
const CALLBACK_RESURRECT_MS = 24 * 60 * 60 * 1000; // 24 hours
const REVIEW_THRESHOLD = 30; // attempts before flagging for review
const TZ = 'America/Los_Angeles'; // Pacific Time

// ══════════════════════════════════════════════════════════════════
// LEAD SCHEMA — one Leads tab per state, rows never move.
//
// Disposition sets Status in place, so a lead keeps its Lead ID for life.
// That is what makes ?lead_id= addressable and gives Trellus something
// stable to write back against. The old design moved rows between six
// tabs, which meant a lead's identity was its row number — and row numbers
// shift under you the moment anything else is dispositioned.
//
// Column order is deliberate: choosing a dial batch only needs the HOT
// block, so the hot path reads 16 columns instead of 58.
//
// Names are kept from the old schema wherever the meaning survived.
// rowToObj derives front-end field names from these strings, so renaming
// a column silently renames a field the UI reads.
// ══════════════════════════════════════════════════════════════════

// Everything needed to filter, reserve and prioritise a batch.
const LEAD_HOT = [
  'Lead ID', 'Status', 'Owner ID', 'Visibility', 'Shared With',
  'Locked By', 'Locked At', 'Last Activity At', 'Call Open At',
  'Attempts', 'Last Call Start', 'Callback Hold Until',
  'Name', 'Phone', 'State', 'Date Added'
];

// Shown on the lead card.
const LEAD_WARM = [
  'Email', 'Address', 'City', 'Lead Type', 'Beneficiary', 'Hobby', 'Age', 'DOB'
];

// Provenance and disposition detail — read only when something needs it.
const LEAD_COLD = [
  'Lead Source', 'Batch ID', 'Uploaded By', 'Batch Status',
  'Status Reason', 'Status At', 'Status By',
  'Last Call Agent', 'Last Call End', 'Last Call Duration',
  'Callback Date', 'Callback Time', 'Scheduled By', 'Scheduled Date',
  'DCID Reason', 'DCID Date', 'DCID Agent',
  'DCID Review', 'DCID Reviewed By', 'DCID Reviewed At',
  'Monthly Premium', 'AP Amount', 'Carrier',
  'First Draft Date', 'Recurring Draft Date',
  'Reason for Policy', 'Sale Notes', 'Sold Date', 'Sold Agent', 'Follow Up At',
  'Wrong Number Date', 'Wrong Number Agent',
  'Archived At', 'Archived By',
  // Stored split because that is how lead vendors export. 'Name' above stays
  // the composed display value, written whenever these are, so every reader
  // that already asks for Name keeps working.
  'First Name', 'Last Name', 'Zip',
  // Provenance for a donated batch. Uploaded By stays the original agent, so
  // without these the receiving manager cannot tell a donation from anything
  // else that landed in their pool.
  'Donated By', 'Donated At',
  // Appended, never inserted. Existing sheets already hold Donated By and
  // Donated At at fixed positions, and putting anything before them would
  // shift every value in those columns by one without a word.
  //
  // Holds whatever a vendor sent that has no column of its own, as JSON. Lead
  // files differ by source and always will; a column per field would mean a
  // schema change for every new vendor, and until that change happened the
  // data would simply be dropped. This keeps the tail instead.
  'Extra Data',
  // The ERS appointment is where referrals come from, so it is tracked on the
  // sale that produced it rather than as a second lead. Appended after Extra
  // Data for the same reason Extra Data was appended after Donated At.
  'ERS At', 'ERS Status', 'ERS By', 'ERS Notes', 'Referral Count',
  // On a referral lead: the Lead ID of the sale it came from. This is the only
  // link between a policy and the leads it generated.
  'Referred By'
];

const LEAD_COLS = LEAD_HOT.concat(LEAD_WARM).concat(LEAD_COLD);
const HOT_LEN   = LEAD_HOT.length;

// 1-based column lookup for getRange.
const COL = (function() {
  const m = {};
  LEAD_COLS.forEach(function(n, i) { m[n] = i + 1; });
  return m;
})();
// 0-based, for indexing a row array.
function ix_(name) { return COL[name] - 1; }

// Rows carry these instead of moving between tabs.
const STATUS = {
  NEW:      'new',
  SOLD:     'sold',
  DCID:     'dcid',
  WRONG:    'wrong',
  CALLBACK: 'callback',
  REVIEW:   'review',
  ARCHIVED: 'archived',
  REMOVED:  'removed'      // batch pulled back — reversible, never deleted
};

// Statuses that put a lead back in the dialable pool.
const DIALABLE = [STATUS.NEW, ''];

const VISIBILITY = { POOL: 'pool', EXCLUSIVE: 'exclusive' };

const ERS = { BOOKED: 'booked', DONE: 'done', NO_SHOW: 'no_show' };

// Reservation: 15 minutes idle releases a lead, but an open call holds it —
// with a ceiling, so a crash mid-call cannot freeze 150 leads indefinitely.
const RESERVE_SIZE         = 150;
const IDLE_RELEASE_MS      = 15 * 60 * 1000;
const OPEN_CALL_CEILING_MS = 2 * 60 * 60 * 1000;
const CALLBACK_HOLD_MS     = 72 * 60 * 60 * 1000;  // booking agent keeps it this long
// Somebody dialled this lead minutes ago. Even once their lock lapses, handing
// it straight to a second agent means the prospect is called twice by the same
// agency inside a quarter of an hour.
// Bumped whenever Code.gs changes in a way worth confirming reached production.
// Pasting into the editor and cutting a new deployment version are two separate
// steps, and doing the first without the second leaves the web app serving old
// code while the editor runs new code — which has quietly happened here more
// than once. ping reports this so the question is answerable from outside.
const CODE_VERSION         = '2026-12-10.repeat-passes';

const REDIAL_COOLDOWN_MS   = 15 * 60 * 1000;

// How long before the same person is called again on the SAME day.
//
// Once every lead in a state has had one attempt, the queue comes round and
// starts again — a second pass catches people who were out at lunch and home
// by five. The fifteen-minute cooldown exists so two agents do not collide on
// one lead; it is far too short to be the gap between deliberate attempts at
// the same prospect.
//
// An hour. That is Kepler's call and allows a lot of passes across a working
// day — the thing holding total attempts down is the state running out of
// untouched leads first, not this gap. A few states cap how often one number
// may be called in a day, so this is the number to change if that applies.
const SAME_DAY_REDIAL_MS   = 1 * 60 * 60 * 1000;
// A stack nobody has actually dialled or dispositioned in this long goes back,
// however alive the browser looks. The heartbeat is meant to protect an agent
// between calls, not to hold 150 leads because a tab is open on a spare
// monitor. Measured from the real work on the rows themselves.
const WORK_CEILING_MS      = 60 * 60 * 1000;

/**
 * Requests that mean an agent is actually working a stack.
 *
 * Deliberately not every authenticated call. The callbacks panel reloads itself
 * every two minutes whether or not anybody is looking at the tab, and counting
 * that as presence meant a stack was held for as long as the browser stayed
 * open — overnight, over a weekend. A background timer is not a person.
 *
 * heartbeat is on the list because the client only sends it from a visible tab
 * with a stack loaded, which is what it was built to mean.
 */
const WORK_ACTIONS_ = ['getLeads', 'heartbeat', 'callStarted', 'next', 'sold',
                       'dcid', 'wrong', 'callback', 'leadById', 'updateLead',
                       'search', 'returnToPool', 'trellusActivity'];

// Actions that happen many times a call and say nothing a human would read.
// They still count as work; they just do not earn a row in the activity sheet.
const QUIET_ACTIONS_ = ['trellusActivity', 'heartbeat', 'trellusOwned'];

/**
 * Records that an agent is alive, right now.
 *
 * Called on every authenticated request, so anything counts as working —
 * loading a lead, dispositioning, the heartbeat poll, a Trellus webhook. The
 * stack then survives on the agent being *present* rather than on one specific
 * poll continuing to fire from a tab that may be sitting behind a dialer.
 *
 * Cache rather than the sheet: this runs on every request, and a write per
 * request would cost more than the protection is worth. If the cache evicts,
 * the sheet timestamps still govern, so this only ever adds safety.
 */
function touchSeen_(id) {
  if (!id) return;
  try {
    CacheService.getScriptCache().put('seen_' + id, String(Date.now()), 21600);
  } catch (e) {}
}

function seenRecently_(owner) {
  if (!owner) return false;
  try {
    const v = CacheService.getScriptCache().get('seen_' + String(owner));
    return !!v && (Date.now() - Number(v)) < IDLE_RELEASE_MS;
  } catch (e) { return false; }
}
const SOLD_FOLLOWUP_DAYS   = 3;

const SEED_LEAD_SOURCES = ['$1 Bang Bang', '$1 Goat', 'DashlyPro', 'ERS Referral'];

// Dummy test leads (same 10 across all 3 states)
const DUMMY_LEADS = [
  ['John Anderson', '17757204202', 'john.a@test.com', '123 Test St', 'Phoenix', 'AZ', 'FE', 'Sarah Anderson', 'Fishing', 68, '05/12/1957'],
  ['Mary Baker', '16027895141', 'mary.b@test.com', '456 Elm Ave', 'Tucson', 'AZ', 'FE', 'Bob Baker', 'Gardening', 71, '08/24/1954'],
  ['Robert Chen', '17757204202', 'r.chen@test.com', '789 Oak Ln', 'Mesa', 'AZ', 'FE', 'Lily Chen', 'Golf', 65, '02/03/1960'],
  ['Linda Davis', '16027895141', 'linda.d@test.com', '321 Pine Rd', 'Scottsdale', 'AZ', 'FE', 'Mike Davis', 'Reading', 74, '11/15/1951'],
  ['James Evans', '17757204202', 'j.evans@test.com', '654 Maple Dr', 'Chandler', 'AZ', 'FE', 'Karen Evans', 'Woodworking', 69, '07/09/1956'],
  ['Patricia Foster', '16027895141', 'pat.f@test.com', '987 Cedar Ct', 'Gilbert', 'AZ', 'FE', 'Dan Foster', 'Cooking', 72, '01/22/1953'],
  ['Michael Green', '17757204202', 'm.green@test.com', '246 Birch St', 'Tempe', 'AZ', 'FE', 'Susan Green', 'Cycling', 66, '09/30/1959'],
  ['Barbara Harris', '16027895141', 'b.harris@test.com', '135 Walnut Ave', 'Peoria', 'AZ', 'FE', 'Tom Harris', 'Sewing', 78, '04/18/1947'],
  ['William Irving', '17757204202', 'w.irving@test.com', '864 Aspen Way', 'Glendale', 'AZ', 'FE', 'Jane Irving', 'Music', 63, '12/07/1962'],
  ['Nancy Jackson', '16027895141', 'n.jackson@test.com', '579 Willow Ln', 'Surprise', 'AZ', 'FE', 'Paul Jackson', 'Painting', 75, '06/14/1950']
];

// ══════════════════════════════════════════════════════════════════
// INITIAL SETUP — RUN ONCE from Apps Script editor
// ══════════════════════════════════════════════════════════════════
// Test data, in the new schema. Safe to re-run: it appends.
// Test data, in the new schema. Scoped to the three original states — with
// every state created, looping all of them would scatter dummy leads across
// 51 sheets. Safe to re-run: it appends.
function seedDummyLeads() {
  // Production carries real agents' leads now. Fake rows in the live pool
  // would be dialled by someone within the hour.
  if (!envLabel_()) {
    const msg = 'Refusing: ENV_LABEL is not set, so this is production.';
    Logger.log(msg);
    return msg;
  }
  // Whatever states this project actually has — not production's three.
  Object.keys(sheets_()).forEach(function(state) {
    const ss = SpreadsheetApp.openById(sheets_()[state]);
    const sheet = ss.getSheetByName('Leads') || setupTabs(ss, state);
    const rows = DUMMY_LEADS.map(function(d, n) {
      const row = new Array(LEAD_COLS.length).fill('');
      ['Name','Phone','Email','Address','City','State','Lead Type','Beneficiary','Hobby','Age','DOB']
        .forEach(function(name, i) { row[COL[name] - 1] = d[i]; });
      row[ix_('State')]      = state;
      row[ix_('Lead ID')]    = state + '-' + ('000000' + (n + 1)).slice(-6);
      row[ix_('Status')]     = STATUS.NEW;
      row[ix_('Visibility')] = VISIBILITY.POOL;
      row[ix_('Date Added')] = stamp_();
      row[ix_('Lead Source')] = SEED_LEAD_SOURCES[0];
      return row;
    });
    const at = sheet.getLastRow() + 1;
    sheet.getRange(at, COL['Phone'], rows.length, 1).setNumberFormat('@');
    sheet.getRange(at, 1, rows.length, LEAD_COLS.length).setValues(rows);
  });
  const msg = 'Seeded ' + DUMMY_LEADS.length + ' leads into: ' +
              Object.keys(sheets_()).join(', ');
  Logger.log(msg);
  return msg;
}

function initSetup() {
  Object.keys(sheets_()).forEach(state => {
    const ss = SpreadsheetApp.openById(sheets_()[state]);
    setupTabs(ss, state);
  });
  Logger.log('Setup complete for all 3 state sheets.');
}

function setupTabs(ss, stateCode) {
  // One tab. Dispositions set Status in place, so there is nowhere to move to.
  let sheet = ss.getSheetByName('Leads');
  if (!sheet) sheet = ss.insertSheet('Leads');

  sheet.getRange(1, 1, 1, LEAD_COLS.length)
       .setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#e8f0fe');
  sheet.setFrozenRows(1);
  // Phone and the date-ish columns must not be re-parsed by Sheets.
  sheet.getRange(2, COL['Phone'], sheet.getMaxRows() - 1, 1).setNumberFormat('@');
  sheet.getRange(2, COL['Callback Date'], sheet.getMaxRows() - 1, 2).setNumberFormat('@');

  const junk = ss.getSheetByName('Sheet1');
  if (junk && ss.getSheets().length > 1) ss.deleteSheet(junk);
  return sheet;
}

// ══════════════════════════════════════════════════════════════════
// doGet — API entry for GET requests
// ══════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════
// AUTH — Google Sign-In, sessions, allowlist, activity log
//
// The page cannot be trusted: it is static, public, and anyone can call this
// endpoint directly. So identity is never taken from a parameter — it is proven
// by a Google-signed token, then carried in a session token this script signs.
// ══════════════════════════════════════════════════════════════════

const GOOGLE_CLIENT_ID = '416228276690-41m3pskc2ga2he06jvgusp23j1fvaepk.apps.googleusercontent.com';
const SESSION_HOURS    = 12;
const AGENTS_SHEET     = 'Agents';
const ACTIVITY_SHEET   = 'ActivityLog';
const SEED_ADMIN       = 'kepler.benefic.ins@gmail.com';
// Auth data is not per-state, so it gets its own spreadsheet — kept out of the
// lead books entirely. setupAuth() creates it once and records the id here.
function authSS_() {
  const id = PropertiesService.getScriptProperties().getProperty('AUTH_SHEET_ID');
  if (!id) throw new Error('Auth spreadsheet missing — run setupAuth() once from the editor.');
  return SpreadsheetApp.openById(id);
}

// Run once from the editor: creates the sheets, seeds the admin, mints the secret.
function setupAuth() {
  const props = PropertiesService.getScriptProperties();

  // Create the auth spreadsheet on first run only; re-running is safe.
  let id = props.getProperty('AUTH_SHEET_ID');
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    ss = SpreadsheetApp.create(envPrefix_() + 'FreedomCRM \u2014 Auth & Activity');
    id = ss.getId();
    props.setProperty('AUTH_SHEET_ID', id);
    const first = ss.getSheets()[0];
    if (first && first.getName() === 'Sheet1') first.setName(AGENTS_SHEET);
  }

  let agents = ss.getSheetByName(AGENTS_SHEET);
  if (!agents) agents = ss.insertSheet(AGENTS_SHEET);
  if (agents.getLastRow() === 0) {
    agents.appendRow(['Email', 'Display Name', 'Role', 'Status', 'Last Login']);
    agents.setFrozenRows(1);
  }
  const emails = agents.getLastRow() > 1
    ? agents.getRange(2, 1, agents.getLastRow() - 1, 1).getValues().map(function(r) {
        return String(r[0]).trim().toLowerCase();
      })
    : [];
  if (emails.indexOf(SEED_ADMIN) === -1) {
    agents.appendRow([SEED_ADMIN, 'Kepler Wolsey', 'admin', 'active', '']);
  }

  let log = ss.getSheetByName(ACTIVITY_SHEET);
  if (!log) {
    log = ss.insertSheet(ACTIVITY_SHEET);
    log.appendRow(['Timestamp', 'Email', 'Name', 'Role', 'Action', 'Detail', 'State']);
    log.setFrozenRows(1);
  }

  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }

  const msg = 'Auth ready.\nAdmin seeded: ' + SEED_ADMIN + '\nSpreadsheet: ' + ss.getUrl();
  Logger.log(msg);
  return msg;
}

function sessionSecret_() {
  const v = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
  if (!v) throw new Error('SESSION_SECRET missing — run setupAuth() once from the editor.');
  return v;
}

/**
 * Identifies a caller from a Google ACCESS token, for server-to-server requests
 * from another Apps Script project (Appointment Autopilot).
 *
 * Not the same path as sign-in: that verifies an ID token minted for this app's
 * client. An access token has no audience to check, so the real gate is the last
 * line — the email has to belong to an active user here. A valid Google token
 * from a stranger identifies them correctly and then gets nothing.
 *
 * The token travels in the body because Apps Script never exposes request
 * headers to doPost.
 */
function verifyAccessToken_(token) {
  if (!token) return null;
  const res = UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) return null;
  let info;
  try { info = JSON.parse(res.getContentText()); } catch (e) { return null; }
  if (!info.email || String(info.email_verified) !== 'true') return null;
  const u = userByEmail_(info.email);
  return (u && u.status !== 'paused') ? u : null;
}

// Google signs the ID token; we verify it and, critically, that it was minted
// for THIS app. Without the aud check any valid Google token would be accepted.
function verifyGoogleToken_(idToken) {
  if (!idToken) return null;
  const res = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;

  let info;
  try { info = JSON.parse(res.getContentText()); } catch (e) { return null; }

  if (info.aud !== GOOGLE_CLIENT_ID) return null;
  if (String(info.email_verified) !== 'true') return null;
  if (Number(info.exp) * 1000 < Date.now()) return null;
  if (!info.email) return null;

  return { email: String(info.email).trim().toLowerCase(), name: info.name || info.email };
}

function findAgent_(email) {
  const u = userByEmail_(email);
  if (u) return { row: u.row, email: u.email, name: u.name, role: u.role,
                  status: u.status, id: u.id, path: u.path };
  return findAgentLegacy_(email);
}

function findAgentLegacy_(email) {
  const sh = authSS_().getSheetByName(AGENTS_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toLowerCase() === email) {
      return {
        row: i + 2,
        email: email,
        name: String(rows[i][1] || '').trim(),
        role: String(rows[i][2] || 'agent').trim().toLowerCase(),
        status: String(rows[i][3] || 'active').trim().toLowerCase()
      };
    }
  }
  return null;
}

function signSession_(payload) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(payload));
  const sig  = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(body, sessionSecret_()));
  return body + '.' + sig;
}

/**
 * Records why a session was refused.
 *
 * There are five ways to fail here and the caller only ever saw "null", so
 * "agents are getting kicked out" could not be told apart from "their token
 * expired" without guessing. Written to a tab, because the agent it happens to
 * is not the person who can read a log.
 */
function noteAuthFail_(reason, token, email) {
  try {
    const ss = authSS_();
    let sh = ss.getSheetByName('AuthFailures');
    if (!sh) {
      sh = ss.insertSheet('AuthFailures');
      sh.appendRow(['At', 'Reason', 'Email', 'Token length', 'Token head']);
      sh.setFrozenRows(1);
    }
    sh.appendRow([Utilities.formatDate(new Date(), TZ, 'MM/dd/yyyy HH:mm:ss'),
                  reason, email || '', String(token || '').length,
                  String(token || '').slice(0, 24)]);
  } catch (e) { /* never break a request to record why it broke */ }
}

function verifySession_(token) {
  if (!token || token.indexOf('.') === -1) {
    // The commonest by far, and the least alarming: no token was sent at all.
    // Logged separately so it cannot be mistaken for a rejected one.
    noteAuthFail_(token ? 'malformed token' : 'no token sent', token, '');
    return null;
  }
  const parts = token.split('.');
  const expected = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(parts[0], sessionSecret_()));
  if (parts[1] !== expected) {
    noteAuthFail_('signature mismatch', token, '');
    return null;
  }

  let payload;
  try {
    payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (e) {
    noteAuthFail_('payload unreadable', token, '');
    return null;
  }
  if (!payload || !payload.e) {
    noteAuthFail_('payload has no email', token, '');
    return null;
  }
  if (Number(payload.x) < Date.now()) {
    noteAuthFail_('expired ' + Math.round((Date.now() - Number(payload.x)) / 60000) +
                  ' min ago', token, payload.e);
    return null;
  }

  // Re-read the sheet so disabling an agent takes effect immediately rather
  // than whenever their token happens to expire.
  const agent = findAgent_(payload.e);
  if (!agent) {
    noteAuthFail_('findAgent_ returned nothing', token, payload.e);
    return null;
  }
  if (agent.status !== 'active') {
    noteAuthFail_('status is ' + agent.status, token, payload.e);
    return null;
  }

  // The id has to be here. Reservations key on it now, and without it the
  // heartbeat reported nothing held, dispositions were refused as lead_released
  // and sign-out released nothing — all while the rows were correctly locked.
  const rec = userByEmail_(agent.email);
  return {
    email: agent.email,
    name: agent.name || payload.n,
    role: agent.role,
    id: (rec && rec.id) || ''
  };
}


// ══════════════════════════════════════════════════════════════════
// USERS — hierarchy, permissions
//
// Every user carries a materialised path: their chain from the root, e.g.
// U001>U007>U042. One column answers all three questions we need:
//   downline?      target.path starts with actor.path
//   my downline    filter paths starting with mine
//   which leads?   owner_id appears in my own path (admin sits at the root of
//                  every path, so house leads reach everyone with no special case)
// ══════════════════════════════════════════════════════════════════

const USERS_SHEET = 'Users';
const USER_COLS   = ['User ID', 'Email', 'Display Name', 'Role', 'Parent ID', 'Path', 'Status', 'Last Login'];

function usersSheet_() {
  const ss = authSS_();
  let sh = ss.getSheetByName(USERS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USERS_SHEET);
    sh.appendRow(USER_COLS);
    sh.setFrozenRows(1);
  }
  return sh;
}

// Read once per execution, not once per lookup.
//
// userByEmail_ has fifty call sites and every one of them re-read this sheet.
// A single request read it three or more times — verifySession_ alone does it
// twice — and six handlers answer `auth_required` purely because the read came
// back empty for them. So one flaky read threw an agent out of a live call and
// handed their stack back to the pool, with nothing wrong with their token.
//
// Cleared by every write below, or a promotion would not take effect until the
// container recycled.
let _users = null;
function usersDirty_() { _users = null; }

function usersAll_() {
  if (_users) return _users;
  const sh = usersSheet_();
  if (sh.getLastRow() < 2) return [];
  _users = sh.getRange(2, 1, sh.getLastRow() - 1, USER_COLS.length).getValues().map(function(r, i) {
    return {
      row: i + 2,
      id: String(r[0]).trim(),
      email: String(r[1]).trim().toLowerCase(),
      name: String(r[2]).trim(),
      role: String(r[3] || 'agent').trim().toLowerCase(),
      parentId: String(r[4] || '').trim(),
      path: String(r[5] || '').trim(),
      status: String(r[6] || 'active').trim().toLowerCase(),
      lastLogin: r[7]
    };
  });
  return _users;
}

function userByEmail_(email) {
  const e = String(email || '').trim().toLowerCase();
  const all = usersAll_();
  for (let i = 0; i < all.length; i++) if (all[i].email === e) return all[i];
  return null;
}

function userById_(id) {
  const all = usersAll_();
  for (let i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  return null;
}

function nextUserId_() {
  const all = usersAll_();
  let max = 0;
  all.forEach(function(u) {
    const n = parseInt(String(u.id).replace(/^U/, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return 'U' + String(max + 1).padStart(3, '0');
}

// ── Permission primitives ────────────────────────────────────────────────────
// A path prefix must end on a separator, or U001>U0071 would look like a child
// of U001>U007.
function pathStartsWith_(childPath, ancestorPath) {
  if (!childPath || !ancestorPath) return false;
  return childPath === ancestorPath || childPath.indexOf(ancestorPath + '>') === 0;
}

function isInDownline_(actor, target) {
  return !!(actor && target) && actor.id !== target.id && pathStartsWith_(target.path, actor.path);
}

function canManage_(actor, target) {
  if (!actor || !target) return false;
  if (actor.role === 'admin') return actor.id !== target.id;   // admin manages all but itself
  return isInDownline_(actor, target);
}

function downlineOf_(actor, includeSelf) {
  return usersAll_().filter(function(u) {
    if (!pathStartsWith_(u.path, actor.path)) return false;
    return includeSelf ? true : u.id !== actor.id;
  });
}

// ── Mutations ────────────────────────────────────────────────────────────────
function createUser_(actor, opts) {
  const email = String(opts.email || '').trim().toLowerCase();
  const name  = String(opts.name || '').trim();
  const role  = String(opts.role || 'agent').trim().toLowerCase();
  if (!email || email.indexOf('@') === -1) return { error: 'A valid email is required.' };
  if (!name) return { error: 'A display name is required.' };
  if (['manager', 'agent'].indexOf(role) === -1) return { error: 'Role must be manager or agent.' };
  if (userByEmail_(email)) return { error: 'That email already has an account.' };

  // Default to reporting to whoever is creating them.
  const parent = opts.parentId ? userById_(opts.parentId) : actor;
  if (!parent) return { error: 'That manager does not exist.' };
  if (parent.id !== actor.id && !canManage_(actor, parent)) {
    return { error: 'You can only add people under yourself or your downline.' };
  }
  if (parent.role === 'agent') return { error: 'Agents cannot have people reporting to them.' };

  const id = nextUserId_();
  usersSheet_().appendRow([id, email, name, role, parent.id, parent.path + '>' + id, 'active', '']);
  usersDirty_();
  logActivity_(actor, 'createUser', role + ' ' + email + ' under ' + parent.email, '');
  return { ok: true, id: id };
}

// Moving a manager moves everyone beneath them, so the whole subtree is
// rewritten in one pass rather than row by row.
function reassignUser_(actor, userId, newParentId) {
  const target = userById_(userId);
  const parent = userById_(newParentId);
  if (!target || !parent) return { error: 'User not found.' };
  if (!canManage_(actor, target)) return { error: 'That person is not in your downline.' };
  if (parent.id !== actor.id && !canManage_(actor, parent)) {
    return { error: 'That manager is not in your downline.' };
  }
  if (parent.role === 'agent') return { error: 'Agents cannot have people reporting to them.' };
  if (target.id === parent.id || pathStartsWith_(parent.path, target.path)) {
    return { error: 'That would put someone inside their own downline.' };
  }

  const sh = usersSheet_();
  const oldPath = target.path;
  const newPath = parent.path + '>' + target.id;
  usersAll_().forEach(function(u) {
    if (!pathStartsWith_(u.path, oldPath)) return;
    sh.getRange(u.row, 6).setValue(newPath + u.path.slice(oldPath.length));
  });
  sh.getRange(target.row, 5).setValue(parent.id);
  usersDirty_();                    // paths and parent just moved
  logActivity_(actor, 'reassignUser', target.email + ' -> ' + parent.email, '');
  return { ok: true };
}

// Disabling a manager rolls their reports up to that manager's own parent, so
// nobody is orphaned under a disabled account.
function disableUser_(actor, userId) {
  const target = userById_(userId);
  if (!target) return { error: 'User not found.' };
  if (!canManage_(actor, target)) return { error: 'That person is not in your downline.' };
  if (target.role === 'admin') return { error: 'The admin account cannot be disabled.' };

  const grandparent = userById_(target.parentId);
  if (grandparent) {
    usersAll_().forEach(function(u) {
      if (u.parentId === target.id) reassignUser_(actor, u.id, grandparent.id);
    });
  }
  usersSheet_().getRange(userById_(userId).row, 7).setValue('disabled');
  usersDirty_();
  logActivity_(actor, 'disableUser', target.email, '');
  return { ok: true };
}

// Promote an agent to manager. Position in the tree is unchanged — they simply
// gain the ability to have reports.
function promoteUser_(actor, userId) {
  const target = userById_(userId);
  if (!target) return { error: 'User not found.' };
  if (!canManage_(actor, target)) return { error: 'That person is not in your downline.' };
  if (target.role !== 'agent') return { error: 'Only agents can be promoted.' };
  usersSheet_().getRange(target.row, 4).setValue('manager');
  usersDirty_();
  logActivity_(actor, 'promoteUser', target.email, '');
  return { ok: true };
}

// Demote and revoke both restructure: an agent cannot have reports, and a
// revoked account should not have a live downline hanging off it.
function demoteUser_(actor, userId) {
  if (actor.role !== 'admin') return { error: 'Only the admin can demote.' };
  const target = userById_(userId);
  if (!target) return { error: 'User not found.' };
  if (target.role !== 'manager') return { error: 'That account is not a manager.' };
  rollUpReports_(actor, target);
  usersSheet_().getRange(userById_(userId).row, 4).setValue('agent');
  usersDirty_();
  logActivity_(actor, 'demoteUser', target.email, '');
  return { ok: true };
}

function revokeUser_(actor, userId) {
  if (actor.role !== 'admin') return { error: 'Only the admin can revoke access.' };
  const target = userById_(userId);
  if (!target) return { error: 'User not found.' };
  if (target.role === 'admin') return { error: 'The admin account cannot be revoked.' };
  rollUpReports_(actor, target);
  usersSheet_().getRange(userById_(userId).row, 7).setValue('revoked');
  usersDirty_();
  releaseReservations_(target.name);
  logActivity_(actor, 'revokeUser', target.email, '');
  return { ok: true };
}

// Pause leaves the tree alone — it is temporary, and their agents keep working.
function setPaused_(actor, userId, paused) {
  if (actor.role !== 'admin') return { error: 'Only the admin can pause accounts.' };
  const target = userById_(userId);
  if (!target) return { error: 'User not found.' };
  if (target.role === 'admin') return { error: 'The admin account cannot be paused.' };
  usersSheet_().getRange(target.row, 7).setValue(paused ? 'paused' : 'active');
  usersDirty_();
  if (paused) releaseReservations_(target.name);
  logActivity_(actor, paused ? 'pauseUser' : 'resumeUser', target.email, '');
  return { ok: true };
}

function rollUpReports_(actor, target) {
  const grandparent = userById_(target.parentId);
  if (!grandparent) return;
  usersAll_().forEach(function(u) {
    if (u.parentId === target.id) reassignUser_(actor, u.id, grandparent.id);
  });
}

// Locked leads must not sit frozen behind an account that can no longer sign in.
function releaseReservations_(agentName) {
  if (!agentName) return;
  const want = String(agentName).trim().toLowerCase();
  activeStates_().forEach(function(state) {
    const sh = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sh.getLastRow();
    if (lr < 2) return;
    const statusIdx = LEAD_COLS.indexOf('Status') + 1;
    const lockedIdx = LEAD_COLS.indexOf('Locked By') + 1;
    const vals = sh.getRange(2, lockedIdx, lr - 1, 1).getValues();
    vals.forEach(function(r, i) {
      if (String(r[0]).trim().toLowerCase() === want) {
        sh.getRange(i + 2, statusIdx).setValue('');
        sh.getRange(i + 2, lockedIdx).setValue('');
      }
    });
  });
}

// ── One-time migration from the flat Agents sheet ───────────────────────────
function migrateAgentsToUsers() {
  usersDirty_();   // it is about to add rows
  const ss = authSS_();
  const sh = usersSheet_();
  if (sh.getLastRow() > 1) return 'Users already populated — nothing to do.';

  const old = ss.getSheetByName(AGENTS_SHEET);
  const rows = (old && old.getLastRow() > 1)
    ? old.getRange(2, 1, old.getLastRow() - 1, 5).getValues() : [];

  // Admin first so it owns the root of every path.
  let n = 0;
  const adminId = 'U001';
  const adminRow = rows.filter(function(r) { return String(r[0]).trim().toLowerCase() === SEED_ADMIN; })[0];
  sh.appendRow([adminId, SEED_ADMIN, adminRow ? adminRow[1] : 'Kepler Wolsey',
                'admin', '', adminId, 'active', adminRow ? adminRow[4] : '']);
  n++;

  rows.forEach(function(r) {
    const email = String(r[0]).trim().toLowerCase();
    if (!email || email === SEED_ADMIN) return;
    const id = 'U' + String(++n).padStart(3, '0');
    const role = String(r[2] || 'agent').trim().toLowerCase() === 'admin' ? 'manager' : (r[2] || 'agent');
    sh.appendRow([id, email, r[1], String(role).toLowerCase(), adminId,
                  adminId + '>' + id, String(r[3] || 'active').toLowerCase(), r[4]]);
  });

  return 'Migrated ' + n + ' users. Everyone reports to admin — rearrange downlines from the portal.';
}

function actionLogin_(body) {
  const g = verifyGoogleToken_(body && body.idToken);
  if (!g) return { error: 'Google sign-in could not be verified.' };

  const agent = findAgent_(g.email);
  if (!agent)                      return { error: 'That account is not on the agent list.' };
  // Paused and revoked are different situations and deserve different words.
  // Paused is a probation an upline can lift; revoked is not.
  if (agent.status === 'paused') {
    return { error: 'Access restricted due to excessive inactivity. Call your upline to gain access.' };
  }
  if (agent.status !== 'active') {
    return { error: 'This account no longer has access. Contact your admin.' };
  }

  // Stamp Last Login on the Users row. This previously wrote column 5 of the
  // legacy Agents tab using a row index taken from Users — a different sheet
  // and a different column — so it dated an unrelated legacy row and left
  // Users.Last Login permanently blank.
  const u = userByEmail_(g.email);
  if (u) {
    authSS_().getSheetByName(USERS_SHEET)
      .getRange(u.row, USER_COLS.indexOf('Last Login') + 1)
      .setValue(Utilities.formatDate(new Date(), TZ, 'MM/dd/yyyy HH:mm:ss'));
  }

  const name = agent.name || g.name;
  logActivity_({ email: agent.email, name: name, role: agent.role }, 'login', '');

  return {
    token: signSession_({ e: agent.email, n: name, r: agent.role,
                          x: Date.now() + SESSION_HOURS * 3600 * 1000 }),
    email: agent.email, name: name, role: agent.role,
    // Whether to pitch the dialer. Decided here rather than on the client so
    // clearing a browser does not start pitching somebody who already bought.
    trellusUpsell: !hasTrellus_(u)
  };
}

function logActivity_(user, action, detail, stateCode) {
  try {
    const sh = authSS_().getSheetByName(ACTIVITY_SHEET);
    if (!sh) return;
    sh.appendRow([
      Utilities.formatDate(new Date(), TZ, 'MM/dd/yyyy HH:mm:ss'),
      user.email, user.name, user.role, action, detail || '', stateCode || ''
    ]);
  } catch (e) { /* logging must never break a request */ }
}

// ══════════════════════════════════════════════════════════════════
// User management — shared by doGet and doPost
// ══════════════════════════════════════════════════════════════════
// These arrive as POSTs from the team portal, but answering on both verbs
// costs nothing and means a caller can't miss by picking the wrong one.
// Returns null when `action` isn't one of ours, so the caller falls through.
const USER_ACTIONS_ = ['createUser', 'reassignUser', 'disableUser', 'promoteUser',
                       'demoteUser', 'revokeUser', 'pauseUser', 'resumeUser',
                       'changeUserEmail'];

function userAction_(user, action, body) {
  if (USER_ACTIONS_.indexOf(action) === -1) return null;

  const me = userByEmail_(user.email);
  if (!me) return { error: 'No user record.' };
  body = body || {};

  switch (action) {
    case 'createUser':   return createUser_(me, body);
    case 'reassignUser': return reassignUser_(me, body.userId, body.parentId);
    case 'disableUser':  return disableUser_(me, body.userId);
    case 'promoteUser':  return promoteUser_(me, body.userId);
    case 'demoteUser':   return demoteUser_(me, body.userId);
    case 'revokeUser':   return revokeUser_(me, body.userId);
    case 'pauseUser':    return setPaused_(me, body.userId, true);
    case 'resumeUser':   return setPaused_(me, body.userId, false);
    case 'changeUserEmail': return changeUserEmail_(me, body.userId, body.email);
  }
}

function doGet(e) {
  try {
    const action = (e.parameter.action || 'getLeads');

    // Answered before anything else and deliberately empty. Apps Script
    // containers idle out, and a cold start costs 15-25 seconds — the client
    // fires this when the login page loads so the container is awake by the
    // time someone picks an account. It exposes nothing, so it needs no session.
    if (action === 'ping') {
      return jsonOut({
        ok: true,
        version: CODE_VERSION,
        // The client uses this to correct a wrong device clock before deciding
        // whether a call is inside the legal window. Unauthenticated on purpose:
        // it is the same fact as any public NTP server, and the sync has to work
        // before anyone has signed in.
        now: Date.now(),
        bootToHandlerMs: Date.now() - BOOT_T0,   // all of our top-level code
        note: 'registry is lazy; this request never reads Script Properties'
      });
    }

    const user = verifySession_(e.parameter.s);
    if (user && user.id && WORK_ACTIONS_.indexOf(action) !== -1) touchSeen_(user.id);
    if (!user) return jsonOut({ error: 'auth_required' });

    const isAdmin = user.role === 'admin';
    // Managers see the same screen, scoped to their branch; agents get nothing.
    if ((action === 'adminStats' || action === 'adminLocks') &&
        user.role !== 'admin' && user.role !== 'manager') {
      return jsonOut({ error: 'not_permitted' });
    }

    const ua = userAction_(user, action, e.parameter);
    if (ua) return jsonOut(ua);

    let result;
    switch (action) {
      // The agent is whoever the token says, never e.parameter.agent.
      case 'statLeads':   result = statLeads(userByEmail_(user.email), e.parameter.range,
                                               e.parameter.metric, e.parameter.agent); break;
      case 'leadById':    result = leadById_(userByEmail_(user.email), e.parameter.leadId); break;
      case 'getSold':     result = getSold(userByEmail_(user.email), e.parameter.range); break;
      case 'getLeads':    result = getLeads(e.parameter.state, user.name, userByEmail_(user.email), e.parameter.size);
                          logActivity_(user, 'getLeads', '', e.parameter.state); break;
      case 'search':      result = search(e.parameter.q, userByEmail_(user.email)); break;
      case 'myCallbacks': result = myCallbacks(user.name, userByEmail_(user.email)); break;
      case 'leaderboard': result = leaderboard(e.parameter.range); break;
      case 'adminStats': {
        const me = userByEmail_(user.email);
        result = adminStats(e.parameter.range, scopeNamesFor_(me)); break;
      }
      case 'adminLocks': {
        const me = userByEmail_(user.email);
        result = adminLocks(scopeNamesFor_(me)); break;
      }
      case 'listSources': result = listSources_(userByEmail_(user.email)); break;
      case 'listStates':  result = listStates_(userByEmail_(user.email)); break;
      case 'heartbeat':   result = heartbeat_(userByEmail_(user.email) || user, e.parameter.state); break;
      case 'myBatches':   result = myBatches_(userByEmail_(user.email)); break;
      case 'dcidQueue':   result = dcidQueue_(userByEmail_(user.email)); break;
      case 'adminSales':  result = adminSales(userByEmail_(user.email), e.parameter.range); break;
      case 'roster':      result = rosterFor_(userByEmail_(user.email)); break;
      case 'donationInfo':result = donationInfo_(userByEmail_(user.email)); break;
      case 'myTeam': {
        const me = userByEmail_(user.email);
        if (!me) { result = { error: 'No user record.' }; break; }
        result = {
          me: { id: me.id, email: me.email, name: me.name, role: me.role },
          // Managers get their branch; admin's path is the root, so this is everyone.
          users: downlineOf_(me, true).map(function(u) {
            return { id: u.id, email: u.email, name: u.name, role: u.role,
                     parentId: u.parentId, depth: u.path.split('>').length - 1,
                     status: u.status, lastLogin: u.lastLogin };
          })
        };
        break;
      }
      default: result = { error: 'unknown action: ' + action };
    }
    return jsonOut(result);
  } catch (err) {
    return jsonOut({ error: err.message, stack: err.stack });
  }
}

// ══════════════════════════════════════════════════════════════════
// doPost — API entry for POST requests (mutations)
// ══════════════════════════════════════════════════════════════════
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const action = body.action;

    // Chicken and egg: this is how you get a session in the first place.
    if (action === 'login') return jsonOut(actionLogin_(body));

    // The Worker authenticates with a shared secret, not a user session, so this
    // is handled before session verification rather than inside the switch.
    if (action === 'trellusEvent') return jsonOut(actionTrellusEvent(body));

    const user = verifySession_(body.s);
    if (user && user.id && WORK_ACTIONS_.indexOf(action) !== -1) touchSeen_(user.id);
    if (!user) return jsonOut({ error: 'auth_required' });
    body.agent = user.name;          // ignore whatever the client claimed
    body.agentId = user.id;          // locks key on this; the name is display
    // Any POST here can change what is dialable, so the caller's cached
    // picker counts are dropped rather than left to expire.
    invalidateStates_(userByEmail_(user.email));
    // Trellus posts a start and an end for every dial, and more than one at a
    // time when a rep is parallel dialling. Logging each would double the
    // activity sheet and spend a row write on something that is already
    // recorded properly by the completion webhook.
    if (QUIET_ACTIONS_.indexOf(action) === -1) {
      logActivity_(user, action, body.rowIndex ? ('row ' + body.rowIndex) : '', body.state);
    }

    const ua = userAction_(user, action, body);
    if (ua) return jsonOut(ua);

    let result;
    switch (action) {
      case 'uploadLeads':    result = uploadLeads_(userByEmail_(user.email), body); break;
      case 'existingLeads':  result = existingLeads_(userByEmail_(user.email), body); break;
      case 'addSource':      result = addSource_(userByEmail_(user.email), body.name); break;
      case 'decideSource':   result = decideSource_(userByEmail_(user.email), body.name, body.decision, body.rename); break;
      case 'setBatchStatus': result = setBatchStatus_(userByEmail_(user.email), body.batchId, body.state, !!body.active); break;
      case 'setBatchVisibility': result = setBatchVisibility_(userByEmail_(user.email), body); break;
      case 'shareBatch':     result = shareBatch_(userByEmail_(user.email), body); break;
      case 'donateBatch':    result = donateBatch_(userByEmail_(user.email), body); break;
      case 'updateLead':     result = updateLead_(userByEmail_(user.email), body); break;
      case 'reviewDcid':     result = reviewDcid_(userByEmail_(user.email), body); break;
      case 'donateLead':     result = donateLead_(userByEmail_(user.email), body); break;
      case 'shareLead':      result = shareLead_(userByEmail_(user.email), body); break;
      case 'next': result = actionNext(body); break;
      case 'dcid': result = actionDCID(body); break;
      // Read-only surface for Appointment Autopilot. Authenticated by the
      // caller's own Google token and scoped by the same visibility rules the
      // UI uses, so an agent can only pull batches they can already see.
      case 'apiBatches': {
        const who = verifyAccessToken_(body.token);
        result = who ? { batches: myBatches_(who) } : { error: 'auth_required' };
        break;
      }
      // Autopilot booked an appointment. Mirror it here so the lead leaves the
      // dialable pool, shows in that agent's callbacks, and is held for them.
      case 'apiBookCallback': {
        const who = verifyAccessToken_(body.token);
        result = who ? apiBookCallback_(who, body) : { error: 'auth_required' };
        break;
      }
      case 'apiBatchLeads': {
        const who = verifyAccessToken_(body.token);
        result = who ? apiBatchLeads_(who, String(body.batchId || ''))
                     : { error: 'auth_required' };
        break;
      }
      case 'leadById':    result = leadById_(userByEmail_(user.email), body.leadId || e.parameter.leadId); break;
      case 'callStarted': result = actionCallStarted(userByEmail_(user.email), body); break;
      case 'trellusActivity': result = actionTrellusActivity(userByEmail_(user.email), body); break;
      case 'completeSale': result = actionCompleteSale(userByEmail_(user.email), body); break;
      case 'outsideSale': result = actionAddOutsideSale(userByEmail_(user.email), body); break;
      case 'trellusOwned': result = actionTrellusOwned(userByEmail_(user.email), body); break;
      case 'sold': result = actionSold(body); break;
      case 'bookErs': result = actionBookErs(userByEmail_(user.email), body); break;
      case 'completeErs': result = actionCompleteErs(userByEmail_(user.email), body); break;
      case 'wrong': result = actionWrong(body); break;
      case 'callback': result = actionCallback(body); break;
      case 'releaseAll': result = actionReleaseAll(body); break;
      case 'forceRelease': result = actionForceRelease(userByEmail_(user.email), body); break;
      case 'returnToPool': result = actionReturnToPool(body); break;
      default: result = { error: 'unknown action: ' + action };
    }
    return jsonOut(result);
  } catch (err) {
    return jsonOut({ error: err.message, stack: err.stack });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ══════════════════════════════════════════════════════════════════
// GET LEADS — fetch batch, lock rows, cleanup stale locks, resurrect callbacks
// ══════════════════════════════════════════════════════════════════
function getLeads(stateCode, agent, me, size) {
  if (!sheets_()[stateCode]) return { error: 'invalid state' };
  const ss = SpreadsheetApp.openById(sheets_()[stateCode]);
  const sheet = ss.getSheetByName('Leads');
  // A full stack, not a handful. Locked By/At, Last Activity At and Call Open
  // At are columns 6-9, so the whole block is read and written once — at this
  // size, setting cells one at a time would be 600 calls and time out.
  const want = Number(size) || RESERVE_SIZE;
  const LOCK_COL = COL['Locked By'], LOCK_W = 4;

  // One agent at a time, or two can reserve the same row.
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { error: 'busy, try again' }; }

  try {
    releaseStale_(sheet);

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { leads: [], state: stateCode };

    const data = sheet.getRange(2, 1, lastRow - 1, LEAD_COLS.length).getValues();
    const now = Date.now();
    const todayStart = getRangeCutoff('today').getTime();

    const iStatus = ix_('Status'), iLockBy = ix_('Locked By');
    const iAtt = ix_('Attempts'), iStart = ix_('Last Call Start');
    const iHold = ix_('Callback Hold Until'), iCbAgent = ix_('Scheduled By');
    const iDonBy = ix_('Donated By');

    // Leads this agent already holds come back to them. Treating their own
    // locks as unavailable meant a refresh reserved a second stack on top of
    // the first, and the leads they were part-way through vanished.
    const mine = [];
    const avail = [];
    data.forEach(function(row, i) {
      const st = String(row[iStatus] || '').toLowerCase();
      if (DIALABLE.indexOf(st) === -1) return;
      if (!canSee_(row, me)) return;                  // not mine to dial

      // Donating puts the lead in the upline's pool, and the upline's id is in
      // the donor's own path — so canSee_ hands it straight back. Giving a
      // lead away has to mean you stop being offered it.
      if (String(row[iDonBy] || '') === String(agent || '')) return;

      // Called very recently by somebody. Their lock may have lapsed while they
      // were still on the phone — Trellus writes nothing to the row until the
      // call completes — so this is the last guard against two agents dialling
      // the same prospect minutes apart.
      const lastCall = parseStamp_(row[iStart]);
      if (lastCall && !lockOwnerIsMe_(row[iLockBy], me)) {
        // Two different waits. The short one stops two agents landing on the
        // same lead minutes apart. The long one is the gap between deliberate
        // attempts at someone already called today.
        const gap = (lastCall >= todayStart) ? SAME_DAY_REDIAL_MS : REDIAL_COOLDOWN_MS;
        if (now - lastCall < gap) return;
      }

      const lockedBy = String(row[iLockBy] || '');
      if (lockedBy) {
        if (lockOwnerIsMe_(lockedBy, me)) {
          mine.push({ rowIndex: i + 2, row: row,
                      attempts: Number(row[iAtt]) || 0,
                      last: parseStamp_(row[iStart]) });
        }
        return;                                       // held, by them or someone else
      }

      // A callback stays with the agent who booked it until the hold expires.
      const hold = parseStamp_(row[iHold]);
      if (hold && now < hold && String(row[iCbAgent] || '') !== String(agent || '')) return;

      const lastAt = parseStamp_(row[iStart]);
      avail.push({
        rowIndex: i + 2, row: row,
        attempts: Number(row[iAtt]) || 0,
        last: lastAt,
        // Lifetime attempts buried anything ever dialled behind everything
        // never dialled, permanently — a lead called once last month sorted
        // below one called twice yesterday. What matters to today's queue is
        // whether this person has heard from us today.
        today: !!lastAt && lastAt >= todayStart
      });
    });

    // Never-dialled first, then longest since the last attempt. Within the
    // never-dialled group the order is random: they all tie on both keys, so a
    // plain sort falls back to sheet order and every agent is handed the same
    // top rows, queueing them behind each other's locks. It also means the
    // oldest rows are dialled to death while newer ones are never reached.
    avail.forEach(function(item) { item.shuffle = Math.random(); });
    // Everyone in the state gets a first attempt before anyone gets a second.
    // Once that is exhausted the queue comes round again, longest wait first,
    // so the second pass follows the order the first one went out in.
    avail.sort(function(a, b) {
      if (a.today !== b.today) return a.today ? 1 : -1;   // untouched today wins
      if (!a.today) {
        if (a.attempts !== b.attempts) return a.attempts - b.attempts;
        return a.shuffle - b.shuffle;
      }
      return a.last - b.last;
    });

    // Top the existing stack back up to a full one rather than replacing it.
    // Top up on leads still worth calling, not on everything held.
    //
    // This counted every held lead toward the hundred and fifty, including
    // ones already dialled. A no-answer is not a disposition, so it stays
    // `new` and stays theirs — an agent who worked a stack and asked for
    // another got their own ninety-five dialled leads back plus fifty-five
    // fresh. The dialer had already called the ninety-five and would not
    // queue them, so the stack looked like fifty-five.
    const stillWorth = mine.filter(function(m) {
      return !m.last || (now - m.last) >= SAME_DAY_REDIAL_MS;
    }).length;
    const fresh = avail.slice(0, Math.max(0, want - stillWorth));
    const batch = mine.concat(fresh);
    if (!batch.length) return { leads: [], state: stateCode };

    const nowStr = stamp_();
    const lockId = String((me && me.id) || agent || '');
    const lockRange = sheet.getRange(2, LOCK_COL, lastRow - 1, LOCK_W);
    const lockVals = lockRange.getValues();
    fresh.forEach(function(item) {
      const r = item.rowIndex - 2;
      lockVals[r][0] = lockId;        // Locked By — the id, not the name
      lockVals[r][1] = nowStr;        // Locked At
      lockVals[r][2] = nowStr;        // Last Activity At
    });
    // Held leads keep their original lock time but the idle clock restarts,
    // so a stack cannot expire underneath someone still working it.
    mine.forEach(function(item) { lockVals[item.rowIndex - 2][2] = nowStr; });
    lockRange.setValues(lockVals);
    SpreadsheetApp.flush();
    invalidateStates_(me);

    return {
      state: stateCode,
      leads: batch.map(function(item) {
        return Object.assign({
          rowIndex: item.rowIndex,
          state: stateCode,
          // Only an owner may donate or share, so the card is told rather than
          // guessing from fields it would have to be given anyway.
          ownerIsMe: String(item.row[ix_('Owner ID')] || '') === String(me && me.id || '')
        }, rowToObj(item.row));
      })
    };
  } finally {
    lock.releaseLock();
  }
}

// A reservation dies after IDLE_RELEASE_MS of no activity. An open call holds
// it past that — but only up to OPEN_CALL_CEILING_MS, so a browser that died
// mid-call cannot sit on 150 leads forever.
/**
 * Releases reservations nobody is working.
 *
 * The unit is the STACK, not the row. It used to judge each lead on its own,
 * which broke the moment an agent put the CRM in a background tab — the carrier
 * portal, a quoter, a Zoom. The client heartbeat stops when the tab is hidden,
 * every lead except the one being called goes stale at fifteen minutes, and an
 * agent who was mid-call came back to 149 of their 150 leads handed to someone
 * else. The one they were on survived only because Call Open At covered it.
 *
 * So: the freshest signal anywhere in an owner's stack speaks for all of it, and
 * an owner with a live call keeps everything.
 */
function releaseStale_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const data = sheet.getRange(2, 1, lastRow - 1, LEAD_COLS.length).getValues();
  const now = Date.now();
  const iLockBy = ix_('Locked By'), iAct = ix_('Last Activity At'),
        iOpen = ix_('Call Open At'), iLockAt = ix_('Locked At');

  const iCall = ix_('Last Call Start');
  const freshest = {};   // owner -> the most recent thing we can see them do
  const onCall = {};     // owner -> has a call open right now
  const worked = {};     // owner -> the last time they actually dialled one
  data.forEach(function(row) {
    const owner = String(row[iLockBy] || '');
    if (!owner) return;
    const open = parseStamp_(row[iOpen]);
    if (open && now - open < OPEN_CALL_CEILING_MS) onCall[owner] = true;
    const seen = Math.max(parseStamp_(row[iAct]) || 0,
                          parseStamp_(row[iLockAt]) || 0,
                          open || 0);
    if (seen > (freshest[owner] || 0)) freshest[owner] = seen;
    const did = Math.max(parseStamp_(row[iCall]) || 0, open || 0,
                         parseStamp_(row[iLockAt]) || 0);
    if (did > (worked[owner] || 0)) worked[owner] = did;
  });

  const lockRange = sheet.getRange(2, COL['Locked By'], lastRow - 1, 4);
  const lockVals = lockRange.getValues();
  let freed = 0;

  data.forEach(function(row, i) {
    const owner = String(row[iLockBy] || '');
    if (!owner) return;
    // Read as a list of rules, in order. Each one decides on its own.

    // 1. On a call. Nothing else matters.
    if (onCall[owner]) return;

    // 2. Nothing dialled, dispositioned or reserved in an hour. An open browser
    //    is not work, so this overrides the heartbeat and the idle clock both.
    // Only when we can actually read a last-work time. An unreadable stack is
    // handled by rule 4, which keeps it rather than guessing it is idle.
    const lastWork = worked[owner] || 0;
    if (lastWork && now - lastWork > WORK_CEILING_MS) {
      lockVals[i][0] = ''; lockVals[i][1] = ''; lockVals[i][3] = '';
      row[iLockBy] = '';
      freed++;
      return;
    }

    // 3. They have hit the server doing something real since.
    if (seenRecently_(owner)) return;

    // 4. Something in the stack is fresh.
    //
    // lastWork counts here as well as in rule 2. Last Call Start is written to
    // the sheet on every dial, whereas the whole-stack Last Activity At refresh
    // comes from heartbeat_ — which stops the moment the tab is hidden. That
    // left an agent who was dialling steadily behind a carrier portal resting
    // on rule 3 alone, and rule 3 is a CacheService entry, which may be evicted
    // at any time. One eviction and a working agent lost 150 leads.
    //
    // Taking the later of the two makes the durable signal the primary one and
    // demotes the cache to what it should always have been: an optimisation
    // that saves a read, not the thing standing between a rep and their stack.
    const seen = Math.max(freshest[owner] || 0, lastWork);
    // No readable timestamp anywhere is not evidence of idleness. Leaving it
    // costs one lead until somebody force-releases; dropping an active agent's
    // stack over a parse failure is the worse error, and was the bug this
    // function already had.
    if (!seen) return;
    if (now - seen < IDLE_RELEASE_MS) return;

    lockVals[i][0] = '';   // Locked By
    lockVals[i][1] = '';   // Locked At
    lockVals[i][3] = '';   // Call Open At
    row[iLockBy] = '';     // so the caller sees it as available in this pass
    freed++;
  });

  // One write, however many were stale. Releasing a 150-lead stack row by row
  // would be 450 calls.
  if (freed) lockRange.setValues(lockVals);
  return freed;
}

// ── The sweep ──────────────────────────────────────────────────────────────
//
// releaseStale_ used to be reachable from exactly one place: getLeads. Release
// was therefore not a clock but a side effect of somebody asking for leads in
// that specific state. A rep finished on North Carolina at eight in the
// evening, nobody asked for North Carolina again, and 147 leads stayed locked
// to them for thirteen hours — not because any rule held them, but because no
// rule was ever consulted. Every other state was equally invisible: an agent
// idle on NC while dialling VA kept the NC stack, because VA's getLeads has
// never had any reason to look at NC.
//
// So the same rules now also run on a timer, across every state.

/**
 * Sweeps one state. Returns how many rows it freed.
 *
 * Reads the Locked By column on its own first. That is one narrow range
 * against a few hundred rows, versus the full forty-column read releaseStale_
 * needs — and most states, most of the time, have no locks at all. Overnight
 * this makes the whole sweep close to free.
 */
function sweepState_(code) {
  const id = sheets_()[code];
  if (!id) return 0;
  let sheet;
  try {
    sheet = SpreadsheetApp.openById(id).getSheetByName('Leads');
  } catch (e) { return 0; }
  if (!sheet) return 0;

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const owners = sheet.getRange(2, COL['Locked By'], lastRow - 1, 1).getValues();
  let any = false;
  for (let i = 0; i < owners.length; i++) {
    if (String(owners[i][0] || '').trim()) { any = true; break; }
  }
  if (!any) return 0;

  // getLeads reserves under the script lock. Sweeping without it could free a
  // row in the instant between that read and its write, and the agent would
  // hold a lead the sheet says is available.
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return 0; }
  try {
    return releaseStale_(sheet);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Trigger handler. Runs the release rules over every state that has leads.
 *
 * Unlike keepWarm this does NOT skip outside calling hours — after hours is
 * precisely when nothing else would ever call it, and the stack sitting locked
 * all night was the symptom that produced this function.
 */
function sweepLocks() {
  const t0 = Date.now();
  const detail = [];
  let total = 0;
  activeStates_().forEach(function(code) {
    try {
      const n = sweepState_(code);
      if (n) { total += n; detail.push(code + ':' + n); }
    } catch (e) {
      detail.push(code + ' failed(' + e.message + ')');
    }
  });
  const msg = 'Lock sweep — freed ' + total +
              (detail.length ? ' [' + detail.join(', ') + ']' : '') +
              ' in ' + (Date.now() - t0) + 'ms';
  Logger.log(msg);
  return msg;
}

function setupLockSweep() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'sweepLocks') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sweepLocks').timeBased().everyMinutes(15).create();
  // Sweep once now rather than leaving you to wonder for fifteen minutes.
  const first = sweepLocks();
  const msg = 'Lock sweep installed — every 15 minutes, around the clock.\n' + first;
  Logger.log(msg);
  return msg;
}

function removeLockSweep() {
  let n = 0;
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'sweepLocks') { ScriptApp.deleteTrigger(t); n++; }
  });
  const msg = 'Removed ' + n + ' lock-sweep trigger(s).';
  Logger.log(msg);
  return msg;
}

// Locks used to hold a display name. Two people sharing one could release and
// disposition each other's stacks, and renaming anyone in Users orphaned their
// reservations — their own leads started refusing their dispositions with
// lead_released. Locks hold the user id now.
//
// Rows locked before the change still carry a name, so both are accepted.
// backfillLockOwners() converts them; this stays until it has run everywhere,
// and is harmless after — ids and names never collide, ids are U-prefixed.
function lockOwnerIsMe_(lockedBy, me) {
  const v = String(lockedBy || '').trim();
  if (!v || !me) return false;
  if (me.id && v === String(me.id)) return true;
  return !!me.name && v === String(me.name).trim();
}

// Same test where only the request body is in hand. doPost puts both the id
// and the name on it from the verified session, never from the client.
function lockOwnerIsBody_(lockedBy, body) {
  return lockOwnerIsMe_(lockedBy, { id: body && body.agentId, name: body && body.agent });
}

function clearLock_(sheet, rowIndex) {
  sheet.getRange(rowIndex, COL['Locked By']).setValue('');
  sheet.getRange(rowIndex, COL['Locked At']).setValue('');
  sheet.getRange(rowIndex, COL['Call Open At']).setValue('');
}

// 'Linda Beno' from parts; falls back to whichever half exists.
function composeName_(first, last) {
  return [String(first || '').trim(), String(last || '').trim()]
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

// 'Linda Beno' -> ['Linda', 'Beno']; 'Mary Jo Smith' -> ['Mary', 'Jo Smith'].
function splitName_(full) {
  const parts = String(full || '').trim().replace(/\s+/g, ' ').split(' ');
  if (!parts[0]) return ['', ''];
  if (parts.length === 1) return [parts[0], ''];
  return [parts[0], parts.slice(1).join(' ')];
}

// Written with the offset on it. Formatting in TZ and leaving the zone off
// meant new Date() reparsed the string in whatever timezone the Apps Script
// project is set to — a Pacific stamp read as Central is two hours in the past,
// which made every lead look idle against a fifteen minute limit and released
// whole stacks the moment anyone triggered the sweep.
function stamp_() {
  const d = new Date();
  return Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm:ss") +
         Utilities.formatDate(d, TZ, 'XXX');
}

// Accepts a Date, an offset-bearing stamp, or a bare one written before this
// change — the bare form is read as TZ rather than left to the parser to guess.
function parseStamp_(v) {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  const raw = String(v).trim();
  if (!raw) return 0;

  if (/(?:[+-]\d{2}:?\d{2}|Z)$/.test(raw)) {
    const t = Date.parse(raw.replace(' ', 'T'));
    return isNaN(t) ? 0 : t;
  }
  const iso = raw.replace(' ', 'T');
  const naive = Date.parse(iso + 'Z');
  if (isNaN(naive)) { const t = Date.parse(raw); return isNaN(t) ? 0 : t; }
  const t2 = Date.parse(iso + Utilities.formatDate(new Date(naive), TZ, 'XXX'));
  return isNaN(t2) ? naive : t2;
}

function parseCallbackDateTime(dateVal, timeVal) {
  try {
    // fmtDate returns MM/DD/YYYY — convert to ISO YYYY-MM-DD for Date parsing
    const dateStr = fmtDate(dateVal);
    const timeStr = fmtTime(timeVal);
    if (!dateStr || !timeStr) return null;
    const m = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    const iso = m ? (m[3] + '-' + m[1].padStart(2,'0') + '-' + m[2].padStart(2,'0')) : dateStr;
    return new Date(iso + 'T' + timeStr + ':00');
  } catch (e) { return null; }
}

// ══════════════════════════════════════════════════════════════════
// VISIBILITY
// ══════════════════════════════════════════════════════════════════
// Visible if it is in a pool I belong to, or I own it, or it was shared
// with me. Path alone is not enough: admin's id is in everyone's path, so
// without an explicit flag every "exclusive" lead would be admin-visible.
function canSee_(row, me) {
  if (!me) return false;
  const owner  = String(row[ix_('Owner ID')] || '');
  const vis    = String(row[ix_('Visibility')] || VISIBILITY.POOL).toLowerCase();
  const shared = String(row[ix_('Shared With')] || '');

  if (owner === me.id) return true;
  if (shared && shared.split(',').some(function(x) { return x.trim() === me.id; })) return true;
  if (vis === VISIBILITY.EXCLUSIVE) return false;
  if (!owner) return true;                        // unowned: company-wide pool

  // Pool lead: visible when the owner is me or someone above me, i.e. the
  // owner's id appears as a segment of my path. Compare segments, not
  // substrings — 'U1' must not match 'U12'.
  return String(me.path || '').split('>').indexOf(owner) !== -1;
}

// ══════════════════════════════════════════════════════════════════
// DISPOSITIONS — Status changes in place; the row never moves
// ══════════════════════════════════════════════════════════════════
function setStatus_(body, status, extra) {
  const ss = SpreadsheetApp.openById(sheets_()[body.state]);
  const sheet = ss.getSheetByName('Leads');
  const row = Number(body.rowIndex);
  if (!row || row < 2) return { error: 'bad row' };

  // Refuse to record an outcome for a lead this agent no longer holds. Without
  // this, a stack released by an admin or the idle timer could still be
  // dispositioned from a stale tab — overwriting whatever the agent who picked
  // those leads up next had recorded.
  const held = String(sheet.getRange(row, COL['Locked By']).getValue() || '');
  if (held && !lockOwnerIsBody_(held, body)) {
    return { error: 'lead_released' };
  }

  const now = stamp_();
  const write = Object.assign({
    'Status': status,
    'Status At': now,
    'Status By': body.agent || '',
    'Status Reason': body.reason || '',
    'Call Open At': ''          // the call is over; back to the idle clock
  }, extra || {});

  // Log the call that produced this disposition, if there was one.
  if (body.callStart) {
    write['Last Call Agent']    = body.agent || '';
    write['Last Call Start']    = body.callStart;
    write['Last Call End']      = body.callEnd || '';
    write['Last Call Duration'] = body.callDuration || '';
    const cur = Number(sheet.getRange(row, COL['Attempts']).getValue()) || 0;
    write['Attempts'] = cur + 1;
    if (cur + 1 >= REVIEW_THRESHOLD && status === STATUS.NEW) {
      write['Status'] = STATUS.REVIEW;
      write['Status Reason'] = 'Exceeded ' + REVIEW_THRESHOLD + ' attempts';
    }
  }

  Object.keys(write).forEach(function(name) {
    sheet.getRange(row, COL[name]).setValue(write[name]);
  });
  clearLock_(sheet, row);
  sheet.getRange(row, COL['Last Activity At']).setValue(now);
  return { success: true };
}

// NEXT — no disposition, just release and record the attempt.
function actionNext(body) {
  return setStatus_(body, STATUS.NEW, {});
}

function actionDCID(body) {
  return setStatus_(body, STATUS.DCID, {
    'DCID Reason': body.reason || '',
    'DCID Date': stamp_(),
    'DCID Agent': body.agent || '',
    'DCID Review': 'pending'
  });
}

/**
 * Marks a lead as being on a live call.
 *
 * releaseStale_ has always honoured Call Open At — a lead with one set is held
 * for up to two hours instead of fifteen minutes — but nothing ever wrote it,
 * so the branch was dead. On a phone that mattered: dialling backgrounds the
 * browser, iOS suspends its timers, the heartbeat stops, and a call longer than
 * fifteen minutes had the agent's whole stack swept out from under them. They
 * came back to "your leads were released", which reads as being logged out.
 */
function actionCallStarted(me, body) {
  const state = String(body.state || '').toUpperCase();
  if (!sheets_()[state]) return { error: 'bad state' };
  const row = Number(body.rowIndex);
  if (!row || row < 2) return { error: 'bad row' };

  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const held = String(sheet.getRange(row, COL['Locked By']).getValue() || '');
  if (held && !lockOwnerIsBody_(held, body)) return { error: 'lead_released' };

  const now = stamp_();
  const range = sheet.getRange(row, COL['Locked By'], 1, 4);   // cols 6-9
  const v = range.getValues();
  v[0][2] = now;      // Last Activity At
  v[0][3] = now;      // Call Open At
  range.setValues(v);

  // Calls started from the callbacks tab or from search never pass through the
  // dialer, so nothing else would ever record them — an agent who worked only
  // their callbacks showed zero calls. Attempts is deliberately untouched: the
  // disposition owns that count, and incrementing here would double a normal dial.
  if (body.record) {
    writeCells_(sheet, row, {
      'Last Call Agent': body.agent || '',
      'Last Call Start': body.callStart || now
    });
  }
  return { success: true };
}

function actionSold(body) {
  const monthly = Number(String(body.premium || '').replace(/[^0-9.]/g, '')) || 0;
  const followUp = new Date(Date.now() + SOLD_FOLLOWUP_DAYS * 86400000);
  return setStatus_(body, STATUS.SOLD, {
    'Monthly Premium': body.premium || '',
    'AP Amount': monthly * 12,                    // annual premium, for the leaderboard
    'Carrier': body.carrier || '',
    'First Draft Date': body.firstDraft || '',
    'Recurring Draft Date': body.recurringDraft || '',
    'Reason for Policy': body.reason || '',
    'Sale Notes': body.notes || '',
    'Sold Date': stamp_(),
    'Sold Agent': body.agent || '',
    'Follow Up At': Utilities.formatDate(followUp, TZ, 'yyyy-MM-dd')
  });
}

/**
 * A sale that carries no sale.
 *
 * actionSold writes ten fields. A sale dispositioned in Trellus arrives by
 * webhook and writes one: Status. So the lead leaves the dial pool and nothing
 * looks broken, while the policy is worth nothing on the leaderboard, has no
 * carrier or draft dates, never generates an ERS appointment, and — because
 * getSold filters on Sold Date — cannot be seen in the sold workspace at all.
 *
 * Derived rather than stored in a column of its own, which is what makes this
 * work retroactively: every sale already marked in Trellus, going back as far
 * as the sheet does, answers true here the moment this ships. A flag column
 * would only have caught sales made after it existed.
 */
function saleNeedsDetails_(row) {
  if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) return false;
  const ap = Number(row[ix_('AP Amount')]) || 0;
  return !row[ix_('Sold Date')] || ap <= 0;
}

/**
 * Fills in the sale detail on a policy that is already marked sold.
 *
 * Deliberately NOT the `sold` action. That one runs setStatus_, which would
 * rewrite Status At, Status By and Status Reason — so completing a sale from
 * three weeks ago would restamp it as having happened today and credit it to
 * whoever typed it in. The disposition already happened; this only supplies
 * what the webhook could not.
 */
function actionCompleteSale(me, body) {
  if (!me) return { error: 'auth_required' };
  const st = String(body.state || '').toUpperCase();
  if (!sheets_()[st]) return { error: 'bad state' };
  const rowIndex = Number(body.rowIndex);
  if (!rowIndex || rowIndex < 2) return { error: 'bad row' };

  const sheet = SpreadsheetApp.openById(sheets_()[st]).getSheetByName('Leads');
  const row = sheet.getRange(rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
  if (!canSee_(row, me)) return { error: 'not_permitted' };
  if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) {
    return { error: 'that lead is not marked sold' };
  }

  const monthly = Number(String(body.premium || '').replace(/[^0-9.]/g, '')) || 0;
  if (monthly <= 0) return { error: 'premium is required' };

  const write = {
    'Monthly Premium': body.premium || '',
    'AP Amount': monthly * 12,
    'Carrier': body.carrier || '',
    'First Draft Date': body.firstDraft || '',
    'Recurring Draft Date': body.recurringDraft || '',
    'Reason for Policy': body.reason || '',
    'Sale Notes': body.notes || ''
  };

  // When the sale actually happened, not when the form was filled in. Status At
  // is the moment the Trellus webhook landed, which is the real sale.
  if (!row[ix_('Sold Date')]) {
    write['Sold Date'] = row[ix_('Status At')] || stamp_();
  }
  // Credit the rep who made the sale. Status By is what the webhook recorded.
  if (!row[ix_('Sold Agent')]) {
    write['Sold Agent'] = String(row[ix_('Status By')] || me.name || '');
  }
  if (!row[ix_('Follow Up At')]) {
    const base = parseStamp_(write['Sold Date'] || row[ix_('Sold Date')]) || Date.now();
    write['Follow Up At'] = Utilities.formatDate(
      new Date(base + SOLD_FOLLOWUP_DAYS * 86400000), TZ, 'yyyy-MM-dd');
  }

  writeCells_(sheet, rowIndex, write);
  logActivity_(me, 'completeSale',
               String(row[ix_('Lead ID')] || '') + ' — $' + monthly + '/mo', st);
  return { success: true, ap: monthly * 12 };
}

// ══════════════════════════════════════════════════════════════════
// SOLD WORKSPACE — the policies an agent has written, and the ERS
// appointment on each one. Referrals collected at that appointment
// become leads, which is the whole point of running it.
// ══════════════════════════════════════════════════════════════════

// Every sale this user can see, newest first. Scoped exactly like the dial
// queue: your own, plus anyone below you in the tree.
function getSold(me, range) {
  if (!me) return { error: 'auth_required' };
  const cutoff = getRangeCutoff(range || 'all');
  const out = [];

  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();

    data.forEach(function(row, i) {
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) return;
      if (!canSee_(row, me)) return;
      const pending = saleNeedsDetails_(row);
      // A sale with no details has no Sold Date to filter on, so the date range
      // silently dropped it — which is why a sale marked in Trellus could not be
      // found anywhere in this workspace. Something a rep has to act on must not
      // be hidden by a filter it cannot satisfy; it surfaces in every range and
      // sorts to the top.
      const soldAt = row[ix_('Sold Date')] || row[ix_('Status At')];
      if (!pending && cutoff && !dateInRange(soldAt, cutoff)) return;

      out.push({
        state: state,
        rowIndex: i + 2,
        leadId: String(row[ix_('Lead ID')] || ''),
        name: String(row[ix_('Name')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        // The ERS calendar invite needs these: the ZIP to resolve which
        // timezone the appointment is in, the rest to put something useful in
        // the event body rather than just a name.
        zip: String(row[ix_('Zip')] || ''),
        city: String(row[ix_('City')] || ''),
        address: String(row[ix_('Address')] || ''),
        email: String(row[ix_('Email')] || ''),
        premium: row[ix_('Monthly Premium')],
        ap: Number(row[ix_('AP Amount')]) || 0,
        carrier: String(row[ix_('Carrier')] || ''),
        firstDraft: fmtDate(row[ix_('First Draft Date')]),
        recurringDraft: String(row[ix_('Recurring Draft Date')] || ''),
        reason: String(row[ix_('Reason for Policy')] || ''),
        notes: String(row[ix_('Sale Notes')] || ''),
        soldDate: fmtDateTime(soldAt),
        soldAgent: String(row[ix_('Sold Agent')] || ''),
        soldSort: parseStamp_(soldAt),
        ersAt: fmtDateTime(row[ix_('ERS At')]),
        ersAtRaw: row[ix_('ERS At')] ? String(row[ix_('ERS At')]) : '',
        ersStatus: String(row[ix_('ERS Status')] || ''),
        ersBy: String(row[ix_('ERS By')] || ''),
        ersNotes: String(row[ix_('ERS Notes')] || ''),
        referrals: Number(row[ix_('Referral Count')]) || 0,
        needsDetails: pending,
        // Sold Agent is blank on a webhook sale, so attribution falls back to
        // whoever the disposition was recorded against. Without this a rep's
        // own Trellus sales did not read as theirs.
        mine: String(row[ix_('Sold Agent')] || row[ix_('Status By')] || '')
                === String(me.name || '')
      });
    });
  });

  // Anything needing detail first — it is a job, not a record. Newest first
  // within each group.
  out.sort(function(a, b) {
    if (a.needsDetails !== b.needsDetails) return a.needsDetails ? -1 : 1;
    return b.soldSort - a.soldSort;
  });

  const totals = out.reduce(function(t, o) {
    t.policies++; t.ap += o.ap;
    if (o.needsDetails) t.needsDetails++;
    if (o.ersStatus === ERS.DONE) t.ersDone++;
    else if (o.ersStatus === ERS.BOOKED) t.ersBooked++;
    else t.ersUnbooked++;
    t.referrals += o.referrals;
    return t;
  }, { policies: 0, ap: 0, needsDetails: 0,
       ersDone: 0, ersBooked: 0, ersUnbooked: 0, referrals: 0 });

  return { sold: out, totals: totals };
}

// Booking, rescheduling and cancelling are one action — the appointment is a
// single field, and a reschedule is just a different value in it.
function actionBookErs(me, body) {
  const ctx = oneLeadSeen_(me, body);
  if (ctx.error) return ctx;
  if (String(ctx.row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) {
    return { error: 'That lead is not a sale.' };
  }

  const when = String(body.ersAt || '').trim();
  if (!when) {                                   // cancelling
    writeCells_(ctx.sheet, ctx.rowIndex, {
      'ERS At': '', 'ERS Status': '', 'ERS By': ''
    });
    logActivity_(me, 'ersCancel', ctx.row[ix_('Name')], body.state);
    return { success: true, ersStatus: '' };
  }

  writeCells_(ctx.sheet, ctx.rowIndex, {
    'ERS At': when,
    'ERS Status': ERS.BOOKED,
    'ERS By': me.name || me.email
  });
  logActivity_(me, 'ersBook', ctx.row[ix_('Name')] + ' @ ' + when, body.state);
  return { success: true, ersStatus: ERS.BOOKED, ersAt: when };
}

function actionCompleteErs(me, body) {
  const ctx = oneLeadSeen_(me, body);
  if (ctx.error) return ctx;
  if (String(ctx.row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) {
    return { error: 'That lead is not a sale.' };
  }

  const outcome = String(body.outcome || ERS.DONE);
  if (outcome === ERS.NO_SHOW) {
    writeCells_(ctx.sheet, ctx.rowIndex, {
      'ERS Status': ERS.NO_SHOW,
      'ERS Notes': String(body.notes || '')
    });
    logActivity_(me, 'ersNoShow', ctx.row[ix_('Name')], body.state);
    return { success: true, ersStatus: ERS.NO_SHOW, created: 0 };
  }

  // Referrals are created before the appointment is marked done, so a failure
  // partway leaves the appointment still open rather than silently losing them.
  const made = createReferrals_(me, ctx, body.referrals || []);
  if (made.error) return made;

  const prior = Number(ctx.row[ix_('Referral Count')]) || 0;
  writeCells_(ctx.sheet, ctx.rowIndex, {
    'ERS Status': ERS.DONE,
    'ERS By': me.name || me.email,
    'ERS Notes': String(body.notes || ''),
    'Referral Count': prior + made.created
  });
  logActivity_(me, 'ersComplete',
    ctx.row[ix_('Name')] + ' \u2014 ' + made.created + ' referrals', body.state);

  return { success: true, ersStatus: ERS.DONE, created: made.created, skipped: made.skipped };
}

// A named set of cells on one row, in one write. Callers name columns rather
// than tracking indices, and the span is read back so untouched columns in
// between keep their values.
function writeCells_(sheet, rowIndex, obj) {
  const keys = Object.keys(obj).filter(function(k) { return COL[k]; });
  if (!keys.length) return;
  let lo = Infinity, hi = 0;
  keys.forEach(function(k) { lo = Math.min(lo, COL[k]); hi = Math.max(hi, COL[k]); });
  const range = sheet.getRange(rowIndex, lo, 1, hi - lo + 1);
  const vals = range.getValues();
  keys.forEach(function(k) { vals[0][COL[k] - lo] = obj[k]; });
  range.setValues(vals);
}

// oneLead_ requires ownership, which is right for giving a lead away. Booking
// an ERS appointment is not that — a manager running the appointment for one of
// their agents needs it, and visibility already encodes the tree.
function oneLeadSeen_(me, body) {
  const state = String(body.state || '').toUpperCase();
  if (!sheets_()[state]) return { error: 'Unknown state: ' + state };
  const rowIndex = Number(body.rowIndex);
  if (!rowIndex || rowIndex < 2) return { error: 'Bad row.' };
  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const row = sheet.getRange(rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
  if (!canSee_(row, me)) return { error: 'not_permitted' };
  return { sheet: sheet, row: row, rowIndex: rowIndex, state: state };
}

// Referrals become real leads in the state they live in, owned by whoever ran
// the appointment. They arrive already dialable — that is the entire point.
//
// A referral with no usable phone is skipped rather than written, because a
// lead nobody can call is just a row that gets dialled at forever.
function createReferrals_(me, ctx, list) {
  if (!list || !list.length) return { created: 0, skipped: [] };

  const sourceId = String(ctx.row[ix_('Lead ID')] || '');
  const byState = {}, skipped = [];

  list.forEach(function(r) {
    const name  = String(r.name || '').trim();
    const phone = String(r.phone || '').replace(/\D/g, '');
    if (!name)            { skipped.push('(no name)'); return; }
    if (phone.length < 10) { skipped.push(name + ' (no usable phone)'); return; }

    const st = String(r.state || ctx.state || '').toUpperCase();
    if (!US_STATES[st])   { skipped.push(name + ' (unknown state ' + st + ')'); return; }
    if (!ensureStateSheet_(st)) { skipped.push(name + ' (could not open ' + st + ')'); return; }

    (byState[st] = byState[st] || []).push({ name: name, phone: phone, r: r });
  });

  let created = 0;
  const now = stamp_();

  Object.keys(byState).forEach(function(st) {
    const sheet = SpreadsheetApp.openById(sheets_()[st]).getSheetByName('Leads');
    const seq0 = nextLeadSeq_(sheet, st);
    const rows = byState[st].map(function(item, n) {
      const row = new Array(LEAD_COLS.length).fill('');
      const parts = splitName_(item.name);
      row[ix_('Lead ID')]      = st + '-' + ('000000' + (seq0 + n)).slice(-6);
      row[ix_('Status')]       = STATUS.NEW;
      row[ix_('Visibility')]   = VISIBILITY.EXCLUSIVE;   // earned, not pooled
      row[ix_('Owner ID')]     = me.id || '';
      row[ix_('Name')]         = item.name;
      row[ix_('First Name')]   = parts[0];
      row[ix_('Last Name')]    = parts[1];
      row[ix_('Phone')]        = item.phone;
      row[ix_('State')]        = st;
      row[ix_('Email')]        = String(item.r.email || '');
      row[ix_('Date Added')]   = now;
      row[ix_('Lead Source')]  = 'ERS Referral';
      row[ix_('Uploaded By')]  = me.name || me.email;
      row[ix_('Referred By')]  = sourceId;
      return row;
    });

    const at = sheet.getLastRow() + 1;
    sheet.getRange(at, COL['Phone'], rows.length, 1).setNumberFormat('@');
    sheet.getRange(at, 1, rows.length, LEAD_COLS.length).setValues(rows);
    bumpStateCount_(st, rows.length);
    created += rows.length;
  });

  if (created) invalidateStates_(me);
  return { created: created, skipped: skipped };
}

function actionWrong(body) {
  return setStatus_(body, STATUS.WRONG, {
    'Wrong Number Date': stamp_(),
    'Wrong Number Agent': body.agent || ''
  });
}

function actionCallback(body) {
  // Store the date as MM/DD/YYYY text. Sheets parses bare date strings in the
  // spreadsheet's timezone, which shifts them a day; text never moves.
  const iso = String(body.callbackDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dateVal = iso ? (iso[2] + '/' + iso[3] + '/' + iso[1]) : (body.callbackDate || '');
  const timeVal = body.callbackTime || '';

  const res = setStatus_(body, STATUS.CALLBACK, {
    'Callback Date': dateVal,
    'Callback Time': timeVal,
    'Scheduled By': body.agent || '',
    'Scheduled Date': stamp_(),
    // The booking agent keeps first claim for 72 hours past the appointment.
    'Callback Hold Until': holdUntil_(dateVal, timeVal)
  });

  try {
    const sheet = SpreadsheetApp.openById(sheets_()[body.state]).getSheetByName('Leads');
    sheet.getRange(body.rowIndex, COL['Callback Date']).setNumberFormat('@').setValue(dateVal);
    sheet.getRange(body.rowIndex, COL['Callback Time']).setNumberFormat('@').setValue(timeVal);
  } catch (e) {}
  return res;
}

function holdUntil_(dateVal, timeVal) {
  const dt = parseCallbackDateTime(dateVal, timeVal);
  if (!dt) return '';
  return Utilities.formatDate(new Date(dt.getTime() + CALLBACK_HOLD_MS), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function actionReturnToPool(body) {
  return setStatus_(body, STATUS.NEW, {
    'Callback Date': '', 'Callback Time': '',
    'Callback Hold Until': '', 'Scheduled By': ''
  });
}

// ══════════════════════════════════════════════════════════════════
// RELEASE — end a dial session
// ══════════════════════════════════════════════════════════════════
function actionReleaseAll(body) {
  activeStates_().forEach(function(state) {
    releaseAgentLocks(SpreadsheetApp.openById(sheets_()[state]), body.agent, body.agentId);
  });
  return { success: true };
}

// Releasing someone else's locks, so the target cannot come from body.agent —
// doPost overwrites that with the caller's own name to stop clients claiming an
// identity, which meant this quietly released the admin's own leads instead.
function actionForceRelease(me, body) {
  if (!me || (me.role !== 'admin' && me.role !== 'manager')) return { error: 'not_permitted' };

  const target = String(body.target || '').trim();
  if (!target) return { error: 'No agent named.' };

  // The list sends the id alongside the name. An older cached client sends only
  // the name, so fall back to looking it up — without an id this frees nothing,
  // because locks are keyed on the id now.
  let targetId = String(body.targetId || '').trim();
  if (!targetId) {
    const u = usersAll_().filter(function(x) {
      return String(x.name || '').trim().toLowerCase() === target.toLowerCase();
    })[0];
    if (u) targetId = u.id;
  }

  // A manager may only do this to their own branch.
  if (me.role !== 'admin' && !inScope_(scopeNamesFor_(me), target)) {
    return { error: 'That agent is not in your team.' };
  }

  const states = body.state ? [body.state] : activeStates_();
  let freed = 0;
  states.forEach(function(state) {
    if (!sheets_()[state]) return;
    freed += releaseAgentLocks(SpreadsheetApp.openById(sheets_()[state]), target, targetId);
  });
  logActivity_(me, 'forceRelease', target + ' (' + freed + ')', body.state || '');
  return { success: true, released: freed, agent: target };
}

// How many leads this user is holding right now. One narrow column read, so
// the dialer can poll it without cost — it is how an agent finds out their
// stack was pulled while they were sitting on it.
function heartbeat_(user, stateCode) {
  const code = String(stateCode || '').toUpperCase();
  if (!sheets_()[code]) return { held: 0 };
  const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
  const lr = sheet ? sheet.getLastRow() : 0;
  if (lr < 2) return { held: 0 };

  // Locked By, Locked At, Last Activity At, Call Open At are columns 6-9.
  const range = sheet.getRange(2, COL['Locked By'], lr - 1, 4);
  const vals = range.getValues();
  const mine = [];
  vals.forEach(function(r, i) {
    if (lockOwnerIsMe_(r[0], user)) mine.push(i);
  });
  if (!mine.length) return { held: 0 };

  // Only the lead an agent dispositions gets its activity refreshed, so the
  // rest of a 150-lead stack goes stale after fifteen minutes even while they
  // are working it — and the sweep takes the leads out from under them.
  // The dialer polls this every ten seconds, so an open tab is proof of work.
  // Throttled: one write every four minutes per agent, not one every poll.
  try {
    const cache = CacheService.getScriptCache();
    const key = 'touch_' + code + '_' + String(user.id || user.name || '');
    if (!cache.get(key)) {
      cache.put(key, '1', 240);
      const now = stamp_();
      mine.forEach(function(i) { vals[i][2] = now; });   // Last Activity At
      range.setValues(vals);
    }
  } catch (e) { /* keeping the stack alive is not worth failing the poll over */ }

  return { held: mine.length };
}

// `who` is an id or a display name — sign-out passes the session's own, an
// admin force-release passes whatever the team list showed. Both must match
// rows locked before and after the id change.
function releaseAgentLocks(ss, who, whoId) {
  const sheet = ss.getSheetByName('Leads');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;

  const lockRange = sheet.getRange(2, COL['Locked By'], lastRow - 1, 4);
  const lockVals = lockRange.getValues();
  let freed = 0;
  const target = { id: whoId || '', name: who || '' };
  lockVals.forEach(function(r) {
    if (!lockOwnerIsMe_(r[0], target)) return;
    r[0] = ''; r[1] = ''; r[3] = '';
    freed++;
  });
  // Signing out of a 150-lead stack is one write, not four hundred and fifty.
  if (freed) lockRange.setValues(lockVals);
  return freed;
}

// ══════════════════════════════════════════════════════════════════
// SEARCH — across all states, Leads + Callbacks tabs
// ══════════════════════════════════════════════════════════════════
function search(query, me) {
  if (!query || query.length < 2) return { results: [] };
  const digits = query.replace(/\D/g, '');
  const qName  = query.toLowerCase();
  const results = [];

  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return;
    const data = sheet.getRange(2, 1, lastRow - 1, LEAD_COLS.length).getValues();
    data.forEach(function(row, i) {
      if (!canSee_(row, me)) return;
      const nameHit  = String(row[ix_('Name')] || '').toLowerCase().indexOf(qName) !== -1;
      const phoneHit = digits && String(row[ix_('Phone')] || '').replace(/\D/g, '').indexOf(digits) !== -1;
      if (!nameHit && !phoneHit) return;
      results.push(Object.assign({ rowIndex: i + 2, state: state }, rowToObj(row)));
    });
  });
  return { results: results.slice(0, 25) };
}

// ══════════════════════════════════════════════════════════════════
// MY CALLBACKS — agent's unresolved callbacks across all states
// ══════════════════════════════════════════════════════════════════
function myCallbacks(agent, me) {
  const results = [];
  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return;
    const data = sheet.getRange(2, 1, lastRow - 1, LEAD_COLS.length).getValues();
    data.forEach(function(row, i) {
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.CALLBACK) return;
      if (String(row[ix_('Scheduled By')] || '') !== String(agent || '')) return;
      results.push(Object.assign({ rowIndex: i + 2, state: state }, rowToObj(row)));
    });
  });
  return { callbacks: results };
}

// ══════════════════════════════════════════════════════════════════
// LEADERBOARD — today's top performers
// ══════════════════════════════════════════════════════════════════
function leaderboard(range) {
  // Company-wide by design — everything else scopes to a downline, this does not.
  const out = adminStats(range || 'today', null);
  return {
    range: out.range,
    leaderboard: out.agents.sort(function(a, b) {
      return b.ap - a.ap || b.sales - a.sales || b.calls - a.calls;
    })
  };
}

// ══════════════════════════════════════════════════════════════════
// ADMIN STATS — per state counts, aggregates, per-agent breakdown
// ══════════════════════════════════════════════════════════════════
function scopeNamesFor_(me) {
  if (!me) return null;
  if (me.role === 'admin') return null;                 // null = no filter
  // Both keys: disposition columns still record names, but Locked By is an id
  // now, and inProgress is counted from it.
  const set = {};
  downlineOf_(me, true).forEach(function(u) {
    if (u.name) set[String(u.name).trim().toLowerCase()] = true;
    if (u.id)   set[String(u.id).trim().toLowerCase()]   = true;
  });
  return set;
}

/**
 * One definition of what each headline number counts, shared by the totals and
 * by the drill-down that lists the leads behind them.
 *
 * Kept together deliberately. Computed separately they drift, and a drill-down
 * that shows eleven leads under a number reading twelve is worse than no
 * drill-down — it makes every other figure on the page suspect.
 *
 *   [ status, date column, agent column, per-state key, totals key ]
 */
const DISPOSITION_METRICS = [
  [STATUS.SOLD,     'Sold Date',         'Sold Agent',         'sold',      'sales'],
  [STATUS.DCID,     'DCID Date',         'DCID Agent',         'dcid',      'dcid'],
  [STATUS.WRONG,    'Wrong Number Date', 'Wrong Number Agent', 'wrong',     'wrong'],
  [STATUS.CALLBACK, 'Scheduled Date',    'Scheduled By',       'callbacks', 'callbacks']
];

/**
 * The leads behind one number on the dashboard.
 *
 * `metric` is a totals key — sales, dcid, wrong, callbacks — or 'calls', which
 * is not a disposition: a call is recorded on the lead whatever it was
 * dispositioned as, so it reads different columns.
 */
function statLeads(me, range, metric, agentName) {
  if (!me) return { error: 'auth_required' };
  const scope = scopeNamesFor_(me);
  const cutoff = getRangeCutoff(range || 'today');
  const who = String(agentName || '').trim().toLowerCase();
  const want = String(metric || '').trim().toLowerCase();
  const def = DISPOSITION_METRICS.filter(function(d) { return d[4] === want; })[0];
  if (!def && want !== 'calls') return { error: 'unknown metric: ' + metric };

  const out = [];
  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();

    data.forEach(function(row, i) {
      let at, by;
      if (want === 'calls') {
        at = row[ix_('Last Call Start')];
        by = row[ix_('Last Call Agent')];
      } else {
        if (String(row[ix_('Status')] || '').toLowerCase() !== def[0]) return;
        at = row[ix_(def[1])];
        by = row[ix_(def[2])];
      }
      if (!at || !dateInRange(at, cutoff)) return;
      if (!inScope_(scope, by)) return;
      if (who && String(by || '').trim().toLowerCase() !== who) return;

      out.push({
        state: state, rowIndex: i + 2,
        leadId: String(row[ix_('Lead ID')] || ''),
        name: String(row[ix_('Name')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        city: String(row[ix_('City')] || ''),
        by: String(by || ''),
        at: fmtDateTime(at),
        sort: parseStamp_(at),
        status: String(row[ix_('Status')] || ''),
        ap: Number(row[ix_('AP Amount')]) || 0,
        premium: row[ix_('Monthly Premium')],
        carrier: String(row[ix_('Carrier')] || ''),
        reason: String(row[ix_('Status Reason')] || '')
      });
    });
  });

  out.sort(function(a, b) { return b.sort - a.sort; });
  return {
    metric: want, range: range || 'today', agent: agentName || '',
    count: out.length,
    ap: out.reduce(function(t, o) { return t + o.ap; }, 0),
    leads: out
  };
}

function inScope_(scope, agentName) {
  if (!scope) return true;                              // admin, or unscoped
  return !!scope[String(agentName || '').trim().toLowerCase()];
}

function blankAgent_(name) {
  return { agent: name, calls: 0, sales: 0, dcid: 0, wrong: 0, callbacks: 0, ap: 0, lastActive: '' };
}

function bump_(agents, name, key, when) {
  if (!name) return;
  agents[name] = agents[name] || blankAgent_(name);
  agents[name][key]++;
  const d = fmtDateTime(when);
  if (d && (!agents[name].lastActive || d > agents[name].lastActive)) agents[name].lastActive = d;
}

function adminStats(range, scope) {
  const cutoff = getRangeCutoff(range || 'today');
  const perState = {};
  const totals = { calls: 0, sales: 0, dcid: 0, wrong: 0, callbacks: 0, ap: 0 };
  const agents = {};

  activeStates_().forEach(function(state) {
    // Sweep before counting. AVAILABLE and IN PROGRESS are read as the live
    // pool and acted on — how many leads are left, who is holding what. A
    // count that includes reservations the rules would have freed is not a
    // slightly stale number, it is the wrong number.
    try { sweepState_(state); } catch (e) {}
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const st = { available: 0, inProgress: 0, callbacks: 0, dcid: 0, sold: 0, wrong: 0, review: 0 };
    const lr = sheet.getLastRow();

    if (lr >= 2) {
      const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
      data.forEach(function(row) {
        const status = String(row[ix_('Status')] || '').toLowerCase();
        const lockedBy = row[ix_('Locked By')];

        // Live pool counts.
        if (lockedBy) { if (inScope_(scope, lockedBy)) st.inProgress++; }
        else if (DIALABLE.indexOf(status) !== -1) st.available++;

        // Calls in range — recorded on the lead whatever it was dispositioned as.
        const callAt = row[ix_('Last Call Start')], callBy = row[ix_('Last Call Agent')];
        if (callAt && dateInRange(callAt, cutoff) && inScope_(scope, callBy)) {
          totals.calls++;
          bump_(agents, callBy, 'calls', callAt);
        }

        // Dispositions in range, each dated and attributed by its own columns.
        DISPOSITION_METRICS.forEach(function(d) {
          if (status !== d[0]) return;
          // Fall back to the generic disposition columns. A disposition made in
          // Trellus arrives by webhook and writes Status/Status At/Status By,
          // never the per-disposition pair — so `!at` was true and the row was
          // skipped outright. Every sale marked in Trellus was therefore absent
          // from the SOLD tile, from the AP total, and from every agent's
          // numbers, while still leaving the dial pool and looking fine.
          const at = row[ix_(d[1])] || row[ix_('Status At')];
          const by = row[ix_(d[2])] || row[ix_('Status By')];
          if (!at || !dateInRange(at, cutoff) || !inScope_(scope, by)) return;
          st[d[3]]++;
          totals[d[4]]++;
          bump_(agents, by, d[4], at);
          if (d[0] === STATUS.SOLD) {
            const ap = Number(row[ix_('AP Amount')]) || 0;
            totals.ap += ap;
            if (by) { agents[by] = agents[by] || blankAgent_(by); agents[by].ap += ap; }
          }
        });

        if (status === STATUS.REVIEW) st.review++;
      });
    }
    perState[state] = st;
  });

  return {
    range: range || 'today',
    perState: perState,
    totals: totals,
    agents: Object.keys(agents).map(function(k) { return agents[k]; })
              .sort(function(a, b) { return b.sales - a.sales || b.calls - a.calls; })
  };
}

function getRangeCutoff(range) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate()); // start of today
  switch (range) {
    case 'today': return d;
    case 'week':
      const wd = new Date(d);
      wd.setDate(d.getDate() - d.getDay());
      return wd;
    case 'month': return new Date(now.getFullYear(), now.getMonth(), 1);
    case 'ytd': return new Date(now.getFullYear(), 0, 1);
    case 'all': return new Date(2000, 0, 1);
    default: return d;
  }
}

function dateInRange(val, cutoff) {
  if (!val) return false;
  const dt = (val instanceof Date) ? val : new Date(val);
  return dt.getTime() >= cutoff.getTime();
}

// Converts rows locked under a display name to the owner's id. Safe to run
// repeatedly, and safe to run while agents are dialling — a converted row is
// still recognised as theirs, because lockOwnerIsMe_ accepts either form.
//
// A name matching no user, or matching two, is left alone and reported. Those
// are the rows that would have been silently mis-attributed all along; releasing
// them is a judgement call, so this does not make it.
function backfillLockOwners() {
  const byName = {};
  usersAll_().forEach(function(u) {
    const k = String(u.name || '').trim().toLowerCase();
    if (!k) return;
    byName[k] = byName[k] ? 'AMBIGUOUS' : u.id;
  });

  const converted = {}, unmatched = {}, ambiguous = {};
  let rows = 0;

  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const range = sheet.getRange(2, COL['Locked By'], lr - 1, 1);
    const vals = range.getValues();
    let touched = 0;

    vals.forEach(function(r) {
      const v = String(r[0] || '').trim();
      if (!v) return;
      if (/^U\d+$/i.test(v)) return;                  // already an id
      rows++;
      const hit = byName[v.toLowerCase()];
      if (!hit)                { unmatched[v] = (unmatched[v] || 0) + 1; return; }
      if (hit === 'AMBIGUOUS') { ambiguous[v] = (ambiguous[v] || 0) + 1; return; }
      r[0] = hit;
      converted[v] = (converted[v] || 0) + 1;
      touched++;
    });

    if (touched) range.setValues(vals);               // one write per state
  });

  const fmt = function(o) {
    const k = Object.keys(o);
    return k.length ? k.map(function(n) { return n + ' \u00d7' + o[n]; }).join(', ') : 'none';
  };
  const msg = [
    'Name-keyed locks found: ' + rows,
    'Converted:  ' + fmt(converted),
    'Unmatched:  ' + fmt(unmatched) + '   (left as-is — no such user)',
    'Ambiguous:  ' + fmt(ambiguous) + '   (left as-is — two users share the name)'
  ].join('\n');
  Logger.log(msg);
  return msg;
}

// Widens every state sheet to the current schema and rewrites the header.
// Adding columns to LEAD_COLS does nothing until this has run — reads past the
// old width come back empty and writes land outside the sheet.
function migrateSchemaColumns() {
  const report = [];
  Object.keys(sheets_()).forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    if (!sheet) { report.push(state + ': no Leads tab'); return; }
    const had = sheet.getMaxColumns();
    if (had < LEAD_COLS.length) sheet.insertColumnsAfter(had, LEAD_COLS.length - had);
    sheet.getRange(1, 1, 1, LEAD_COLS.length)
         .setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#e8f0fe');
    report.push(state + ': ' + had + ' \u2192 ' + LEAD_COLS.length);
  });
  const msg = 'Schema now ' + LEAD_COLS.length + ' columns.\n' + report.join('\n');
  Logger.log(msg);
  return msg;
}

/**
 * The contactable leads of one batch, for Autopilot to work.
 *
 * Only rows the caller can see, only ones still dialable, and never a lead
 * someone is holding — pulling a lead into an email sequence while an agent has
 * it reserved means the prospect hears from both at once.
 */
function apiBatchLeads_(me, batchId) {
  if (!batchId) return { error: 'no batch' };
  const out = [];
  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    data.forEach(function(row) {
      if (String(row[ix_('Batch ID')] || '') !== batchId) return;
      if (String(row[ix_('Batch Status')] || '').toLowerCase() === 'removed') return;
      if (DIALABLE.indexOf(String(row[ix_('Status')] || '').toLowerCase()) === -1) return;
      if (row[ix_('Locked By')]) return;
      if (!canSee_(row, me)) return;
      out.push({
        leadId: String(row[ix_('Lead ID')] || ''),
        firstName: String(row[ix_('First Name')] || ''),
        lastName: String(row[ix_('Last Name')] || ''),
        email: String(row[ix_('Email')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        state: String(row[ix_('State')] || ''),
        source: String(row[ix_('Lead Source')] || '')
      });
    });
  });
  return { batchId: batchId, leads: out, count: out.length };
}

/**
 * Rewrites every stored phone number to ten digits.
 *
 * The sheet holds both shapes because vendors export both. Everything that
 * reads a number already copes — telHref, dupPhone and phoneKey_ each reduce to
 * a canonical form — but that is three separate places all remembering to be
 * careful, and the next person to write code touching a phone number will not
 * know they have to. This removes the class of problem rather than the
 * instances of it.
 *
 * Ten digits rather than eleven because that is what most of the data already
 * is and what vendors send. The readers keep their tolerance either way: a new
 * upload can still arrive in the other shape tomorrow.
 *
 *   normalizePhoneData()       // report, change nothing
 *   normalizePhoneData(true)   // apply
 */
function normalizePhoneData(confirm) {
  const report = [];
  let changed = 0, already = 0, odd = 0;
  const oddities = [];

  Object.keys(sheets_()).forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;

    const range = sheet.getRange(2, COL['Phone'], lr - 1, 1);
    const vals = range.getValues();
    let touched = 0;

    vals.forEach(function(r, i) {
      const raw = String(r[0] || '').trim();
      if (!raw) return;
      const d = raw.replace(/\D/g, '');
      let out;

      if (d.length === 10) out = d;
      else if (d.length === 11 && d.charAt(0) === '1') out = d.slice(1);
      else if (d.length > 11) out = (d.charAt(0) === '1' ? d.substr(1, 10) : d.substr(0, 10));
      else {
        // Too short to be a US number. Left exactly as found and reported —
        // guessing at a broken number is worse than leaving it visible.
        odd++;
        if (oddities.length < 10) oddities.push(code + ' row ' + (i + 2) + ': ' + raw);
        return;
      }

      if (out === raw) { already++; return; }
      r[0] = out;
      touched++;
      changed++;
    });

    if (touched) {
      report.push(code + ': ' + touched);
      if (confirm) {
        // Text format first. Writing a bare number into a numeric cell drops the
        // leading digit on anything Sheets decides looks like a number.
        range.setNumberFormat('@');
        range.setValues(vals);
      }
    }
  });

  const msg = [
    (confirm ? 'NORMALISED' : 'WOULD NORMALISE') + ' ' + changed + ' numbers to ten digits',
    '  already correct: ' + already,
    '  changed:         ' + changed + (report.length ? '  (' + report.join(', ') + ')' : ''),
    '  left alone:      ' + odd + ' too short to be a US number',
    oddities.length ? '\n' + oddities.join('\n') : '',
    confirm ? '' : '\nNothing written. Re-run as normalizePhoneData(true).'
  ].join('\n');
  Logger.log(msg);
  return msg;
}

/** The editor's Run button passes no arguments, so this applies it. */
function normalizePhoneDataRun() {
  return normalizePhoneData(true);
}

/**
 * How many stored numbers the old dialler would have sent abroad.
 *
 * The bug only affected numbers stored as ten digits: "4402415268" became
 * +44 0241 5268, the United Kingdom. A number stored with its leading 1 —
 * "12163335916" — produced +1 216 333 5916 and dialled correctly, which is why
 * the ten wrong-number leads from 24 August turned out to be genuine.
 *
 * This counts both shapes so the real exposure is known rather than guessed.
 */
function misdialExposure() {
  const tally = { ten: 0, eleven: 0, other: 0, sample: [] };
  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const nums = sheet.getRange(2, COL['Phone'], lr - 1, 1).getValues();
    nums.forEach(function(r, i) {
      const d = String(r[0] || '').replace(/\D/g, '');
      if (!d) return;
      if (d.length === 10) {
        tally.ten++;
        if (tally.sample.length < 8) {
          tally.sample.push(state + ' row ' + (i + 2) + '  ' + d +
                            '  would have dialled +' + d.slice(0, 3) + '\u2026');
        }
      } else if (d.length === 11 && d.charAt(0) === '1') tally.eleven++;
      else tally.other++;
    });
  });
  const total = tally.ten + tally.eleven + tally.other;
  const msg = [
    'Stored phone shapes across every state sheet:',
    '  ten digits   ' + tally.ten + '   <- these misdialled internationally',
    '  1 + ten      ' + tally.eleven + '   dialled correctly all along',
    '  anything else ' + tally.other,
    '  total        ' + total,
    '',
    tally.ten ? 'Examples of what went abroad:' : 'Nothing was affected.',
    tally.sample.join('\n')
  ].join('\n');
  Logger.log(msg);
  return msg;
}

/**
 * Undoes wrong-number dispositions caused by the international dialling bug.
 *
 * Until 2026-08-24 every tel: link prefixed a bare "+" to a ten-digit number,
 * so the phone read the area code as a country code — (216) dialled Tunisia,
 * (440) the United Kingdom, (220) Gambia. Agents heard the wrong person, or
 * nobody, and marked the lead as a wrong number. The numbers were fine.
 *
 * CHECK THE NUMBERS BEFORE RESTORING. Only leads stored as ten digits were
 * misdialled; one stored as 1 + ten digits dialled correctly, so a wrong number
 * on one of those is genuine and restoring it puts a dead number back in the
 * pool. Run misdialExposure() first to see which shape your data is in.
 *
 * Call with no arguments to see what would change. Nothing is written until
 * confirm is true.
 *
 *   restoreWrongNumbers()                          // list them
 *   restoreWrongNumbers('2026-08-24')              // list that day only
 *   restoreWrongNumbers('2026-08-24', '', true)    // actually restore
 */
function restoreWrongNumbers(onDate, agentName, confirm) {
  const day   = String(onDate || '').trim();
  const who   = String(agentName || '').trim().toLowerCase();
  const found = [];

  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();

    data.forEach(function(row, i) {
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.WRONG) return;
      const at = String(row[ix_('Wrong Number Date')] || '');
      const by = String(row[ix_('Wrong Number Agent')] || '');
      if (day && at.indexOf(day) !== 0) return;
      if (who && by.toLowerCase() !== who) return;

      found.push({
        state: state, rowIndex: i + 2,
        name: String(row[ix_('Name')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        by: by, at: at
      });
    });
  });

  if (confirm) {
    found.forEach(function(f) {
      const sheet = SpreadsheetApp.openById(sheets_()[f.state]).getSheetByName('Leads');
      // Back to the pool, and the wrong-number stamps cleared so the stats stop
      // counting them. Attempts is left alone — the dial did happen.
      writeCells_(sheet, f.rowIndex, {
        'Status': STATUS.NEW,
        'Status Reason': 'Restored — misdialled internationally by the CRM',
        'Status At': stamp_(),
        'Wrong Number Date': '',
        'Wrong Number Agent': '',
        'Locked By': '', 'Locked At': '', 'Call Open At': ''
      });
    });
    invalidateStates_(null);
    recountStates();
  }

  const lines = found.map(function(f) {
    return '  ' + f.state + ' row ' + f.rowIndex + '  ' +
           (f.name || '(no name)') + '  ' + f.phone + '  by ' + f.by + '  ' + f.at;
  });
  const msg = (confirm ? 'RESTORED ' : 'WOULD RESTORE ') + found.length +
              ' wrong-number leads' +
              (day ? ' from ' + day : '') + (who ? ' by ' + agentName : '') + '\n' +
              lines.join('\n') +
              (confirm ? '' : '\n\nNothing written. Re-run with confirm = true to apply.');
  Logger.log(msg);
  return msg;
}

/**
 * Records an appointment booked outside the CRM — today that means Appointment
 * Autopilot, after a prospect picked a time by email.
 *
 * Deliberately a callback rather than anything new. A callback already does
 * every part of what is wanted: Status takes the lead out of the dialable pool,
 * Scheduled By puts it in that agent's My Callbacks, and Callback Hold Until
 * gives them first claim for 72 hours past the appointment, which getLeads
 * already honours. Inventing a second kind of hold would mean two mechanisms
 * that have to agree forever.
 *
 * Not the dial lock. That is a dial-session reservation and releaseStale_ frees
 * it after fifteen idle minutes — it would be gone long before the appointment.
 */
function apiBookCallback_(me, body) {
  const leadId = String(body.leadId || '').trim().toUpperCase();
  if (!leadId) return { error: 'no leadId' };
  const at = String(body.startsAt || '').trim();
  const m = at.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return { error: 'startsAt must be yyyy-MM-ddTHH:mm' };

  const found = leadRowById_(leadId);
  if (!found) return { error: 'not_found' };
  const row = found.sheet.getRange(found.rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
  if (!canSee_(row, me)) return { error: 'not_permitted' };

  const status = String(row[ix_('Status')] || '').toLowerCase();
  if (status === STATUS.SOLD || status === STATUS.ARCHIVED || status === STATUS.REMOVED) {
    return { error: 'lead is ' + status };
  }

  const dateVal = m[2] + '/' + m[3] + '/' + m[1];
  const timeVal = m[4] + ':' + m[5];
  const now = stamp_();

  // The agent who booked it owns it from here. A lead someone has an
  // appointment with should not stay in anyone else's pool.
  const write = {
    'Status': STATUS.CALLBACK,
    'Status At': now,
    'Status By': me.name || me.email,
    'Status Reason': 'Appointment booked by email',
    'Callback Date': dateVal,
    'Callback Time': timeVal,
    'Scheduled By': me.name || '',
    'Scheduled Date': now,
    'Callback Hold Until': holdUntil_(dateVal, timeVal),
    'Owner ID': me.id || row[ix_('Owner ID')],
    'Visibility': VISIBILITY.EXCLUSIVE,
    // Any dial reservation is stale the moment this lead has an appointment.
    'Locked By': '', 'Locked At': '', 'Call Open At': ''
  };
  writeCells_(found.sheet, found.rowIndex, write);

  // Text, or Sheets reads the date in its own timezone and shifts it a day.
  found.sheet.getRange(found.rowIndex, COL['Callback Date']).setNumberFormat('@').setValue(dateVal);
  found.sheet.getRange(found.rowIndex, COL['Callback Time']).setNumberFormat('@').setValue(timeVal);

  invalidateStates_(me);
  logActivity_(me, 'autopilotBooking', leadId + ' — ' + dateVal + ' ' + timeVal, found.state);
  return { success: true, leadId: leadId, state: found.state,
           date: dateVal, time: timeVal, owner: me.name };
}

// ══════════════════════════════════════════════════════════════════
// TRELLUS RECEIVER
//
// Trellus takes over the call button, places the call, and posts the result
// back. They post from a browser extension with an Authorization header, which
// forces a CORS preflight that Apps Script cannot answer — there is no doOptions.
// So a Cloudflare Worker sits in front, answers the preflight, checks the bearer
// token and forwards here. This endpoint therefore trusts its caller and must
// never be given out directly; the Worker URL is what Trellus receives.
//
// Retries are expected. Every event carries a session id, and the same session
// is applied once and then acknowledged, so a duplicate delivery is a no-op
// rather than a second disposition on the same lead.
// ══════════════════════════════════════════════════════════════════

const TRELLUS_SHARED_SECRET_PROP = 'TRELLUS_SECRET';
const PROCESSED_TAB = 'ProcessedEvents';

// Trellus's outcome vocabulary → ours. Anything unrecognised is recorded as a
// call and left for a human, rather than guessed into a disposition that takes
// the lead out of the pool.
const TRELLUS_OUTCOMES = {
  // A disposition — the lead leaves the dialable pool.
  'sale': STATUS.SOLD, 'sold': STATUS.SOLD,
  'not_interested': STATUS.DCID, 'dnc': STATUS.DCID, 'do_not_call': STATUS.DCID,
  'crash_out': STATUS.DCID,        // our own word for DCID; Trellus asked
  'wrong_number': STATUS.WRONG, 'bad_number': STATUS.WRONG,
  'callback': STATUS.CALLBACK, 'scheduled': STATUS.CALLBACK,

  // Call recorded, lead stays dialable.
  'no_answer': '', 'voicemail': '', 'busy': '', 'failed': '', 'abandoned': '',

  // Trellus reached something that was not the prospect. Confirmed with them
  // 2026-08-25: record the call, leave the lead dialable, unless the rep picked
  // a manual disposition — in which case they send that instead and it wins.
  'menu': '', 'screener': '', 'gatekeeper': '', 'other_answered': '',

  // Their native values, in case their adapter ever passes one through
  // untranslated. Cheap insurance: without these a raw NO_ANSWER_VM_MATCH would
  // be flagged for a human on every no-answer call.
  'no_answer_vm_match': '', 'left_voicemail': ''
};

// ══════════════════════════════════════════════════════════════════
// WHO ALREADY HAS TRELLUS
//
// Kept on the server, not in localStorage, because the question is about a
// person and not a browser — an agent who dials from the office desktop and
// their laptop is one agent, and should not be pitched a product they own the
// moment they sign in somewhere new.
//
// Two ways in. `has` is set automatically the first time any Trellus event
// arrives for them, which is proof rather than a claim. `dismissed` is the
// agent saying so themselves, or the extension announcing itself on the page.
// ══════════════════════════════════════════════════════════════════

const TRELLUS_USERS_PROP = 'TRELLUS_USERS';

function trellusFlags_() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties()
             .getProperty(TRELLUS_USERS_PROP) || '{}');
  } catch (e) { return {}; }
}

function markTrellusUser_(userId, patch) {
  if (!userId) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const all = trellusFlags_();
    // Already recorded the same way — skip the write. This runs on every
    // Trellus event, and a property write per dial is pure waste.
    const cur = all[userId] || {};
    let same = true;
    Object.keys(patch).forEach(function(k) { if (cur[k] !== patch[k]) same = false; });
    if (same) return;
    all[userId] = Object.assign(cur, patch);
    props.setProperty(TRELLUS_USERS_PROP, JSON.stringify(all));
  } catch (e) { /* never break a dial over an upsell flag */ }
}

function hasTrellus_(user) {
  if (!user || !user.id) return true;      // unknown user: say nothing
  const f = trellusFlags_()[user.id];
  return !!(f && (f.has || f.dismissed));
}

// The extension announced itself, or the agent said they already have it.
function actionTrellusOwned(me, body) {
  // Never auth_required. This records that somebody owns the dialer so they
  // stop being pitched it — and the client treats auth_required from anything
  // as a dead session. An agent whose Users record cannot be resolved was
  // therefore signed out mid-call by the upsell, which the extension pokes on
  // every message it sends. A cosmetic feature must not be able to do that.
  if (!me || !me.id) return { success: true, ignored: 'no user record' };
  markTrellusUser_(me.id, String(body && body.how) === 'detected'
    ? { has: true, at: stamp_() }
    : { dismissed: true, at: stamp_() });
  return { success: true };
}

/**
 * Marks everyone who has already dialled through Trellus, so the upsell never
 * reaches them.
 *
 * The flag is only set as events arrive, which means every rep already using
 * the dialer would have been pitched it once more — including the one with six
 * hundred dials on record. This reads the history instead.
 *
 * Two sources. ProcessedEvents is the definitive one: every webhook event ever
 * received, with the rep's address. The lead rows are the backstop, because a
 * disposition made in Trellus leaves "Trellus:" in Status Reason and the agent
 * in Status By — which survives even if ProcessedEvents was trimmed.
 *
 * Pass a map for any address that is not in the Users sheet:
 *   backfillTrellusOwners({ 'ibrahimmubarak793@gmail.com': 'Ibrahim Mubarak' })
 */
function backfillTrellusOwners(mapping) {
  const map = {};
  Object.keys(mapping || {}).forEach(function(k) {
    map[String(k).trim().toLowerCase()] = String(mapping[k]).trim().toLowerCase();
  });

  // Both indexes built once, up front. usersAll_ re-reads the Users sheet on
  // every call and does not cache, so resolving per row meant a sheet read per
  // row — thousands of them against ProcessedEvents, which is exactly how this
  // hit the six-minute execution limit the first time it ran.
  const users = usersAll_();
  const byName = {}, byEmail = {};
  users.forEach(function(u) {
    byName[String(u.name || '').trim().toLowerCase()] = u;
    if (u.email) byEmail[String(u.email).trim().toLowerCase()] = u;
  });

  const resolve = function(v) {
    const s = String(v || '').trim().toLowerCase();
    if (!s) return null;
    if (s.indexOf('@') !== -1) {
      if (byEmail[s]) return byEmail[s];
      const mappedName = map[s];
      return mappedName ? (byName[mappedName] || null) : null;
    }
    return byName[s] || null;
  };

  const found = {}, unresolved = {};
  const note = function(v) {
    const u = resolve(v);
    if (u) { found[u.id] = u.name; return; }
    const s = String(v || '').trim();
    if (s && s.toLowerCase() !== 'trellus') unresolved[s] = (unresolved[s] || 0) + 1;
  };

  // 1. Every event we have ever received.
  const sh = processedTab_();
  const lr = sh.getLastRow();
  let events = 0;
  if (lr >= 2) {
    sh.getRange(2, 5, lr - 1, 1).getValues().forEach(function(r) {
      events++;
      note(String(r[0] || '').replace('(unattributed)', '').trim());
    });
  }

  // 2. Dispositions the webhook wrote, still visible on the lead.
  let rows = 0;
  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n < 2) return;
    sheet.getRange(2, 1, n - 1, LEAD_COLS.length).getValues().forEach(function(row) {
      if (String(row[ix_('Status Reason')] || '').indexOf('Trellus') !== 0) return;
      rows++;
      note(row[ix_('Status By')]);
    });
  });

  Object.keys(found).forEach(function(id) { markTrellusUser_(id, { has: true }); });

  const L = ['BACKFILL — who has already dialled through Trellus', ''];
  L.push('Scanned ' + events + ' event(s) and ' + rows + ' Trellus-dispositioned lead(s).');
  L.push('');
  L.push('Marked as owners — they will not see the upsell again:');
  const names = Object.keys(found).map(function(id) { return found[id]; }).sort();
  if (!names.length) L.push('   nobody');
  names.forEach(function(n) { L.push('   ' + n); });

  if (Object.keys(unresolved).length) {
    L.push('');
    L.push('Could not resolve these to a user — they will still be pitched:');
    Object.keys(unresolved).forEach(function(k) {
      L.push('   ' + unresolved[k] + '   ' + k);
    });
    L.push('');
    L.push('Add them to Users, or pass a map:');
    L.push('   backfillTrellusOwners({"' + Object.keys(unresolved)[0] + '": "Their Name"})');
  }

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

// Admin view of who is being pitched and who is not.
function trellusOwnership() {
  const flags = trellusFlags_();
  const L = ['TRELLUS OWNERSHIP', ''];
  usersAll_().forEach(function(u) {
    const f = flags[u.id] || {};
    L.push('   ' + (u.name + '                    ').slice(0, 22) +
           (f.has ? 'owns it (seen dialling)'
                  : f.dismissed ? 'said they own it'
                  : 'being pitched'));
  });
  const out = L.join('\n');
  Logger.log(out);
  return out;
}

// ══════════════════════════════════════════════════════════════════
// TRELLUS DIAGNOSTICS — run from the editor, read the log.
// ══════════════════════════════════════════════════════════════════

/**
 * Why dispositions look like they are going missing.
 *
 * Three different things produce that complaint and only one of them is
 * Trellus's, so the point of this is to separate them before anybody is asked
 * to debug anything:
 *
 *   applied            the disposition landed — nothing wrong
 *   call recorded      Trellus said no_answer/voicemail/screener, which by
 *                      design records the call and leaves the lead dialable
 *   unknown outcome    a word we do not map — needs their vocabulary
 *   attributed to an email rather than an agent — a rep whose Trellus address
 *                      is not their CRM address; invisible to their manager
 *   called, no event   the lead shows a Trellus call but no event ever
 *                      arrived — genuinely theirs to explain
 */
/**
 * Every call on one lead, with the Trellus session id for each.
 *
 * The recording lives in Trellus, not here. What this gives you is the session
 * id, which is how you find it over there — and the full event history, which
 * is how you tell a hang-up and a redial apart when they happened minutes
 * apart and look identical on the lead row.
 *
 *   findCalls('Michael Jaichne')     name, any part, case-insensitive
 *   findCalls('8033602329')          or the number
 */
/**
 * Why one person keeps getting signed out and nobody else does.
 *
 * Nine handlers answer `auth_required` when the Users lookup comes back empty
 * for them, and one of those additionally requires an id. None of that means
 * the session is bad — an agent can sign in perfectly well through the legacy
 * Agents sheet and then fail every one of those calls, because login and the
 * handlers do not look the person up the same way.
 *
 * So this walks the same path the server does, for one person, and reports
 * where it diverges.
 *
 *   whoIs('teri')
 */
/**
 * What actually refused people, and how often. Run after a bad day.
 *
 *   authFailures()      last 24 hours
 *   authFailures(72)    last three days
 */
function authFailures(hours) {
  const back = Number(hours) || 24;
  const cutoff = Date.now() - back * 3600000;
  const sh = authSS_().getSheetByName('AuthFailures');
  if (!sh || sh.getLastRow() < 2) {
    const none = 'No AuthFailures tab yet, or nothing in it. Nobody has been refused since this shipped.';
    Logger.log(none); return none;
  }
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues()
    .filter(function(r) { const t = parseStamp_(r[0]); return !t || t >= cutoff; });

  const byReason = {}, byPerson = {};
  rows.forEach(function(r) {
    const reason = String(r[1] || '').replace(/expired \d+ min ago/, 'expired');
    byReason[reason] = (byReason[reason] || 0) + 1;
    const who = String(r[2] || '(unknown)');
    byPerson[who] = byPerson[who] || {};
    byPerson[who][reason] = (byPerson[who][reason] || 0) + 1;
  });

  const L = ['AUTH FAILURES — last ' + back + ' hours', '', 'Total: ' + rows.length, ''];
  Object.keys(byReason).sort(function(a, b) { return byReason[b] - byReason[a]; })
    .forEach(function(k) { L.push('   ' + (byReason[k] + '     ').slice(0, 6) + k); });
  L.push('');
  L.push('By person:');
  Object.keys(byPerson).forEach(function(w) {
    L.push('   ' + w);
    Object.keys(byPerson[w]).forEach(function(r) {
      L.push('      ' + byPerson[w][r] + '   ' + r);
    });
  });
  L.push('');
  L.push('"no token sent" is usually harmless — a page loading before sign-in.');
  L.push('"expired" is the session simply running out; twelve hours is the life.');
  L.push('"signature mismatch" or "findAgent_ returned nothing" would be real bugs.');
  const out = L.join('\n');
  Logger.log(out);
  return out;
}

/**
 * What a batch of leads actually is, and whether the numbers can still be
 * dialled.
 *
 * Two separate problems turn up together. Leads get tagged with a source they
 * did not come from — a file labelled one thing carrying another vendor's
 * data — and aged data carries numbers that were disconnected years ago. The
 * dialer reports the second as "the phone network recently reported the
 * destination number as not found", which reads as a dialer fault and is not.
 *
 * NANP rules settle the difference. A number that breaks them was never
 * dialable and is a data problem. A number that is structurally fine but dead
 * is a lead-age problem, and no amount of fixing the CRM will help.
 *
 *   auditSource('Tony Leads')      any part of the source, case-insensitive
 *   auditSource('')                every source, summarised
 */
/**
 * Why a stack came back smaller than it should have.
 *
 * getLeads asks for a hundred and fifty and hands back whatever survives six
 * filters. When an agent gets fifty-five the useful question is which filter
 * ate the rest, and the answer is almost never the same twice: a pool running
 * dry looks identical from the dialer to a pool held by somebody else, or to
 * one where every lead was called in the last fifteen minutes.
 *
 * Counts the same way getLeads does, and reports each filter separately.
 *
 *   poolDepth('AZ')     one state
 *   poolDepth()         every active state
 */
function poolDepth(stateCode, agentName) {
  const want = String(stateCode || '').trim().toUpperCase();
  const codes = want ? [want] : activeStates_();
  const me = agentName ? userByName_(agentName) : null;
  const L = ['POOL DEPTH' + (agentName ? ' — as ' + agentName : '') + '', ''];

  codes.forEach(function(code) {
    if (!sheets_()[code]) { L.push(code + ' — no such state'); return; }
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) { L.push(code + ' — empty'); return; }

    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    const now = Date.now();
    const c = { total: 0, notDialable: 0, locked: 0, cooldown: 0, cbHold: 0,
                free: 0, byStatus: {}, holders: {} };

    data.forEach(function(row) {
      c.total++;
      const st = String(row[ix_('Status')] || '').toLowerCase() || '(new)';
      c.byStatus[st] = (c.byStatus[st] || 0) + 1;

      if (DIALABLE.indexOf(String(row[ix_('Status')] || '').toLowerCase()) === -1) {
        c.notDialable++; return;
      }
      const lockedBy = String(row[ix_('Locked By')] || '').trim();
      if (lockedBy) {
        c.locked++;
        const who = /^U\d+$/i.test(lockedBy) ? ((userById_(lockedBy) || {}).name || lockedBy) : lockedBy;
        c.holders[who] = (c.holders[who] || 0) + 1;
        return;
      }
      const lastCall = parseStamp_(row[ix_('Last Call Start')]);
      if (lastCall && now - lastCall < REDIAL_COOLDOWN_MS) { c.cooldown++; return; }

      const hold = parseStamp_(row[ix_('Callback Hold Until')]);
      if (hold && now < hold) { c.cbHold++; return; }

      c.free++;
    });

    L.push(code + '   ' + c.total + ' leads');
    L.push('   a fresh stack would get : ' + Math.min(c.free, RESERVE_SIZE) +
           (c.free < RESERVE_SIZE ? '   <-- the pool is the limit, not the CRM' : ''));
    L.push('   free to reserve         : ' + c.free);
    L.push('   already dispositioned   : ' + c.notDialable);
    L.push('   held by an agent        : ' + c.locked +
           (Object.keys(c.holders).length
             ? '   (' + Object.keys(c.holders).map(function(h) {
                 return h + ' ' + c.holders[h]; }).join(', ') + ')' : ''));
    L.push('   called in last 15 min   : ' + c.cooldown + '   (redial cooldown)');
    L.push('   on a callback hold      : ' + c.cbHold);
    L.push('   by status               : ' + Object.keys(c.byStatus).sort().map(function(s) {
      return s + ' ' + c.byStatus[s]; }).join(', '));
    L.push('');
  });

  L.push('Held leads come back on their own: a stack with nothing dialled for an');
  L.push('hour is released, and sweepLocks runs the rules every fifteen minutes.');
  L.push('Cooldown clears by itself. Dispositioned leads do not come back.');

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

function userByName_(name) {
  const n = String(name || '').trim().toLowerCase();
  const all = usersAll_();
  for (let i = 0; i < all.length; i++) {
    if (String(all[i].name || '').trim().toLowerCase() === n) return all[i];
  }
  return null;
}

function auditSource(needle) {
  const q = String(needle || '').trim().toLowerCase();
  const L = [q ? 'LEAD AUDIT — source containing "' + needle + '"' : 'LEAD AUDIT — every source', ''];

  const bySource = {};
  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues().forEach(function(row) {
      const src = String(row[ix_('Lead Source')] || '(none)');
      if (q && src.toLowerCase().indexOf(q) === -1) return;
      const b = bySource[src] = bySource[src] || {
        n: 0, bad: 0, dialable: 0, worked: 0, oldest: null, newest: null,
        states: {}, samples: [], badSamples: []
      };
      b.n++;
      b.states[code] = (b.states[code] || 0) + 1;

      const phone = phoneKey_(row[ix_('Phone')]);
      const why = nanpProblem_(phone);
      if (why) {
        b.bad++;
        if (b.badSamples.length < 5) {
          b.badSamples.push(String(row[ix_('Phone')] || '(blank)') + ' — ' + why);
        }
      }
      const st = String(row[ix_('Status')] || '').toLowerCase();
      if (DIALABLE.indexOf(st) !== -1) b.dialable++;
      if (Number(row[ix_('Attempts')]) || 0) b.worked++;

      const added = parseStamp_(row[ix_('Date Added')]);
      if (added) {
        if (!b.oldest || added < b.oldest) b.oldest = added;
        if (!b.newest || added > b.newest) b.newest = added;
      }
      if (b.samples.length < 3) {
        const extra = String(row[ix_('Extra Data')] || '');
        if (extra) b.samples.push(extra.slice(0, 160));
      }
    });
  });

  const names = Object.keys(bySource).sort(function(a, b) { return bySource[b].n - bySource[a].n; });
  if (!names.length) { L.push('  Nothing matched.'); const o = L.join('\n'); Logger.log(o); return o; }

  names.forEach(function(src) {
    const b = bySource[src];
    const pct = b.n ? Math.round(b.bad / b.n * 100) : 0;
    L.push(src);
    L.push('   leads         : ' + b.n + '   (' + Object.keys(b.states).map(function(s) {
      return s + ' ' + b.states[s]; }).join(', ') + ')');
    L.push('   still dialable: ' + b.dialable + '      ever dialled: ' + b.worked);
    L.push('   bad numbers   : ' + b.bad + '  (' + pct + '% — structurally impossible, never dialable)');
    b.badSamples.forEach(function(s) { L.push('        ' + s); });
    if (b.oldest) {
      L.push('   uploaded      : ' + fmtDateTime(new Date(b.oldest)) +
             (b.newest && b.newest !== b.oldest ? '  to  ' + fmtDateTime(new Date(b.newest)) : ''));
    }
    b.samples.forEach(function(s) { L.push('   vendor data   : ' + s); });
    L.push('');
  });

  L.push('A structurally bad number was never callable — that is the vendor\'s');
  L.push('problem and worth a refund request. A valid number that is dead is');
  L.push('simply old data, and nothing here can revive it.');
  L.push('');
  L.push('To retag a mislabelled batch:  retagSource("old name", "new name")');

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

/**
 * Why a number could never be dialled, or '' if it is structurally fine.
 * Being valid here says nothing about whether it is still connected.
 */
function nanpProblem_(digits) {
  const d = String(digits || '');
  if (!d) return 'blank';
  if (d.length !== 10) return d.length + ' digits';
  const area = d.slice(0, 3), exch = d.slice(3, 6);
  if (area.charAt(0) === '0' || area.charAt(0) === '1') return 'area code starts ' + area.charAt(0);
  if (exch.charAt(0) === '0' || exch.charAt(0) === '1') return 'exchange starts ' + exch.charAt(0);
  if (area.charAt(1) === '9' && area.charAt(2) === '9') return area + ' is reserved';
  if (exch.slice(1) === '11') return exch + ' is an N11 service code';
  if (area.slice(1) === '11') return area + ' is an N11 service code';
  if (/^(\d)\1{9}$/.test(d)) return 'all the same digit';
  if (d === '1234567890' || d === '0123456789') return 'placeholder';
  return '';
}

/**
 * Rename a lead source across every state. For a batch that arrived carrying
 * the wrong label.
 *
 *   retagSource('Goat Vet T-1', 'Tony Leads 11.05.24 (aged 2023)')
 */
function retagSource(from, to) {
  const a = String(from || '').trim(), b = String(to || '').trim();
  if (!a || !b) return 'retagSource("existing source", "new source")';

  let changed = 0;
  const detail = [];
  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const range = sheet.getRange(2, COL['Lead Source'], lr - 1, 1);
    const vals = range.getValues();
    let n = 0;
    vals.forEach(function(r) {
      if (String(r[0] || '').trim() === a) { r[0] = b; n++; }
    });
    if (n) { range.setValues(vals); changed += n; detail.push(code + ':' + n); }
  });
  const msg = 'Retagged ' + changed + ' lead(s) from "' + a + '" to "' + b + '"' +
              (detail.length ? '  [' + detail.join(', ') + ']' : '') +
              (changed ? '' : '\nNo exact match. Run auditSource("") to see the source names as stored.');
  Logger.log(msg);
  return msg;
}

function whoIs(needle) {
  const q = String(needle || '').trim().toLowerCase();
  if (!q) {
    // Logged, not just returned. Run from the editor's dropdown there is no
    // argument and no return value on screen, so a bare return looked like the
    // function had done nothing at all.
    const msg = 'whoIs needs a name or an email.\n' +
                'Run it from a wrapper:\n' +
                '   function checkTeri() { Logger.log(whoIs("teri")); }';
    Logger.log(msg);
    return msg;
  }
  const L = ['WHO IS "' + needle + '"', ''];

  const users = usersAll_().filter(function(u) {
    return String(u.name || '').toLowerCase().indexOf(q) !== -1 ||
           String(u.email || '').toLowerCase().indexOf(q) !== -1;
  });

  L.push('Users sheet — ' + users.length + ' match:');
  if (!users.length) L.push('   NONE. Every handler needing a Users record will refuse them.');
  users.forEach(function(u) {
    L.push('   row ' + u.row + '   id "' + u.id + '"' + (u.id ? '' : '   <-- BLANK'));
    L.push('      email  ' + u.email);
    L.push('      name   ' + u.name);
    L.push('      role   ' + u.role + '      status ' + u.status +
           (u.status === 'active' ? '' : '   <-- NOT ACTIVE, session checks fail'));
    L.push('      path   ' + (u.path || '(none)'));
  });

  // The legacy sheet is the one that lets someone sign in without a Users row.
  L.push('');
  try {
    const sh = authSS_().getSheetByName(AGENTS_SHEET);
    const lr = sh ? sh.getLastRow() : 0;
    const rows = lr >= 2 ? sh.getRange(2, 1, lr - 1, 5).getValues() : [];
    const legacy = rows.filter(function(r) {
      return String(r[0] || '').toLowerCase().indexOf(q) !== -1 ||
             String(r[1] || '').toLowerCase().indexOf(q) !== -1;
    });
    L.push('Legacy Agents sheet — ' + legacy.length + ' match:');
    legacy.forEach(function(r) { L.push('   ' + r.slice(0, 4).join('  |  ')); });
    if (legacy.length && !users.length) {
      L.push('   ^ THIS IS THE PROBLEM. They can sign in through here, and then');
      L.push('     every handler that needs a Users record refuses them.');
    }
  } catch (e) { L.push('Legacy Agents sheet — unreadable (' + e.message + ')'); }

  // Now the actual path, per email.
  L.push('');
  L.push('What the server does with each address:');
  const emails = {};
  users.forEach(function(u) { emails[u.email] = true; });
  Object.keys(emails).forEach(function(e) {
    const byEmail = userByEmail_(e);
    const agent = findAgent_(e);
    L.push('   ' + e);
    L.push('      findAgent_    : ' + (agent ? 'found, status ' + agent.status : 'NOT FOUND — cannot sign in'));
    L.push('      userByEmail_  : ' + (byEmail ? 'found, id "' + byEmail.id + '"'
                                               : 'NULL — nine handlers answer auth_required'));
    L.push('      id present    : ' + (byEmail && byEmail.id ? 'yes' :
             'NO — actionTrellusOwned refuses, and the dialer calls it on every extension message'));
  });

  L.push('');
  L.push('Handlers that refuse when the Users lookup is empty: getSold, statLeads,');
  L.push('leadById, actionCompleteSale, actionAddOutsideSale, myBatches,');
  L.push('apiBookCallback, actionTrellusOwned. The client treats any of those as');
  L.push('a dead session.');

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

function findCalls(needle) {
  const q = String(needle || '').trim().toLowerCase();
  if (!q) {
    const msg = 'findCalls needs a name or a phone number.\n' +
                'Run it from a wrapper:\n' +
                '   function checkLead() { Logger.log(findCalls("dejohn")); }';
    Logger.log(msg);
    return msg;
  }
  const qDigits = q.replace(/\D/g, '');

  const L = ['CALLS FOR "' + needle + '"', ''];
  const hits = [];

  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n < 2) return;
    sheet.getRange(2, 1, n - 1, LEAD_COLS.length).getValues().forEach(function(row, i) {
      const name = String(row[ix_('Name')] || '');
      const phone = phoneKey_(row[ix_('Phone')]);
      const nameHit = name.toLowerCase().indexOf(q) !== -1;
      const phoneHit = qDigits.length >= 7 && phone.indexOf(qDigits) !== -1;
      if (!nameHit && !phoneHit) return;
      hits.push({ state: code, rowIndex: i + 2, row: row,
                  leadId: String(row[ix_('Lead ID')] || '').toUpperCase() });
    });
  });

  if (!hits.length) {
    L.push('No lead matched. Try fewer letters, or the phone number.');
    const out = L.join('\n'); Logger.log(out); return out;
  }

  // One read of the event log for all of them.
  const sh = processedTab_();
  const lr = sh.getLastRow();
  const events = lr >= 2 ? sh.getRange(2, 1, lr - 1, 6).getValues() : [];

  hits.forEach(function(h) {
    const r = h.row;
    L.push(h.leadId + '   ' + String(r[ix_('Name')] || '') +
           '   ' + formatPhoneLike_(r[ix_('Phone')]) +
           '   ' + h.state + ' row ' + h.rowIndex);
    L.push('   status    : ' + (String(r[ix_('Status')] || '') || '(dialable)') +
           (r[ix_('Status At')] ? '  at ' + fmtDateTime(r[ix_('Status At')]) : '') +
           (r[ix_('Status By')] ? '  by ' + r[ix_('Status By')] : ''));
    L.push('   attempts  : ' + (Number(r[ix_('Attempts')]) || 0));
    L.push('   last call : ' + (fmtDateTime(r[ix_('Last Call Start')]) || '—') +
           '  by ' + (String(r[ix_('Last Call Agent')] || '') || '—') +
           (r[ix_('Last Call Duration')] ? '  (' + r[ix_('Last Call Duration')] + ')' : ''));

    const mine = events.filter(function(e) {
      return String(e[2] || '').toUpperCase() === h.leadId;
    });
    L.push('');
    L.push('   Trellus events — ' + mine.length + ':');
    if (!mine.length) L.push('      none recorded');
    mine.forEach(function(e) {
      // Key is "call.completed:<session_id>" — the part after the colon is what
      // Trellus knows the call by.
      const key = String(e[0] || '');
      const session = key.indexOf(':') !== -1 ? key.slice(key.indexOf(':') + 1) : key;
      L.push('      ' + fmtDateTime(e[1]) +
             '   session ' + session +
             '   outcome "' + String(e[3] || '') + '"' +
             '   -> ' + String(e[5] || '') +
             '   rep ' + String(e[4] || ''));
    });
    L.push('');
  });

  L.push('The recording is in Trellus, not here. Search their call history for');
  L.push('the session id, or for the number at that timestamp.');

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

// Display only. phoneKey_ strips to digits for matching; this puts it back into
// something a human reads at a glance.
function formatPhoneLike_(v) {
  const d = phoneKey_(v);
  if (d.length !== 10) return String(v || '');
  return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
}

function auditTrellusDispositions(days) {
  const back = Number(days) || 7;
  const cutoff = Date.now() - back * 86400000;
  const sh = processedTab_();
  const lr = sh.getLastRow();

  const byResult = {}, unknown = {}, unattributed = {};
  const seenLeadIds = {};
  let events = 0;

  if (lr >= 2) {
    sh.getRange(2, 1, lr - 1, 6).getValues().forEach(function(r) {
      const at = parseStamp_(r[1]);
      if (at && at < cutoff) return;
      events++;
      seenLeadIds[String(r[2] || '').toUpperCase()] = true;
      const res = String(r[5] || '');
      byResult[res] = (byResult[res] || 0) + 1;
      if (res.indexOf('unknown outcome') === 0) {
        const o = String(r[3] || '(blank)');
        unknown[o] = (unknown[o] || 0) + 1;
      }
      const rep = String(r[4] || '');
      if (rep.indexOf('(unattributed)') !== -1) {
        const e = rep.replace('(unattributed)', '').trim();
        unattributed[e] = (unattributed[e] || 0) + 1;
      }
    });
  }

  // Leads a Trellus call touched that are still sitting dialable, split by
  // whether we ever received an event for them.
  const noEvent = [], withEvent = [];
  const phantomAgents = {};
  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n < 2) return;
    sheet.getRange(2, 1, n - 1, LEAD_COLS.length).getValues().forEach(function(row) {
      // Any agent field holding an email is a rep we failed to resolve.
      ['Last Call Agent', 'Status By', 'Wrong Number Agent', 'Sold Agent', 'DCID Agent']
        .forEach(function(f) {
          const v = String(row[ix_(f)] || '');
          if (v.indexOf('@') !== -1) phantomAgents[v.toLowerCase()] =
            (phantomAgents[v.toLowerCase()] || 0) + 1;
        });

      const started = parseStamp_(row[ix_('Last Call Start')]);
      if (!started || started < cutoff) return;
      const st = String(row[ix_('Status')] || '').toLowerCase();
      if (DIALABLE.indexOf(st) === -1) return;          // it was dispositioned
      const id = String(row[ix_('Lead ID')] || '').toUpperCase();
      const line = code + ' ' + id + ' ' + String(row[ix_('Name')] || '') +
                   ' — called ' + fmtDateTime(row[ix_('Last Call Start')]) +
                   ' by ' + String(row[ix_('Last Call Agent')] || '?');
      if (seenLeadIds[id]) withEvent.push(line); else noEvent.push(line);
    });
  });

  const L = [];
  L.push('TRELLUS DISPOSITION AUDIT — last ' + back + ' days');
  L.push('');
  L.push('Events received: ' + events);
  Object.keys(byResult).sort(function(a, b) { return byResult[b] - byResult[a]; })
    .forEach(function(k) { L.push('   ' + (byResult[k] + '    ').slice(0, 5) + (k || '(blank)')); });

  L.push('');
  L.push('OURS TO FIX — unrecognised outcome words: ' + Object.keys(unknown).length);
  Object.keys(unknown).forEach(function(k) { L.push('   ' + unknown[k] + '   "' + k + '"'); });
  if (!Object.keys(unknown).length) L.push('   none');

  L.push('');
  L.push('OURS TO FIX — reps whose Trellus address is not their CRM address:');
  // Only what is still wrong on a lead. ProcessedEvents keeps the address
  // Trellus actually sent, and it should — it is a log of what arrived, not a
  // record to be rewritten. Listing those made a repaired account keep showing
  // up as broken with "0 rows" beside it, which trains you to ignore the
  // section that matters.
  const live = Object.keys(phantomAgents).filter(function(e) { return phantomAgents[e] > 0; });
  if (!live.length) L.push('   none');
  live.forEach(function(e) {
    const u = userByEmail_(e);
    L.push('   ' + e + '  — ' + phantomAgents[e] + ' rows' +
           (u ? '  → resolves now to ' + u.name + ', run repairAgentAttribution()'
              : '  → NOT in Users. Add it, or run repairAgentAttribution with a mapping.'));
  });
  const histOnly = Object.keys(unattributed).filter(function(e) { return !phantomAgents[e]; });
  if (histOnly.length) {
    L.push('   (' + histOnly.join(', ') + ' appears in the event log but no longer on any lead' +
           ' — already repaired, nothing to do)');
  }

  L.push('');
  L.push('WORKING AS INTENDED — called, still dialable, event received: ' + withEvent.length);
  L.push('   (no_answer, voicemail, screener and the like record the call and');
  L.push('    deliberately leave the lead in the pool)');

  L.push('');
  L.push('THEIRS TO EXPLAIN — called, still dialable, NO event ever arrived: ' + noEvent.length);
  noEvent.slice(0, 25).forEach(function(x) { L.push('   ' + x); });
  if (noEvent.length > 25) L.push('   ... and ' + (noEvent.length - 25) + ' more');

  const out = L.join('\n');
  Logger.log(out);
  return out;
}

/**
 * Rewrites rows credited to a raw email so they belong to the real agent.
 *
 * Call with nothing to heal everything that can be resolved from the Users
 * sheet, or with an explicit map for an address that is not in Users at all:
 *
 *   repairAgentAttribution({ 'ibrahimmubarak793@gmail.com': 'Ibrahim Mubarak' })
 *
 * Only ever rewrites values containing an @, so a real agent name can never be
 * touched by it.
 */
function repairAgentAttribution(mapping) {
  const map = {};
  Object.keys(mapping || {}).forEach(function(k) {
    map[String(k).trim().toLowerCase()] = String(mapping[k]).trim();
  });

  const FIELDS = ['Last Call Agent', 'Status By', 'Wrong Number Agent',
                  'Sold Agent', 'DCID Agent', 'Scheduled By', 'ERS By'];
  const changed = {}, unresolved = {};
  let rows = 0;

  // Indexed once. userByEmail_ re-reads the Users sheet every call, so looking
  // up per field per row was a sheet read per hit — seven hundred of them on
  // the first real run, and it only finished because most values are names and
  // short-circuit before the lookup.
  const byEmail = {};
  usersAll_().forEach(function(u) {
    if (u.email) byEmail[String(u.email).trim().toLowerCase()] = u;
  });

  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const n = sheet ? sheet.getLastRow() : 0;
    if (n < 2) return;
    const range = sheet.getRange(2, 1, n - 1, LEAD_COLS.length);
    const data = range.getValues();
    let touched = 0;

    data.forEach(function(row) {
      FIELDS.forEach(function(f) {
        const v = String(row[ix_(f)] || '').trim();
        if (!v || v.indexOf('@') === -1) return;       // never touch a real name
        const key = v.toLowerCase();
        let name = map[key];
        if (!name) {
          const u = byEmail[key];
          name = u ? u.name : '';
        }
        if (!name) { unresolved[key] = (unresolved[key] || 0) + 1; return; }
        row[ix_(f)] = name;
        changed[key + ' → ' + name] = (changed[key + ' → ' + name] || 0) + 1;
        touched++;
      });
    });

    if (touched) { range.setValues(data); rows += touched; }
  });

  const L = ['Repaired ' + rows + ' field(s).'];
  Object.keys(changed).forEach(function(k) { L.push('   ' + changed[k] + '   ' + k); });
  if (Object.keys(unresolved).length) {
    L.push('');
    L.push('Still unresolved — not in Users, and no mapping given:');
    Object.keys(unresolved).forEach(function(k) {
      L.push('   ' + unresolved[k] + '   ' + k);
    });
    L.push('Pass a map, e.g. repairAgentAttribution({"' +
           Object.keys(unresolved)[0] + '": "Their Name"})');
  }
  const out = L.join('\n');
  Logger.log(out);
  return out;
}

function processedTab_() {
  const ss = authSS_();
  let sh = ss.getSheetByName(PROCESSED_TAB);
  if (!sh) {
    sh = ss.insertSheet(PROCESSED_TAB);
    sh.appendRow(['Key', 'At', 'Lead ID', 'Outcome', 'Rep', 'Result']);
    sh.setFrozenRows(1);
  }
  return sh;
}

// How far back to look in the event log. A retry arrives within seconds or
// minutes, never days, so the whole history was never the right search space.
// At the current rate this is around two hours of events, and — unlike reading
// the entire tab — it does not get slower as the business grows.
const PROCESSED_SCAN_ROWS = 400;

/**
 * Has this exact event already been applied?
 *
 * This used to read every row of ProcessedEvents. That tab is append-only and
 * grows by roughly sixteen hundred rows a day, so by the second week every
 * single dial was scanning tens of thousands of rows before anything else
 * happened — and a dial that takes too long to acknowledge is reported by the
 * dialer as a call it could not log.
 *
 * Cache first, which costs nothing and catches the case this exists for: a
 * retry moments after the original. The sheet is then consulted only as a
 * backstop, and only over the recent tail.
 */
function alreadyProcessed_(key) {
  try {
    if (CacheService.getScriptCache().get('pe_' + key)) return true;
  } catch (e) {}

  const sh = processedTab_();
  const lr = sh.getLastRow();
  if (lr < 2) return false;
  const first = Math.max(2, lr - PROCESSED_SCAN_ROWS + 1);
  const keys = sh.getRange(first, 1, lr - first + 1, 1).getValues();
  for (let i = 0; i < keys.length; i++) {
    if (String(keys[i][0]) === key) return true;
  }
  return false;
}

// Remember it for the next six hours, so a retry never reaches the sheet.
function markProcessed_(key) {
  try { CacheService.getScriptCache().put('pe_' + key, '1', 21600); } catch (e) {}
}

/**
 * call.started — the signal that closes the last stack-loss gap.
 *
 * Until this existed, Trellus only spoke at the end of a call. A rep whose very
 * first call of a session ran long, with the CRM tab behind a carrier portal,
 * had nothing anywhere telling us they were working: the heartbeat stops when
 * the tab is hidden, the presence cache was never warmed, and no lead in the
 * stack carried a fresh timestamp. Their stack aged out underneath a live call.
 *
 * Setting Call Open At is deliberately the strongest thing we can do — rule 1
 * of releaseStale_ holds an owner's ENTIRE stack while any call is open, which
 * is exactly right, because a rep on a call is unambiguously working.
 *
 * Kept cheap on purpose. No Attempts, no disposition, no ProcessedEvents row:
 * this fires on every dial, and alreadyProcessed_ scans that whole tab on every
 * completion, so recording starts there would make each event progressively
 * more expensive for the rest of the system's life.
 */
function trellusCallStarted_(body, sessionId) {
  const leadId = String(body.lead_id || '').trim().toUpperCase();
  if (!leadId) return { error: 'no lead_id' };

  // Already ended. See the tombstone written by the completion path.
  try {
    if (CacheService.getScriptCache().get('tdone_' + sessionId)) {
      return { success: true, ignored: 'call already completed' };
    }
  } catch (e) {}

  const found = leadRowById_(leadId);
  if (!found) return { error: 'not_found' };

  const now = stamp_();
  const startedAt = body.started_at || now;

  // Naturally idempotent — a redelivered start rewrites the same two cells.
  // That is why this needs no dedupe key of its own.
  writeCells_(found.sheet, found.rowIndex, {
    'Call Open At': startedAt,
    'Last Activity At': now
  });

  // Credit the holder, not rep_email. The holder is by definition the person
  // dialling, and an unrecognised rep_email must never cost them their stack.
  let held = 0;
  try {
    const holder = String(found.sheet.getRange(found.rowIndex, COL['Locked By'])
                            .getValue() || '').trim();
    const rep = String(body.rep_email || '').trim().toLowerCase();
    const who = rep ? userByEmail_(rep) : null;
    if (holder) { touchSeen_(holder); held = touchStack_({ id: holder }, found.state); }
    else if (who) { touchSeen_(who.id); held = touchStack_(who, found.state); }
  } catch (e) {}

  return { success: true, applied: 'call opened', held: held };
}

/**
 * Trellus activity relayed by the agent's own browser.
 *
 * Trellus does not post these to the Worker. Their extension fires a
 * window.postMessage into the CRM page at dial and at hangup, and the front end
 * forwards it here on the agent's authenticated session. Two consequences:
 *
 *   1. There is no rep_email to resolve and no shared secret to check. The
 *      session already names the agent, which is better than either.
 *   2. A page-level message is NOT authentication — anything running on that
 *      page could send one. Trellus say so themselves.
 *
 * So this trusts the session for *who* and refuses to trust the message for
 * *what*: the only lead it will touch is one the caller already holds. A forged
 * message can therefore do nothing except keep the sender's own stack alive,
 * which they could do by pressing a button anyway.
 *
 * Outcomes still arrive by webhook. This writes no disposition and no attempt.
 */
function actionTrellusActivity(me, body) {
  const ev = String(body.event || '').trim().toLowerCase();
  if (ev !== 'start' && ev !== 'end') return { error: 'bad event' };

  const leadId = String(body.leadId || '').trim().toUpperCase();
  if (!leadId) return { error: 'no leadId' };

  const found = leadRowById_(leadId);
  // Silent success, not an error. The lead may live outside this agent's pool,
  // or have been uploaded by someone else entirely; either way it is a hint we
  // could not use, and a red error in their console helps nobody.
  if (!found) return { success: true, ignored: 'lead not found' };

  const holder = String(found.sheet.getRange(found.rowIndex, COL['Locked By'])
                          .getValue() || '').trim();
  if (!lockOwnerIsMe_(holder, me)) {
    return { success: true, ignored: 'not your lead' };
  }

  const now = stamp_();
  if (ev === 'start') {
    // Rule 1 of releaseStale_ holds an owner's whole stack while any call is
    // open, which is the strongest protection available and exactly right: a
    // rep on a call is unambiguously working.
    writeCells_(found.sheet, found.rowIndex,
                { 'Call Open At': body.startedAt || now, 'Last Activity At': now });
  } else {
    // Cleared at hangup rather than left for the 2-hour ceiling. Trellus warn
    // that a missed completion must not hold leads forever, and touchStack_
    // below still carries the rep through the disposition screen on rules 3
    // and 4 for the next fifteen minutes.
    writeCells_(found.sheet, found.rowIndex,
                { 'Call Open At': '', 'Last Activity At': now });
  }

  let held = 0;
  try { held = touchStack_(me, found.state); } catch (e) {}
  try { markTrellusUser_(me.id, { has: true }); } catch (e) {}

  return { success: true, applied: ev, state: found.state, held: held };
}

/**
 * Find a lead by phone number, for a call that carries no lead id.
 *
 * An inbound call has no lead attached — the dialer knows who rang, not which
 * record it belongs to — so the webhook arrives without a lead_id and used to
 * be rejected outright. A prospect who phoned in to say stop was invisible:
 * one called, said she was not interested, and was dialed again the next day
 * because nothing here ever heard about it.
 *
 * Several rows can share a number. The most recently called is returned, since
 * an inbound call is nearly always a reply to the last outbound.
 */
function leadRowByPhone_(phone) {
  const want = phoneKey_(phone);
  if (want.length < 10) return null;

  let best = null;
  activeStates_().forEach(function(code) {
    let sheet;
    try {
      sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    } catch (e) { return; }
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;

    const phones = sheet.getRange(2, COL['Phone'], lr - 1, 1).getValues();
    for (let i = 0; i < phones.length; i++) {
      if (phoneKey_(phones[i][0]) !== want) continue;
      const rowIndex = i + 2;
      const when = parseStamp_(sheet.getRange(rowIndex, COL['Last Call Start']).getValue()) || 0;
      if (!best || when > best.when) {
        best = { sheet: sheet, rowIndex: rowIndex, state: code, when: when };
      }
    }
  });
  return best;
}

function actionTrellusEvent(body) {
  // Reported on every response. A dialer that gives up on a slow acknowledgement
  // reports it as a call it could not log, so how long this takes is the first
  // thing worth knowing when that starts happening.
  const t0 = Date.now();
  const secret = PropertiesService.getScriptProperties()
    .getProperty(TRELLUS_SHARED_SECRET_PROP);
  if (!secret || String(body.secret || '') !== secret) return { error: 'not_permitted' };

  const sessionId = String(body.session_id || '').trim();
  if (!sessionId) return { error: 'no session_id' };

  // Absent means completion. Trellus shipped against a one-event contract and
  // their existing integration must keep working untouched while they roll the
  // start signal out — an integration that breaks the moment we deploy is not
  // one they will be keen to extend again.
  const event = String(body.event || 'call.completed').trim().toLowerCase();
  if (event === 'call.started') return trellusCallStarted_(body, sessionId);
  if (event !== 'call.completed') return { error: 'unknown event: ' + event };

  const key = 'call.completed:' + sessionId;

  // Acknowledged, not re-applied. A retry must not disposition twice.
  if (alreadyProcessed_(key)) return { success: true, duplicate: true };

  let leadId = String(body.lead_id || '').trim().toUpperCase();

  // No lead id means an inbound call: the dialer knows the number that rang,
  // not which record it belongs to. Resolve it by phone rather than refusing
  // the event — refusing is how someone who called in to say stop went
  // unrecorded and was dialed again the next day.
  let found = null;
  if (leadId) {
    found = leadRowById_(leadId);
  } else {
    const caller = body.caller || body.from || body.phone ||
                   body.caller_id || body.prospect_phone || '';
    found = caller ? leadRowByPhone_(caller) : null;
    if (!found) {
      return { error: 'no lead_id',
               note: caller ? 'no lead matches ' + caller : 'no caller number either' };
    }
    // Everything downstream keys on this — the dedupe row, the activity log.
    leadId = String(found.sheet.getRange(found.rowIndex, COL['Lead ID']).getValue() || '')
               .trim().toUpperCase();
  }
  if (!found) return { error: 'not_found' };

  // rep_email may be an address we do not hold. It used to fall through to
  // writing the raw email into Last Call Agent, Status By and Wrong Number
  // Agent — which invented an agent. One rep whose Trellus address differed
  // from their CRM address appeared twice on the leaderboard, 608 dials under
  // an email and 2 under their name, and because inScope_ matches on agent
  // NAME, none of those 608 were visible to their manager. An admin saw them
  // only because admin scope is unrestricted. Their dispositions and sales
  // were scoped out the same way.
  //
  // So: resolve the address, and when it does not resolve, fall back to
  // whoever HOLDS the lead. The holder is by definition the person dialling
  // it — the same reasoning the stack-keeping below has always used. The raw
  // email is never written as an agent again.
  const rep = String(body.rep_email || '').trim().toLowerCase();
  const who = rep ? userByEmail_(rep) : null;

  let holderUser = null;
  try {
    const holderId = String(found.sheet.getRange(found.rowIndex, COL['Locked By'])
                              .getValue() || '').trim();
    if (holderId) {
      holderUser = /^U\d+$/i.test(holderId) ? userById_(holderId) : null;
      // Locks predating the id change still carry a display name.
      if (!holderUser && holderId) holderUser = { id: '', name: holderId };
    }
  } catch (e) {}

  const repName = (who && who.name) || (holderUser && holderUser.name) || '';

  const outcome = String(body.outcome || '').trim().toLowerCase();
  const status = TRELLUS_OUTCOMES.hasOwnProperty(outcome) ? TRELLUS_OUTCOMES[outcome] : null;

  const now = stamp_();
  const write = {
    'Last Call Agent': repName || 'Trellus',
    'Last Call Start': body.started_at || now,
    'Last Call End': body.ended_at || '',
    'Last Call Duration': body.duration || '',
    'Call Open At': ''
  };
  const cur = Number(found.sheet.getRange(found.rowIndex, COL['Attempts']).getValue()) || 0;
  write['Attempts'] = cur + 1;

  let applied = 'call recorded';
  if (status) {
    write['Status'] = status;
    write['Status At'] = now;
    write['Status By'] = repName || 'Trellus';
    write['Status Reason'] = 'Trellus: ' + outcome;
    applied = status;
    if (status === STATUS.WRONG) {
      write['Wrong Number Date'] = now;
      write['Wrong Number Agent'] = repName || 'Trellus';
    }
  } else if (status === null) {
    // Unrecognised vocabulary. Record the call, flag it, disposition nothing.
    write['Status Reason'] = 'Trellus sent an unknown outcome: ' + outcome;
    applied = 'unknown outcome — left for a human';
  }
  writeCells_(found.sheet, found.rowIndex, write);

  // Keep the stack alive, on the same holder resolved above — an unrecognised
  // rep_email must not cost the person dialling their stack.
  // Dialling through Trellus is proof they have it. Never pitch them again.
  try {
    if (who && who.id) markTrellusUser_(who.id, { has: true });
    else if (holderUser && holderUser.id) markTrellusUser_(holderUser.id, { has: true });
  } catch (e) {}

  try {
    if (holderUser) {
      const key2 = holderUser.id || holderUser.name;
      touchSeen_(key2);
      touchStack_(holderUser.id ? { id: holderUser.id } : { name: holderUser.name },
                  found.state);
    } else if (who) { touchSeen_(who.id); touchStack_(who, found.state); }
  } catch (e) {}

  processedTab_().appendRow([key, now, leadId, outcome,
                             rep + (who ? '' : ' (unattributed)'), applied]);
  markProcessed_(key);

  // Tombstone, so a start event that arrives late — a retry, or a queue that
  // drained out of order — cannot reopen a call that has already ended and sit
  // on the rep's stack for the two-hour open-call ceiling.
  try { CacheService.getScriptCache().put('tdone_' + sessionId, '1', 21600); } catch (e) {}
  logActivity_({ email: rep, name: repName || 'Trellus', role: 'system' },
               'trellusCall', leadId + ' — ' + applied, found.state);

  return { success: true, applied: applied, attributed: !!who,
           ms: Date.now() - t0 };
}

/**
 * Marks an agent's whole reserved stack as worked, right now.
 *
 * Trellus dials through its own extension, so the CRM's Call button is never
 * pressed and Call Open At is never set. The only thing the server hears is the
 * completion webhook. Without this, an agent running a Trellus session has no
 * server-side signal at all — and if their CRM tab is behind the dialer, the
 * client heartbeat is not running either, so the stack ages out underneath a
 * working agent.
 *
 * A webhook is proof they are dialling. Treat it as activity across everything
 * they hold, not just the lead the event names.
 */
// At most one full-stack refresh a minute per owner per state.
//
// This reads AND writes four columns across the whole sheet, and it ran on
// every Trellus event — every call start, every hangup, on both the in-page
// path and the webhook. Five lines parallel made that ten per round of
// dialling, and twenty dials was enough to stop Apps Script answering, which
// the client reads as a dead session and shows as a sign-in screen.
//
// Nothing is lost by skipping: a stack gets fifteen minutes of idle before the
// release rules touch it, so once a minute is already far more often than the
// thing it exists to prevent.
const TOUCH_STACK_MIN_GAP_S = 60;

function touchStack_(owner, state) {
  if (!owner || !sheets_()[state]) return 0;

  const who = String((owner && (owner.id || owner.name)) || '');
  const key = 'ts_' + who + '_' + state;
  try {
    const cache = CacheService.getScriptCache();
    if (cache.get(key)) return 0;             // refreshed moments ago
    cache.put(key, '1', TOUCH_STACK_MIN_GAP_S);
  } catch (e) { /* cache down: do the work rather than skip it */ }

  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const lr = sheet ? sheet.getLastRow() : 0;
  if (lr < 2) return 0;
  const range = sheet.getRange(2, COL['Locked By'], lr - 1, 4);
  const vals = range.getValues();
  const now = stamp_();
  let touched = 0;
  vals.forEach(function(r) {
    if (lockOwnerIsMe_(r[0], owner)) { r[2] = now; touched++; }   // Last Activity At
  });
  if (touched) range.setValues(vals);
  return touched;
}

// Sheet-level lookup with no visibility check — the caller is the Worker, not a
// user, and it has already been authenticated by the shared secret.
function leadRowById_(leadId) {
  // Remember where a lead lives. Rows are appended and never moved, so this
  // cannot go stale in a way that matters, and it turns a sheet open plus a
  // full column read — on every Trellus event, of which there are two per call
  // per line — into a cache hit.
  const ck = 'lr_' + leadId;
  try {
    const hit = CacheService.getScriptCache().get(ck);
    if (hit) {
      const p = hit.split('|');
      const sh = SpreadsheetApp.openById(sheets_()[p[0]]).getSheetByName('Leads');
      // Confirm before trusting it. A sheet rebuilt behind our back would
      // otherwise send a disposition to whatever row now sits at that index.
      if (sh && String(sh.getRange(Number(p[1]), COL['Lead ID']).getValue() || '')
                 .trim().toUpperCase() === leadId) {
        return { sheet: sh, rowIndex: Number(p[1]), state: p[0] };
      }
    }
  } catch (e) {}

  const guess = leadId.split('-')[0];
  const order = sheets_()[guess] ? [guess].concat(activeStates_().filter(function(s) {
    return s !== guess; })) : activeStates_();
  for (let n = 0; n < order.length; n++) {
    const state = order[n];
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) continue;
    const ids = sheet.getRange(2, COL['Lead ID'], lr - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim().toUpperCase() === leadId) {
        try { CacheService.getScriptCache()
                .put('lr_' + leadId, state + '|' + (i + 2), 21600); } catch (e) {}
        return { sheet: sheet, rowIndex: i + 2, state: state };
      }
    }
  }
  return null;
}

/**
 * Undoes what the Trellus relay tests wrote.
 *
 * Testing against a real lead is the only way to know the chain works, but it
 * leaves that lead looking dialled — Attempts up, a call agent, a status reason
 * — and leaves the test session keys claimed so the same ids cannot be reused.
 *
 * Lists what it would do; writes nothing until confirm is true.
 *
 *   cleanupTrellusTests('OH-000513')                 // show
 *   cleanupTrellusTests('OH-000513', 'qa-', true)    // do it
 */
function cleanupTrellusTests(leadId, keyPrefix, confirm) {
  const id = String(leadId || '').trim().toUpperCase();
  const prefix = String(keyPrefix === undefined ? 'qa-' : keyPrefix);
  const out = [];

  if (id) {
    const found = leadRowById_(id);
    if (!found) {
      out.push('No lead ' + id);
    } else {
      const row = found.sheet.getRange(found.rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
      out.push('Lead ' + id + ' (' + found.state + ' row ' + found.rowIndex + ')');
      out.push('  Attempts        ' + row[ix_('Attempts')] + '  -> blank');
      out.push('  Last Call Agent ' + row[ix_('Last Call Agent')] + '  -> blank');
      out.push('  Status          ' + row[ix_('Status')] + '  (left alone)');
      if (confirm) {
        writeCells_(found.sheet, found.rowIndex, {
          'Attempts': '', 'Last Call Agent': '', 'Last Call Start': '',
          'Last Call End': '', 'Last Call Duration': '', 'Status Reason': ''
        });
      }
    }
  }

  // Delete bottom-up: removing a row shifts everything below it up, and a
  // top-down loop would skip the row that moved into the deleted index.
  const sh = processedTab_();
  const lr = sh.getLastRow();
  let removed = 0;
  if (lr > 1) {
    const keys = sh.getRange(2, 1, lr - 1, 1).getValues();
    for (let i = keys.length - 1; i >= 0; i--) {
      const k = String(keys[i][0] || '');
      if (k.indexOf('call.completed:' + prefix) !== 0) continue;
      out.push('  event ' + k + '  -> delete');
      removed++;
      if (confirm) sh.deleteRow(i + 2);
    }
  }

  const msg = (confirm ? 'CLEANED UP' : 'WOULD CLEAN UP') + '\n' + out.join('\n') +
              '\n' + removed + ' test events' +
              (confirm ? '' : '\n\nNothing written. Re-run with confirm = true.');
  Logger.log(msg);
  return msg;
}

/**
 * The editor's Run button passes no arguments, so cleanupTrellusTests() alone
 * sees an empty lead id and only tidies the event rows. Edit the lead id here
 * and run this instead.
 */
function cleanupTrellusTestsRun() {
  return cleanupTrellusTests('OH-000513', 'qa-', true);
}

/** Run once from the editor to mint the secret the Worker will carry. */
function setupTrellus() {
  const props = PropertiesService.getScriptProperties();
  let sec = props.getProperty(TRELLUS_SHARED_SECRET_PROP);
  if (!sec) {
    sec = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty(TRELLUS_SHARED_SECRET_PROP, sec);
  }
  processedTab_();
  const msg = 'Trellus receiver ready.\n\nShared secret (put this in the Cloudflare\n' +
              'Worker, never in the repo and never to Trellus):\n\n  ' + sec +
              '\n\nTrellus gets the Worker URL and their own bearer token, which the\n' +
              'Worker checks before forwarding.';
  Logger.log(msg);
  return msg;
}

// ══════════════════════════════════════════════════════════════════
// ADDRESSABLE LEADS
//
// A lead has to be reachable by its id alone for anything outside this app to
// point at it — a dialer taking over the call button, a link in an email, a
// webhook writing a result back. Lead IDs are stable for life precisely because
// rows never move, which is what makes this safe.
// ══════════════════════════════════════════════════════════════════

/**
 * Finds a lead anywhere by its Lead ID. The id carries its state as a prefix
 * (OH-000513), so the right book is opened directly instead of reading fifty.
 */
function leadById_(me, leadId) {
  if (!me) return { error: 'auth_required' };
  const id = String(leadId || '').trim().toUpperCase();
  if (!id) return { error: 'no lead id' };

  const guess = id.split('-')[0];
  const order = sheets_()[guess] ? [guess].concat(activeStates_().filter(function(s) {
    return s !== guess; })) : activeStates_();

  for (let n = 0; n < order.length; n++) {
    const state = order[n];
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) continue;
    const ids = sheet.getRange(2, COL['Lead ID'], lr - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim().toUpperCase() !== id) continue;
      const row = sheet.getRange(i + 2, 1, 1, LEAD_COLS.length).getValues()[0];
      if (!canSee_(row, me)) return { error: 'not_permitted' };
      // Same shape every other reader returns, so the UI needs no special case.
      return { lead: Object.assign({ rowIndex: i + 2, state: state }, rowToObj(row)) };
    }
  }
  return { error: 'not_found' };
}

// ══════════════════════════════════════════════════════════════════
// ADMIN LOCKS — live view of who has what locked
// ══════════════════════════════════════════════════════════════════
function adminLocks(scope) {
  const locks = [];
  // Locked By is an id now, so the admin list would read "U007" without this.
  // Names are resolved once per call, not once per row.
  const nameCache = {};
  const ownerName = function(v) {
    const key = String(v || '');
    if (!key) return '';
    if (!(key in nameCache)) {
      const u = /^U\d+$/i.test(key) ? userById_(key) : null;
      nameCache[key] = (u && u.name) || key;    // legacy rows already hold a name
    }
    return nameCache[key];
  };
  activeStates_().forEach(state => {
    // Same reason as adminStats: Live Agent Activity is the screen somebody
    // checks to decide whether to force-release a stack. It has to show what
    // the rules say is held, not what the sheet last happened to record.
    try { sweepState_(state); } catch (e) {}
    const ss = SpreadsheetApp.openById(sheets_()[state]);
    const sheet = ss.getSheetByName('Leads');
    const lr = sheet.getLastRow();
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    const lockedByIdx = LEAD_COLS.indexOf('Locked By');
    const lockedAtIdx = LEAD_COLS.indexOf('Locked At');
    const nameIdx = LEAD_COLS.indexOf('Name');
    data.forEach((row, i) => {
      if (row[lockedByIdx] && inScope_(scope, row[lockedByIdx])) {
        locks.push({
          state: state,
          rowIndex: i + 2,
          name: row[nameIdx],
          agent: ownerName(row[lockedByIdx]),
          agentId: String(row[lockedByIdx] || ''),
          lockedAt: fmtDateTime(row[lockedAtIdx])
        });
      }
    });
  });
  // Group by agent
  const byAgent = {};
  locks.forEach(l => {
    byAgent[l.agent] = byAgent[l.agent] ||
      { agent: l.agent, agentId: l.agentId, count: 0, states: {}, leads: [] };
    byAgent[l.agent].count++;
    byAgent[l.agent].states[l.state] = (byAgent[l.agent].states[l.state] || 0) + 1;
    byAgent[l.agent].leads.push(l);
  });
  return { locks: locks, byAgent: Object.values(byAgent) };
}

// ══════════════════════════════════════════════════════════════════
// LEAD SOURCES
// ══════════════════════════════════════════════════════════════════
// Lives in the auth spreadsheet, not the state sheets — a source is
// company-wide. "Other" writes a pending row for admin to approve, so
// agents can keep working without waiting on a decision.
const SOURCE_COLS = ['Source', 'Status', 'Submitted By', 'Submitted At'];

function sourcesSheet_() {
  const ss = authSS_();
  let sh = ss.getSheetByName('LeadSources');
  if (!sh) {
    sh = ss.insertSheet('LeadSources');
    sh.appendRow(SOURCE_COLS);
    sh.setFrozenRows(1);
  }
  // A tab with a header and nothing under it leaves the picker empty with no
  // way back, so re-seed instead of trusting it was populated once.
  if (sh.getLastRow() < 2) {
    SEED_LEAD_SOURCES.forEach(function(name) {
      sh.appendRow([name, 'approved', 'system', stamp_()]);
    });
  }
  return sh;
}

// ══════════════════════════════════════════════════════════════════
// KEEPING THE CONTAINER WARM
// ══════════════════════════════════════════════════════════════════
// A cold Apps Script container takes 15-25 seconds to answer; a warm one
// takes about one. The client pings on page load, which covers the common
// case. This trigger covers the rest of the working day so the first agent
// in the morning is not the one who pays for it.
//
// Run setupKeepWarm() once from the editor. It finds its own URL, so there is
// nothing to paste anywhere.
// The deployment the front end actually calls. ScriptApp.getService().getUrl()
// is not usable here: it returns this project's /dev URL, which is a different
// deployment and requires the owner to be signed in — pinging it warms the
// wrong container and returns a Google sign-in page.
const WEB_APP_EXEC_URL = 'https://script.google.com/macros/s/AKfycbxp5bPBH45WwdR33oP-We7hEgYP37US2_wcmm-ZsLeuVSuo4jeJU9yXwyzH2t4f5uaa/exec';

function setupKeepWarm() {
  let url = PropertiesService.getScriptProperties().getProperty('WEB_APP_URL') || '';
  if (!url) url = WEB_APP_EXEC_URL;
  if (!url || url.indexOf('/exec') === -1) {
    return 'Need the /exec URL of the deployment the app calls. Set WEB_APP_URL in Script Properties.';
  }
  PropertiesService.getScriptProperties().setProperty('WEB_APP_URL', url);

  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'keepWarm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(5).create();

  // Prove it works now rather than leaving you to wonder for five minutes.
  const t0 = Date.now();
  let probe;
  try {
    probe = UrlFetchApp.fetch(url + '?action=ping', { muteHttpExceptions: true }).getContentText();
  } catch (e) { probe = 'probe failed: ' + e.message; }

  // A sign-in page means we pinged something the trigger cannot reach.
  const ok = String(probe).indexOf('"ok":true') !== -1;
  const msg = (ok ? 'Keep-warm working.' : 'Keep-warm installed but the ping did NOT reach the app.') +
              '\nEvery 5 minutes, 6am to 9pm.' +
              '\nURL: ' + url +
              '\nPing took ' + (Date.now() - t0) + 'ms' +
              (ok ? '' : '\nExpected JSON with ok:true. If this is an HTML sign-in page, the URL is' +
                         ' wrong or that deployment is older than the ping handler.') +
              '\nResponse: ' + String(probe).slice(0, 200);
  Logger.log(msg);
  return msg;
}

function installKeepWarm() { return setupKeepWarm(); }

function removeKeepWarm() {
  let n = 0;
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'keepWarm') { ScriptApp.deleteTrigger(t); n++; }
  });
  const msg = 'Removed ' + n + ' keep-warm trigger(s).';
  Logger.log(msg);
  return msg;
}

function keepWarm() {
  // Only during calling hours — warming a container nobody will use at 3am
  // just burns quota. Log the skip: a run that does nothing and says nothing
  // is indistinguishable from a broken one.
  const hour = Number(Utilities.formatDate(new Date(), TZ, 'H'));
  if (hour < 6 || hour > 21) {
    Logger.log('Outside 6am-9pm (' + hour + ':00) — skipping. This is normal.');
    return;
  }
  const url = PropertiesService.getScriptProperties().getProperty('WEB_APP_URL');
  if (!url) { Logger.log('No WEB_APP_URL set. Run setupKeepWarm() first.'); return; }
  const t0 = Date.now();
  try {
    const body = UrlFetchApp.fetch(url + '?action=ping', { muteHttpExceptions: true }).getContentText();
    Logger.log('Ping ' + (Date.now() - t0) + 'ms — ' + String(body).slice(0, 120));
  } catch (e) {
    Logger.log('Ping failed: ' + e.message);
  }
}

// Undoes createAllStateSheets for states that never received leads, returning
// to creating a sheet on first upload. Empty state sheets buy nothing: the
// picker hides them, uploads create them on demand, and 48 spreadsheets is a
// lot of Drive activity for an account to be judged on.
//
// Only touches sheets with zero lead rows, never the three original states,
// and trashes rather than deletes — recoverable from Drive trash for 30 days.
function deleteEmptyStateSheets() {
  const reg = stateRegistry_();
  const keep = [], trashed = [], skipped = [];

  Object.keys(reg).forEach(function(code) {
    if (seedRegistry_()[code]) { keep.push(code); return; }
    let rows = -1;
    try {
      const sh = SpreadsheetApp.openById(reg[code]).getSheetByName('Leads');
      rows = sh ? Math.max(0, sh.getLastRow() - 1) : 0;
    } catch (e) { skipped.push(code + '(unreadable)'); return; }

    if (rows > 0) { keep.push(code + '(' + rows + ')'); return; }
    try {
      DriveApp.getFileById(reg[code]).setTrashed(true);
      trashed.push(code);
    } catch (e) { skipped.push(code + '(' + e.message + ')'); }
  });

  // Rewrite the registry with only what survived.
  const next = {};
  Object.keys(reg).forEach(function(code) {
    if (seedRegistry_()[code]) return;                  // seeds are not stored
    if (trashed.indexOf(code) === -1) next[code] = reg[code];
  });
  PropertiesService.getScriptProperties().setProperty('STATE_SHEETS', JSON.stringify(next));
  _sheets = null;                                        // drop the per-execution cache
  recountStates();

  const msg = 'Trashed ' + trashed.length + ' empty state sheets.' +
              '\nKept: ' + keep.join(', ') +
              (skipped.length ? '\nSkipped: ' + skipped.join(', ') : '') +
              '\nStates are created again on first upload.';
  Logger.log(msg);
  return msg;
}

// Read-only: what the sources tab actually holds, and whether it is reachable.
function inspectSources() {
  let msg;
  try {
    const sh = sourcesSheet_();
    const all = sourcesAll_();
    msg = 'Auth spreadsheet: ' + authSS_().getName() +
          '\nLeadSources rows: ' + Math.max(0, sh.getLastRow() - 1) +
          '\n' + all.map(function(x) { return '  ' + x.name + '  [' + x.status + ']'; }).join('\n');
  } catch (err) {
    msg = 'FAILED: ' + err.message + '\n' + err.stack;
  }
  Logger.log(msg);
  return msg;
}

function sourcesAll_() {
  const sh = sourcesSheet_();
  const lr = sh.getLastRow();
  if (lr < 2) return [];
  return sh.getRange(2, 1, lr - 1, SOURCE_COLS.length).getValues().map(function(r, i) {
    return { rowIndex: i + 2, name: String(r[0] || ''), status: String(r[1] || ''),
             submittedBy: String(r[2] || ''), submittedAt: fmtDateTime(r[3]) };
  }).filter(function(x) { return x.name; });
}

function listSources_(me) {
  const all = sourcesAll_();
  const isAdmin = me && me.role === 'admin';
  return {
    // Everyone picks from approved. Admin also sees the queue.
    sources: all.filter(function(s) { return s.status === 'approved'; }),
    pending: isAdmin ? all.filter(function(s) { return s.status === 'pending'; }) : []
  };
}

function addSource_(me, name) {
  name = String(name || '').trim();
  if (!name) return { error: 'Name that source before you submit it.' };
  const existing = sourcesAll_().filter(function(s) {
    return s.name.toLowerCase() === name.toLowerCase();
  })[0];
  if (existing) {
    return existing.status === 'approved'
      ? { error: 'That source already exists — pick it from the list.' }
      : { error: 'That one is already waiting on approval.' };
  }
  // Admin adding a source does not need to approve their own request.
  const status = (me.role === 'admin') ? 'approved' : 'pending';
  sourcesSheet_().appendRow([name, status, me.email, stamp_()]);
  logActivity_(me, 'addSource', name + ' (' + status + ')', '');
  return { success: true, status: status, name: name };
}

function decideSource_(me, name, decision, rename) {
  if (!me || me.role !== 'admin') return { error: 'not_permitted' };
  const row = sourcesAll_().filter(function(s) { return s.name === name; })[0];
  if (!row) return { error: 'No such source.' };
  const sh = sourcesSheet_();
  if (decision === 'approve') {
    if (rename) sh.getRange(row.rowIndex, 1).setValue(String(rename).trim());
    sh.getRange(row.rowIndex, 2).setValue('approved');
  } else {
    sh.getRange(row.rowIndex, 2).setValue('rejected');
  }
  logActivity_(me, 'decideSource', name + ' -> ' + decision, '');
  return { success: true };
}

// ══════════════════════════════════════════════════════════════════
// WHAT A CELL CAN ACTUALLY HOLD
// ══════════════════════════════════════════════════════════════════
// Only Phone and the callback columns are formatted as text; everything else
// is written as-is. So a value beginning with = becomes a live formula in the
// sheet rather than a name, and a field long enough will push the row out of
// shape. Both look like the CRM losing data, and neither is recoverable by the
// agent who uploaded it.
const FIELD_LIMITS = {
  'Name': 120, 'First Name': 60, 'Last Name': 60, 'Phone': 20, 'Email': 254,
  'Extra Data': 2000,
  'Address': 200, 'City': 80, 'Zip': 12, 'Lead Type': 40, 'Beneficiary': 100,
  'Hobby': 100, 'Age': 3, 'DOB': 30, 'Lead Source': 60, 'State': 2
};

// = and @ start a formula or a mention. + and - do too when what follows is not
// simply a number, which is why a phone like +1-216... has to stay allowed.
function looksLikeFormula_(v) {
  const t = String(v || '').trim();
  if (!t) return false;
  if (t.charAt(0) === '=' || t.charAt(0) === '@') return true;
  if ((t.charAt(0) === '+' || t.charAt(0) === '-') && /[=(]/.test(t)) return true;
  return false;
}

// Returns a reason string, or '' when the row is fine.
// Same normalisation as the client, because a direct call should behave the
// same way as the upload screen.
function normalizeState_(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (upper.length === 2 && US_STATES[upper]) return upper;

  const cleaned = upper.replace(/\./g, '').replace(/\s+/g, ' ').trim();
  const byName = {};
  Object.keys(US_STATES).forEach(function(c) { byName[US_STATES[c].toUpperCase()] = c; });
  byName['WASHINGTON DC'] = 'DC';
  byName['D C'] = 'DC';
  return byName[upper] || byName[cleaned] || upper;
}

function unsupportedReason_(item) {
  const keys = Object.keys(item || {});
  for (let i = 0; i < keys.length; i++) {
    const f = keys[i];
    // Always JSON, so it opens with a brace and cannot be read as a formula.
    if (f === 'Extra Data') continue;
    const raw = item[f];
    if (raw === null || raw === undefined) continue;
    const v = String(raw);

    if (looksLikeFormula_(v)) {
      return f + ' starts with a spreadsheet symbol';
    }
    // Control characters survive a CSV and then break the row silently.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(v)) {
      return f + ' contains characters a cell cannot store';
    }
    const cap = FIELD_LIMITS[f];
    if (cap && v.trim().length > cap) {
      return f + ' is too long for the sheet (' + v.trim().length + ' of ' + cap + ')';
    }
  }
  return '';
}

// ══════════════════════════════════════════════════════════════════
// LEAD UPLOAD
// ══════════════════════════════════════════════════════════════════
// Takes rows already mapped to column names by the client. Name and phone
// are required; everything else is optional. A batch id ties the rows
// together so the whole upload can be pulled back later — by flipping
// Batch Status, never by deleting rows.
function uploadLeads_(me, body) {
  if (!me) return { error: 'No user record.' };
  const state = String(body.state || '').toUpperCase();
  if (!US_STATES[state]) return { error: 'Not a US state code: ' + state };
  if (!ensureStateSheet_(state)) return { error: 'Could not open or create the ' + state + ' sheet.' };

  const incoming = body.rows || [];
  if (!incoming.length) return { error: 'Nothing to upload.' };
  if (incoming.length > 5000) return { error: 'Split uploads into 5,000 rows or fewer.' };

  const source = String(body.source || '').trim();
  const approved = sourcesAll_().filter(function(s) { return s.status === 'approved'; })
                                .map(function(s) { return s.name; });
  if (approved.indexOf(source) === -1) return { error: 'Choose an approved lead source.' };

  const exclusive = String(body.visibility || '') === VISIBILITY.EXCLUSIVE;
  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');

  const lock = LockService.getScriptLock();
  try { lock.waitLock(30000); } catch (e) { return { error: 'busy, try again' }; }

  try {
    // Duplicate check is per-owner-pool only. A number already worked by
    // another branch is reported, not blocked — it is a different pool.
    // Keyed on number AND name. Final expense leads are households: a husband
    // and wife request cover on the same line, and matching on the number
    // alone silently discards the second of them. Two rows with the same
    // number and the same name are a genuine duplicate; same number, different
    // person is two prospects.
    const lr = sheet.getLastRow();
    const mine = {};
    if (lr >= 2) {
      const existing = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
      existing.forEach(function(row) {
        const digits = String(row[ix_('Phone')] || '').replace(/\D/g, '');
        if (digits && String(row[ix_('Owner ID')] || '') === me.id) {
          mine[digits + '|' + String(row[ix_('Name')] || '').trim().toLowerCase()] = true;
        }
      });
    }

    const batchId = 'B' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd-HHmmss') + '-' + me.id;
    const idBase = nextLeadSeq_(sheet, state);
    const now = stamp_();
    let seq = 0, skipped = 0, noPhone = 0, wrongState = 0, households = 0, unsupported = 0;
    // Refused for everyone, including admin. Nobody downstream can repair a
    // row once it is in the sheet — letting a manager push it through only
    // moves the broken data somewhere it is harder to find. These rows go up
    // the chain until the schema is changed to hold them.
    let firstBadReason = '';
    const out = [];
    const seenInBatch = {};
    const seenPhone = {};

    incoming.forEach(function(item) {
      const name  = String(item['Name'] || '').trim();
      const phone = String(item['Phone'] || '').replace(/\D/g, '');
      if (!name || !phone) { noPhone++; return; }

      // The client filters these out, but it is the client — and a lead in
      // the wrong state sheet gets dialled against the wrong TCPA window.
      const rowState = normalizeState_(item['State']);
      if (rowState && rowState !== state) { wrongState++; return; }
      if (rowState) item['State'] = rowState;   // store the code, never the name

      const bad = unsupportedReason_(item);
      if (bad) {
        unsupported++;
        if (!firstBadReason) firstBadReason = bad;
        return;
      }
      const key = phone + '|' + name.toLowerCase();
      if (mine[key] || seenInBatch[key]) { skipped++; return; }
      // Same line, different person — kept, and counted so the number is
      // explainable rather than looking like leads went missing.
      if (seenPhone[phone]) households++;
      seenInBatch[key] = true;
      seenPhone[phone] = true;

      const row = new Array(LEAD_COLS.length).fill('');
      LEAD_COLS.forEach(function(col) {
        if (item[col] !== undefined && item[col] !== null && String(item[col]) !== '') {
          row[COL[col] - 1] = item[col];
        }
      });

      let first = String(item['First Name'] || '').trim();
      let last  = String(item['Last Name'] || '').trim();
      if (!first && !last) { const p = splitName_(name); first = p[0]; last = p[1]; }

      seq++;
      row[ix_('First Name')]   = first;
      row[ix_('Last Name')]    = last;
      row[ix_('Lead ID')]      = state + '-' + ('000000' + (idBase + seq - 1)).slice(-6);
      row[ix_('Status')]       = STATUS.NEW;
      row[ix_('State')]        = state;
      row[ix_('Phone')]        = phone;
      row[ix_('Name')]         = composeName_(first, last) || name;
      row[ix_('Owner ID')]     = me.id;
      row[ix_('Visibility')]   = exclusive ? VISIBILITY.EXCLUSIVE : VISIBILITY.POOL;
      row[ix_('Lead Source')]  = source;
      row[ix_('Batch ID')]     = batchId;
      row[ix_('Uploaded By')]  = me.email;
      row[ix_('Batch Status')] = 'active';
      row[ix_('Date Added')]   = now;
      row[ix_('Attempts')]     = 0;
      row[ix_('Locked By')]    = '';
      out.push(row);
    });

    if (out.length) {
      const at = sheet.getLastRow() + 1;
      sheet.getRange(at, COL['Phone'], out.length, 1).setNumberFormat('@');
      sheet.getRange(at, 1, out.length, LEAD_COLS.length).setValues(out);
    }

    if (out.length) bumpStateCount_(state, out.length);
    logActivity_(me, 'uploadLeads', out.length + ' into ' + state + ' (' + source + ', ' + batchId + ')', state);
    return {
      success: true, added: out.length, batchId: batchId,
      skippedDuplicate: skipped, skippedIncomplete: noPhone, skippedWrongState: wrongState,
      households: households,
      unsupported: unsupported,
      unsupportedReason: firstBadReason
    };
  } finally {
    lock.releaseLock();
  }
}

// Highest existing sequence for a state, so a batch can number from there.
function nextLeadSeq_(sheet, state) {
  const lr = sheet.getLastRow();
  let max = 0;
  if (lr >= 2) {
    sheet.getRange(2, COL['Lead ID'], lr - 1, 1).getValues().forEach(function(r) {
      const m = String(r[0] || '').match(/-(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    });
  }
  return max + 1;
}

// Pull a batch back out of rotation. Reversible: rows are flagged, not deleted.
function setBatchStatus_(me, batchId, state, active) {
  if (!me) return { error: 'No user record.' };
  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const lr = sheet.getLastRow();
  if (lr < 2) return { error: 'Nothing there.' };

  const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
  let touched = 0;
  data.forEach(function(row, i) {
    if (String(row[ix_('Batch ID')] || '') !== batchId) return;
    // Uploader can pull their own batch; admin can pull anyone's.
    // Ownership, not authorship. Keyed on Uploaded By, the donor could pull a
    // batch out of rotation after giving it away — yanking a hundred leads
    // back out of their upline's pool.
    if (me.role !== 'admin' && String(row[ix_('Owner ID')] || '') !== String(me.id || '')) return;
    sheet.getRange(i + 2, COL['Batch Status']).setValue(active ? 'active' : 'removed');
    sheet.getRange(i + 2, COL['Status']).setValue(active ? STATUS.NEW : STATUS.REMOVED);
    touched++;
  });
  logActivity_(me, 'setBatchStatus', batchId + ' -> ' + (active ? 'active' : 'removed'), state);
  return { success: true, updated: touched };
}

function myBatches_(me) {
  const cache = CacheService.getScriptCache();
  const key = 'batches_' + (me ? me.id : 'anon') + '_' + statesVersion_();
  const hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }

  // Nine fields out of sixty-one. Reading the full width made this the
  // slowest screen in the app for no reason — the wanted columns sit in two
  // runs, 3-16 and 25-28, so two narrow reads cover them.
  const A0 = COL['Owner ID'], AW = COL['Date Added'] - COL['Owner ID'] + 1;
  const B0 = COL['Lead Source'], BW = COL['Batch Status'] - COL['Lead Source'] + 1;
  const iOwner = COL['Owner ID'] - A0, iVis = COL['Visibility'] - A0,
        iShared = COL['Shared With'] - A0, iLock = COL['Locked By'] - A0,
        iAdded = COL['Date Added'] - A0;
  const iSource = COL['Lead Source'] - B0, iBatch = COL['Batch ID'] - B0,
        iBy = COL['Uploaded By'] - B0, iStatus = COL['Batch Status'] - B0;
  const C0 = COL['Donated By'], CW = COL['Donated At'] - COL['Donated By'] + 1;
  const iDonBy = COL['Donated By'] - C0, iDonAt = COL['Donated At'] - C0;

  const out = [];
  activeStates_().forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;

    const a = sheet.getRange(2, A0, lr - 1, AW).getValues();
    const b = sheet.getRange(2, B0, lr - 1, BW).getValues();
    const c = sheet.getRange(2, C0, lr - 1, CW).getValues();

    const acc = {};
    for (let i = 0; i < b.length; i++) {
      const batchId = String(b[i][iBatch] || '');
      if (!batchId) continue;
      const by = String(b[i][iBy] || '');
      // Yours if you uploaded it, or if it was donated into your pool —
      // filtering on Uploaded By alone hid every donation from the manager
      // who now owns the leads.
      const owned = String(a[i][iOwner] || '') === String(me.id || '');
      if (me.role !== 'admin' && by !== me.email && !owned) continue;

      acc[batchId] = acc[batchId] || {
        batchId: batchId, state: state, uploadedBy: by,
        source: String(b[i][iSource] || ''),
        batchStatus: String(b[i][iStatus] || ''),
        visibility: String(a[i][iVis] || VISIBILITY.POOL),
        ownerId: String(a[i][iOwner] || ''),
        added: String(a[i][iAdded] || ''),
        donatedBy: String(c[i][iDonBy] || ''),
        donatedAt: String(c[i][iDonAt] || ''),
        count: 0, locked: 0, _share: {}
      };
      acc[batchId].count++;
      if (a[i][iLock]) acc[batchId].locked++;
      // Sharing is stored per lead, so a batch can hold several different
      // answers once someone revokes an individual one. Tally them rather
      // than reporting whichever row happened to come first.
      const sw = String(a[i][iShared] || '');
      acc[batchId]._share[sw] = (acc[batchId]._share[sw] || 0) + 1;
    }
    Object.keys(acc).forEach(function(k) {
      const b = acc[k];
      const variants = Object.keys(b._share);
      // The most common answer is what the picker should open on.
      variants.sort(function(x, y) { return b._share[y] - b._share[x]; });
      b.sharedWith = variants[0] || '';
      b.sharedOn = b._share[b.sharedWith] || 0;
      b.sharedMixed = variants.length > 1;
      // A donated batch stays visible to the donor as a record, but it is not
      // theirs to change any more.
      b.ownerIsMe = String(b.ownerId || '') === String(me.id || '');
      delete b._share;
      out.push(b);
    });
  });

  out.sort(function(a, b) { return String(b.added).localeCompare(String(a.added)); });
  const result = { batches: out };
  cache.put(key, JSON.stringify(result), 60);
  return result;
}

// ══════════════════════════════════════════════════════════════════
// LEAD OWNERSHIP — visibility, sharing, donating to a pool
// ══════════════════════════════════════════════════════════════════
function hasDownline_(me) {
  return downlineOf_(me, false).length > 0;
}

// Who a donation goes to, and what to call it on the confirmation.
// A manager with reports keeps ownership and simply opens the leads to
// their branch. Someone with nobody under them has no branch to open to,
// so the leads pass up to their parent instead.
function donationTarget_(me) {
  if (me.role === 'admin' || hasDownline_(me)) {
    return { ownerId: me.id, label: 'your team' };
  }
  const parent = me.parentId ? userById_(me.parentId) : null;
  if (!parent) return null;
  return { ownerId: parent.id, label: parent.name || parent.email };
}

// Everyone active, for the share picker. Agents seeing the full roster is
// intentional — sharing a lead is not a permission grant.
function rosterFor_(me) {
  if (!me) return { roster: [] };
  return {
    roster: usersAll_()
      .filter(function(u) { return u.status === 'active' && u.id !== me.id; })
      .map(function(u) { return { id: u.id, name: u.name, email: u.email, role: u.role }; })
      .sort(function(a, b) { return String(a.name).localeCompare(String(b.name)); })
  };
}

// Walks one batch, applying `fn` to every row the caller is allowed to touch.
// Reserved rows are skipped: changing ownership under someone mid-call would
// pull the lead out from under them.
function eachBatchRow_(me, batchId, state, fn) {
  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  if (!sheet) return { error: 'No sheet for ' + state };
  const lr = sheet.getLastRow();
  if (lr < 2) return { error: 'Nothing there.' };

  const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
  let changed = 0, skippedLocked = 0, notMine = 0;

  data.forEach(function(row, i) {
    if (String(row[ix_('Batch ID')] || '') !== batchId) return;
    const owner = String(row[ix_('Owner ID')] || '');
    if (me.role !== 'admin' && owner !== me.id) { notMine++; return; }
    if (row[ix_('Locked By')]) { skippedLocked++; return; }
    fn(sheet, i + 2, row);
    changed++;
  });
  return { success: true, changed: changed, skippedLocked: skippedLocked, notMine: notMine };
}

function setBatchVisibility_(me, body) {
  if (!me) return { error: 'No user record.' };
  const vis = String(body.visibility || '').toLowerCase();
  if ([VISIBILITY.POOL, VISIBILITY.EXCLUSIVE].indexOf(vis) === -1) return { error: 'Bad visibility.' };

  const out = eachBatchRow_(me, body.batchId, body.state, function(sheet, rowIndex) {
    sheet.getRange(rowIndex, COL['Visibility']).setValue(vis);
  });
  if (out.error) return out;
  logActivity_(me, 'setVisibility', body.batchId + ' -> ' + vis + ' (' + out.changed + ')', body.state);
  invalidateStates_(me);
  return out;
}

function shareBatch_(me, body) {
  if (!me) return { error: 'No user record.' };
  const ids = (body.userIds || []).map(function(x) { return String(x).trim(); }).filter(Boolean);
  const value = ids.join(',');

  const out = eachBatchRow_(me, body.batchId, body.state, function(sheet, rowIndex) {
    sheet.getRange(rowIndex, COL['Shared With']).setValue(value);
  });
  if (out.error) return out;
  logActivity_(me, 'shareBatch', body.batchId + ' -> [' + value + '] (' + out.changed + ')', body.state);
  invalidateStates_(me);
  return out;
}

function donateBatch_(me, body) {
  if (!me) return { error: 'No user record.' };
  const target = donationTarget_(me);
  if (!target) return { error: 'You have no manager above you to donate to.' };

  const donatedAt = stamp_();
  const out = eachBatchRow_(me, body.batchId, body.state, function(sheet, rowIndex) {
    sheet.getRange(rowIndex, COL['Owner ID']).setValue(target.ownerId);
    sheet.getRange(rowIndex, COL['Visibility']).setValue(VISIBILITY.POOL);
    sheet.getRange(rowIndex, COL['Shared With']).setValue('');
    sheet.getRange(rowIndex, COL['Donated By']).setValue(me.name || me.email);
    sheet.getRange(rowIndex, COL['Donated At']).setValue(donatedAt);
  });
  if (out.error) return out;
  out.destination = target.label;
  logActivity_(me, 'donateBatch', body.batchId + ' -> ' + target.ownerId + ' (' + out.changed + ')', body.state);
  invalidateStates_(me);
  return out;
}

// Where a donation would land, so the UI can name it before asking.
function donationInfo_(me) {
  const t = donationTarget_(me);
  return t ? { destination: t.label, ownerId: t.ownerId }
           : { destination: '', ownerId: '' };
}

// ══════════════════════════════════════════════════════════════════
// LEAD EDITING
// ══════════════════════════════════════════════════════════════════
// Anyone who can see a lead can correct it. Bad data is worse than no data
// on a dialer — a wrong number cannot go back to the pool until someone
// fixes it, and only the person on the call knows what it should say.
//
// Every change is logged before-and-after, because the sheet only ever holds
// the current value: the activity log is the sole record of who changed what.
const EDITABLE_FIELDS = [
  'First Name', 'Last Name', 'Phone', 'Email', 'Address', 'City', 'Zip',
  'Lead Type', 'Beneficiary', 'Hobby', 'Age', 'DOB', 'Lead Source'
];

function updateLead_(me, body) {
  if (!me) return { error: 'No user record.' };
  const state = String(body.state || '').toUpperCase();
  if (!sheets_()[state]) return { error: 'Unknown state: ' + state };

  const rowIndex = Number(body.rowIndex);
  if (!rowIndex || rowIndex < 2) return { error: 'Bad row.' };

  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const row = sheet.getRange(rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
  if (!canSee_(row, me)) return { error: 'not_permitted' };

  const fields = body.fields || {};
  const changes = [];

  EDITABLE_FIELDS.forEach(function(name) {
    if (!(name in fields)) return;
    let next = String(fields[name] === null || fields[name] === undefined ? '' : fields[name]).trim();
    if (name === 'Phone') next = next.replace(/\D/g, '');
    const prev = String(row[ix_(name)] === null || row[ix_(name)] === undefined ? '' : row[ix_(name)]).trim();
    if (prev === next) return;
    sheet.getRange(rowIndex, COL[name]).setValue(next);
    row[ix_(name)] = next;
    changes.push(name + ': "' + prev + '" -> "' + next + '"');
  });

  if (!changes.length) return { success: true, changed: 0 };

  // Name is the composed display value, so it has to follow its parts.
  const composed = composeName_(row[ix_('First Name')], row[ix_('Last Name')]);
  if (composed && composed !== String(row[ix_('Name')] || '').trim()) {
    sheet.getRange(rowIndex, COL['Name']).setValue(composed);
    row[ix_('Name')] = composed;
  }

  sheet.getRange(rowIndex, COL['Last Activity At']).setValue(stamp_());
  logActivity_(me, 'editLead',
    (row[ix_('Lead ID')] || ('row ' + rowIndex)) + ' — ' + changes.join('; '), state);

  return {
    success: true,
    changed: changes.length,
    lead: Object.assign({ rowIndex: rowIndex, state: state }, rowToObj(row))
  };
}

// ══════════════════════════════════════════════════════════════════
// DCID REVIEW
// ══════════════════════════════════════════════════════════════════
// DCID is a crash-out, and agents disposition it under pressure mid-call.
// A manager or admin looks at them before they are lost: back to the pool if
// the agent was hasty, archived if genuinely dead. Either way the lead row
// survives — archiving is a status, not a delete, so the history stays.
/**
 * A policy written outside the CRM — a referral, a walk-in, a client who rang
 * the agent directly. There was no lead, so there is no row to disposition.
 *
 * Creates the lead and the sale in one step. The row it writes is deliberately
 * indistinguishable from any other sale afterwards: it appears in the sold
 * workspace, counts toward AP and the leaderboard, and can be booked for ERS —
 * which matters, because an outside sale is exactly the kind that produces
 * referrals.
 *
 * Refuses rather than duplicates when the phone is already in the CRM. A second
 * row for the same person splits their history, and the right move is almost
 * always to mark the lead they already have as sold. The caller is told which
 * lead it is so they can go and do that.
 */
function actionAddOutsideSale(me, body) {
  if (!me) return { error: 'auth_required' };

  const name = String(body.name || '').trim();
  if (!name) return { error: 'Client name is required.' };

  const phone = phoneKey_(body.phone);
  if (phone.length < 10) return { error: 'A 10-digit phone number is required.' };

  const st = String(body.state || '').toUpperCase();
  if (!US_STATES[st]) return { error: 'Pick the state the client lives in.' };

  const monthly = Number(String(body.premium || '').replace(/[^0-9.]/g, '')) || 0;
  if (monthly <= 0) return { error: 'Monthly premium is required.' };
  if (!String(body.carrier || '').trim()) return { error: 'Carrier is required.' };

  if (!ensureStateSheet_(st)) return { error: 'Could not open the ' + st + ' sheet.' };

  // One at a time, or two agents adding the same client in the same second both
  // read the same next id and one row overwrites the other.
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { error: 'busy, try again' }; }

  try {
    const sheet = SpreadsheetApp.openById(sheets_()[st]).getSheetByName('Leads');
    const lr = sheet.getLastRow();

    // Already in the CRM? Say so instead of creating a twin.
    if (lr >= 2) {
      const cols = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
      for (let i = 0; i < cols.length; i++) {
        if (phoneKey_(cols[i][ix_('Phone')]) !== phone) continue;
        return {
          error: 'That number is already in the CRM as ' +
                 (String(cols[i][ix_('Name')] || '') || 'a lead') +
                 ' (' + String(cols[i][ix_('Lead ID')] || '') + '). ' +
                 'Open that lead and mark it sold so the history stays on one record.',
          duplicate: { state: st, rowIndex: i + 2,
                       leadId: String(cols[i][ix_('Lead ID')] || ''),
                       name: String(cols[i][ix_('Name')] || ''),
                       status: String(cols[i][ix_('Status')] || '') }
        };
      }
    }

    const now = stamp_();
    const parts = splitName_(name);
    const row = new Array(LEAD_COLS.length).fill('');

    row[ix_('Lead ID')]     = st + '-' + ('000000' + nextLeadSeq_(sheet, st)).slice(-6);
    row[ix_('Status')]      = STATUS.SOLD;
    row[ix_('Status At')]   = now;
    row[ix_('Status By')]   = me.name || me.email;
    row[ix_('Status Reason')] = 'Sold outside the CRM';
    // Theirs, not the pool's. Nobody else wrote this policy and nobody else
    // should be able to dial the client.
    row[ix_('Visibility')]  = VISIBILITY.EXCLUSIVE;
    row[ix_('Owner ID')]    = me.id || '';
    row[ix_('Name')]        = name;
    row[ix_('First Name')]  = parts[0];
    row[ix_('Last Name')]   = parts[1];
    row[ix_('Phone')]       = phone;
    row[ix_('State')]       = st;
    row[ix_('City')]        = String(body.city || '').trim();
    row[ix_('Zip')]         = String(body.zip || '').trim();
    row[ix_('Address')]     = String(body.address || '').trim();
    row[ix_('Email')]       = String(body.email || '').trim();
    row[ix_('Date Added')]  = now;
    row[ix_('Lead Source')] = 'Outside CRM';
    row[ix_('Uploaded By')] = me.name || me.email;

    row[ix_('Monthly Premium')]     = body.premium || '';
    row[ix_('AP Amount')]           = monthly * 12;
    row[ix_('Carrier')]             = String(body.carrier || '').trim();
    row[ix_('First Draft Date')]    = String(body.firstDraft || '');
    row[ix_('Recurring Draft Date')]= String(body.recurringDraft || '');
    row[ix_('Reason for Policy')]   = String(body.reason || '');
    row[ix_('Sale Notes')]          = String(body.notes || '');
    // The sale date the agent gives, because an outside sale is often written
    // up days after it happened. Falls back to now.
    row[ix_('Sold Date')]           = body.soldDate || now;
    row[ix_('Sold Agent')]          = me.name || me.email;
    row[ix_('Follow Up At')]        = Utilities.formatDate(
      new Date((parseStamp_(body.soldDate) || Date.now()) + SOLD_FOLLOWUP_DAYS * 86400000),
      TZ, 'yyyy-MM-dd');

    const at = lr + 1;
    // Text format, or a leading zero is eaten and the number becomes undialable.
    sheet.getRange(at, COL['Phone'], 1, 1).setNumberFormat('@');
    sheet.getRange(at, 1, 1, LEAD_COLS.length).setValues([row]);
    bumpStateCount_(st, 1);
    invalidateStates_(me);

    logActivity_(me, 'outsideSale',
                 row[ix_('Lead ID')] + ' — ' + name + ' $' + monthly + '/mo', st);

    return { success: true, state: st, rowIndex: at,
             leadId: row[ix_('Lead ID')], ap: monthly * 12 };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Every policy written anywhere in this manager's downline, with its detail.
 *
 * adminStats gives counts; this gives the sales themselves — who wrote what,
 * for how much, with which carrier — which is what a manager actually reviews.
 * Scoped on the SELLER rather than on lead ownership: the question is "what did
 * my people write", and a rep can sell a lead owned by someone else.
 */
function adminSales(me, range) {
  if (!me || (me.role !== 'admin' && me.role !== 'manager')) return { error: 'not_permitted' };
  const scope = scopeNamesFor_(me);          // null for admin = everyone
  const cutoff = getRangeCutoff(range || 'today');
  const out = [];

  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();

    data.forEach(function(row, i) {
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.SOLD) return;

      // Same fallback as everywhere else: a sale dispositioned in Trellus has
      // neither Sold Agent nor Sold Date, only the generic Status pair.
      const seller = String(row[ix_('Sold Agent')] || row[ix_('Status By')] || '');
      if (!inScope_(scope, seller)) return;

      const at = row[ix_('Sold Date')] || row[ix_('Status At')];
      if (!at || !dateInRange(at, cutoff)) return;

      const monthly = Number(String(row[ix_('Monthly Premium')] || '')
                        .replace(/[^0-9.]/g, '')) || 0;
      out.push({
        state: code,
        rowIndex: i + 2,
        leadId: String(row[ix_('Lead ID')] || ''),
        name: String(row[ix_('Name')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        city: String(row[ix_('City')] || ''),
        agent: seller,
        premium: monthly,
        ap: Number(row[ix_('AP Amount')]) || 0,
        carrier: String(row[ix_('Carrier')] || ''),
        firstDraft: fmtDate(row[ix_('First Draft Date')]),
        recurringDraft: String(row[ix_('Recurring Draft Date')] || ''),
        reason: String(row[ix_('Reason for Policy')] || ''),
        notes: String(row[ix_('Sale Notes')] || ''),
        soldDate: fmtDateTime(at),
        soldSort: parseStamp_(at) || 0,
        ersStatus: String(row[ix_('ERS Status')] || ''),
        referrals: Number(row[ix_('Referral Count')]) || 0,
        needsDetails: saleNeedsDetails_(row)
      });
    });
  });

  out.sort(function(a, b) { return b.soldSort - a.soldSort; });

  const totals = out.reduce(function(t, s) {
    t.policies++; t.ap += s.ap;
    if (s.needsDetails) t.needsDetails++;
    return t;
  }, { policies: 0, ap: 0, needsDetails: 0 });

  // Per agent, so a manager can see the split without doing the arithmetic.
  const byAgent = {};
  out.forEach(function(s) {
    const k = s.agent || '(unattributed)';
    byAgent[k] = byAgent[k] || { agent: k, policies: 0, ap: 0, needsDetails: 0 };
    byAgent[k].policies++;
    byAgent[k].ap += s.ap;
    if (s.needsDetails) byAgent[k].needsDetails++;
  });

  return {
    range: range || 'today',
    sales: out,
    totals: totals,
    byAgent: Object.keys(byAgent).map(function(k) { return byAgent[k]; })
                .sort(function(a, b) { return b.ap - a.ap; })
  };
}

function dcidQueue_(me) {
  if (!me || (me.role !== 'admin' && me.role !== 'manager')) return { error: 'not_permitted' };

  const scope = scopeNamesFor_(me);      // null for admin = everyone
  const items = [];

  activeStates_().forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;
    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();

    data.forEach(function(row, i) {
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.DCID) return;
      if (String(row[ix_('DCID Review')] || '').toLowerCase() !== 'pending') return;
      // Only this manager's branch; admin sees the lot.
      if (!inScope_(scope, row[ix_('DCID Agent')])) return;

      items.push({
        state: code, rowIndex: i + 2,
        leadId: String(row[ix_('Lead ID')] || ''),
        name: String(row[ix_('Name')] || ''),
        phone: String(row[ix_('Phone')] || ''),
        city: String(row[ix_('City')] || ''),
        attempts: Number(row[ix_('Attempts')]) || 0,
        agent: String(row[ix_('DCID Agent')] || ''),
        reason: String(row[ix_('DCID Reason')] || ''),
        at: fmtDateTime(row[ix_('DCID Date')])
      });
    });
  });

  items.sort(function(a, b) { return String(b.at).localeCompare(String(a.at)); });
  return { items: items };
}

function reviewDcid_(me, body) {
  if (!me || (me.role !== 'admin' && me.role !== 'manager')) return { error: 'not_permitted' };
  const decision = String(body.decision || '');
  if (['pool', 'archive'].indexOf(decision) === -1) return { error: 'Bad decision.' };

  const items = body.items || [];
  if (!items.length) return { error: 'Nothing selected.' };

  const now = stamp_();
  let done = 0;

  // Group by state so each spreadsheet is opened once, not once per lead.
  const byState = {};
  items.forEach(function(it) {
    (byState[it.state] = byState[it.state] || []).push(Number(it.rowIndex));
  });

  Object.keys(byState).forEach(function(code) {
    if (!sheets_()[code]) return;
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    if (!sheet) return;

    byState[code].forEach(function(rowIndex) {
      if (!rowIndex || rowIndex < 2) return;
      const row = sheet.getRange(rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
      if (String(row[ix_('Status')] || '').toLowerCase() !== STATUS.DCID) return;

      sheet.getRange(rowIndex, COL['DCID Review']).setValue(decision === 'pool' ? 'returned' : 'archived');
      sheet.getRange(rowIndex, COL['DCID Reviewed By']).setValue(me.email);
      sheet.getRange(rowIndex, COL['DCID Reviewed At']).setValue(now);

      if (decision === 'pool') {
        // Back into rotation, with the attempt history intact so it is not
        // dialled straight back to the top of the queue.
        sheet.getRange(rowIndex, COL['Status']).setValue(STATUS.NEW);
        sheet.getRange(rowIndex, COL['Status Reason']).setValue('DCID returned by ' + me.name);
        clearLock_(sheet, rowIndex);
      } else {
        sheet.getRange(rowIndex, COL['Status']).setValue(STATUS.ARCHIVED);
        sheet.getRange(rowIndex, COL['Archived At']).setValue(now);
        sheet.getRange(rowIndex, COL['Archived By']).setValue(me.email);
      }
      sheet.getRange(rowIndex, COL['Status At']).setValue(now);
      done++;
    });
  });

  logActivity_(me, 'reviewDcid', decision + ' x' + done, '');
  return { success: true, changed: done };
}

// One lead rather than a whole batch. An agent working a list wants to hand
// off the ones that went nowhere without giving up the rest.
function oneLead_(me, body) {
  const state = String(body.state || '').toUpperCase();
  if (!sheets_()[state]) return { error: 'Unknown state: ' + state };
  const rowIndex = Number(body.rowIndex);
  if (!rowIndex || rowIndex < 2) return { error: 'Bad row.' };

  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const row = sheet.getRange(rowIndex, 1, 1, LEAD_COLS.length).getValues()[0];
  if (!canSee_(row, me)) return { error: 'not_permitted' };

  // Giving a lead away or sharing it is an owner's decision, not a viewer's.
  const owner = String(row[ix_('Owner ID')] || '');
  if (me.role !== 'admin' && owner !== me.id) {
    return { error: 'That lead is not yours to give away.' };
  }
  return { sheet: sheet, row: row, rowIndex: rowIndex, state: state };
}

function donateLead_(me, body) {
  if (!me) return { error: 'No user record.' };
  const target = donationTarget_(me);
  if (!target) return { error: 'You have no manager above you to donate to.' };

  const ctx = oneLead_(me, body);
  if (ctx.error) return ctx;

  // Someone else mid-call on it keeps it; the donor's own lock is fine, they
  // are the one handing it over.
  const lockedBy = String(ctx.row[ix_('Locked By')] || '');
  if (lockedBy && !lockOwnerIsMe_(lockedBy, me)) {
    return { error: 'Someone is dialing that lead right now.' };
  }

  const now = stamp_();
  ctx.sheet.getRange(ctx.rowIndex, COL['Owner ID']).setValue(target.ownerId);
  ctx.sheet.getRange(ctx.rowIndex, COL['Visibility']).setValue(VISIBILITY.POOL);
  ctx.sheet.getRange(ctx.rowIndex, COL['Shared With']).setValue('');
  ctx.sheet.getRange(ctx.rowIndex, COL['Donated By']).setValue(me.name || me.email);
  ctx.sheet.getRange(ctx.rowIndex, COL['Donated At']).setValue(now);
  clearLock_(ctx.sheet, ctx.rowIndex);

  logActivity_(me, 'donateLead',
    (ctx.row[ix_('Lead ID')] || ('row ' + ctx.rowIndex)) + ' -> ' + target.label, ctx.state);
  invalidateStates_(me);
  return { success: true, destination: target.label };
}

function shareLead_(me, body) {
  if (!me) return { error: 'No user record.' };
  const ctx = oneLead_(me, body);
  if (ctx.error) return ctx;

  const ids = (body.userIds || []).map(function(x) { return String(x).trim(); }).filter(Boolean);
  ctx.sheet.getRange(ctx.rowIndex, COL['Shared With']).setValue(ids.join(','));
  logActivity_(me, 'shareLead',
    (ctx.row[ix_('Lead ID')] || ('row ' + ctx.rowIndex)) + ' -> [' + ids.join(',') + ']', ctx.state);
  invalidateStates_(me);
  return { success: true, shared: ids.length };
}

// Correcting a mistyped email. Without this a single wrong character means the
// account can never be signed into and has to be abandoned, since sign-in is
// matched on the Google address.
function changeUserEmail_(actor, userId, newEmail) {
  if (!actor) return { error: 'No user record.' };
  const target = userById_(userId);
  if (!target) return { error: 'No such user.' };
  if (!canManage_(actor, target)) return { error: 'not_permitted' };

  const email = String(newEmail || '').trim().toLowerCase();
  if (!email || email.indexOf('@') === -1 || /\s/.test(email)) {
    return { error: 'That is not a valid email address.' };
  }
  if (email === String(target.email || '').toLowerCase()) {
    return { error: 'That is already their email.' };
  }
  const clash = userByEmail_(email);
  if (clash && clash.id !== target.id) {
    return { error: 'Another account already uses that email.' };
  }

  const sh = authSS_().getSheetByName(USERS_SHEET);
  sh.getRange(target.row, USER_COLS.indexOf('Email') + 1).setValue(email);
  logActivity_(actor, 'changeUserEmail', target.email + ' -> ' + email, '');

  // Sessions are keyed on email, so any existing session for the old address
  // stops resolving and they sign in again — correct, and worth saying so.
  return { success: true, email: email, wasSignedIn: !!target.lastLogin };
}

// Which of these numbers the uploader already has in a state. Checked before
// upload so a list bought twice, or overlapping lists from the same vendor,
// do not quietly become two copies of the same person to call.
//
// DCID is deliberately excluded: that lead crashed out, and re-uploading is
// how it gets another attempt. Flagging it would block the one case where a
// second copy is wanted.
/**
 * One canonical form for comparing numbers.
 *
 * The sheet holds both shapes — 525 rows as ten digits and 297 as 1 + ten at
 * the last count — so comparing raw digits made the same person two different
 * people. The duplicate check missed them and agents uploaded rows that were
 * already there.
 */
function phoneKey_(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && d.charAt(0) === '1') return d.slice(1);
  if (d.length > 11) return (d.charAt(0) === '1' ? d.substr(1, 10) : d.substr(0, 10));
  return d;
}

function existingLeads_(me, body) {
  if (!me) return { error: 'No user record.' };
  const state = String(body.state || '').toUpperCase();
  if (!sheets_()[state]) return { matches: {} };

  const wanted = {};
  (body.phones || []).forEach(function(p) {
    const d = phoneKey_(p);
    if (d) wanted[d] = true;
  });
  if (!Object.keys(wanted).length) return { matches: {} };

  const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
  const lr = sheet ? sheet.getLastRow() : 0;
  if (lr < 2) return { matches: {} };

  const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
  const matches = {};

  data.forEach(function(row) {
    const phone = phoneKey_(row[ix_('Phone')]);
    if (!phone || !wanted[phone]) return;
    if (!canSee_(row, me)) return;                 // not theirs to know about

    const status = String(row[ix_('Status')] || '').toLowerCase();
    if (status === STATUS.DCID) return;            // re-uploading is how it gets retried
    if (status === STATUS.ARCHIVED || status === STATUS.REMOVED) return;

    // Several rows can share a number; report the one furthest along.
    const rank = { sold: 5, callback: 4, wrong: 3, review: 2, new: 1 };
    const prev = matches[phone];
    if (prev && (rank[prev.status] || 0) >= (rank[status] || 0)) return;

    matches[phone] = {
      name: String(row[ix_('Name')] || ''),
      status: status || 'new',
      leadId: String(row[ix_('Lead ID')] || ''),
      attempts: Number(row[ix_('Attempts')]) || 0,
      source: String(row[ix_('Lead Source')] || ''),
      added: fmtDateTime(row[ix_('Date Added')]),
      lastCall: fmtDateTime(row[ix_('Last Call Start')])
    };
  });

  return { matches: matches };
}

// ══════════════════════════════════════════════════════════════════
// MIGRATION — run once from the editor, after pasting this file
// ══════════════════════════════════════════════════════════════════
// Folds the old six tabs into one, mapping columns by name and deriving
// Status from whichever tab a row was sitting in. Old tabs are renamed,
// never deleted, so this is reversible if the result looks wrong.
function migrateLeadSchema() {
  const OLD_LEAD_COLS = [
    'Name', 'Phone', 'Email', 'Address', 'City', 'State',
    'Lead Type', 'Beneficiary', 'Hobby', 'Age', 'DOB',
    'Status', 'Locked By', 'Locked At',
    'Attempts', 'Last Call Agent', 'Last Call Start', 'Last Call End', 'Last Call Duration',
    'Date Added'
  ];
  // tab → [status, extra column names appended after the shared block]
  const OLD_TABS = {
    'Leads':         [STATUS.NEW,      []],
    'Callbacks':     [STATUS.CALLBACK, ['Callback Date', 'Callback Time', 'Scheduled By', 'Scheduled Date']],
    'DCID':          [STATUS.DCID,     ['DCID Reason', 'DCID Date', 'DCID Agent']],
    'Sold':          [STATUS.SOLD,     ['Monthly Premium', 'Carrier', 'First Draft Date',
                                        'Recurring Draft Date', 'Reason for Policy', 'Sale Notes',
                                        'Sold Date', 'Sold Agent']],
    'Wrong Numbers': [STATUS.WRONG,    ['Wrong Number Date', 'Wrong Number Agent']],
    'Review':        [STATUS.REVIEW,   ['Status At', 'Status Reason']]
  };

  const report = [];

  Object.keys(sheets_()).forEach(function(state) {
    const ss = SpreadsheetApp.openById(sheets_()[state]);

    // Already migrated? A new-schema Leads tab starts with 'Lead ID'. Re-reading
    // it through the old column map would produce garbage, so stop here instead.
    const current = ss.getSheetByName('Leads');
    if (current && current.getLastColumn() > 0 &&
        String(current.getRange(1, 1).getValue()).trim() === 'Lead ID') {
      report.push(state + ': already migrated, skipped');
      return;
    }

    const rows = [];
    let seq = 0;

    Object.keys(OLD_TABS).forEach(function(tabName) {
      const sheet = ss.getSheetByName(tabName);
      if (!sheet) return;
      const lr = sheet.getLastRow();
      if (lr < 2) return;

      const status = OLD_TABS[tabName][0];
      const extras = OLD_TABS[tabName][1];
      const oldCols = OLD_LEAD_COLS.concat(extras);
      const data = sheet.getRange(2, 1, lr - 1, Math.min(oldCols.length, sheet.getLastColumn())).getValues();

      data.forEach(function(old) {
        if (!old[0] && !old[1]) return;                 // no name and no phone: junk row
        const row = new Array(LEAD_COLS.length).fill('');

        oldCols.forEach(function(name, i) {
          if (name === 'Status') return;                // old Status was the lock flag
          if (COL[name]) row[COL[name] - 1] = old[i];
        });

        const sp = splitName_(row[ix_('Name')]);
        row[ix_('First Name')] = sp[0];
        row[ix_('Last Name')]  = sp[1];

        seq++;
        row[ix_('Lead ID')]    = state + '-' + ('000000' + seq).slice(-6);
        row[ix_('Status')]     = status;
        row[ix_('State')]      = state;
        row[ix_('Visibility')] = VISIBILITY.POOL;
        row[ix_('Owner ID')]   = '';                    // unowned = whole-company pool
        row[ix_('Locked By')]  = '';                    // no reservation survives a migration
        row[ix_('Locked At')]  = '';

        // Backfill AP so the leaderboard has something to rank on.
        if (status === STATUS.SOLD) {
          const m = Number(String(row[ix_('Monthly Premium')] || '').replace(/[^0-9.]/g, '')) || 0;
          row[ix_('AP Amount')] = m * 12;
        }
        if (status === STATUS.DCID) row[ix_('DCID Review')] = 'pending';
        if (status === STATUS.CALLBACK) {
          row[ix_('Callback Hold Until')] =
            holdUntil_(row[ix_('Callback Date')], row[ix_('Callback Time')]);
        }
        rows.push(row);
      });

      renameUnique_(ss, sheet, tabName + '_old');
    });

    const fresh = ss.insertSheet('Leads');
    fresh.getRange(1, 1, 1, LEAD_COLS.length)
         .setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#e8f0fe');
    fresh.setFrozenRows(1);
    if (rows.length) {
      fresh.getRange(2, COL['Phone'], rows.length, 1).setNumberFormat('@');
      fresh.getRange(2, COL['Callback Date'], rows.length, 2).setNumberFormat('@');
      fresh.getRange(2, 1, rows.length, LEAD_COLS.length).setValues(rows);
    }
    report.push(state + ': ' + rows.length + ' leads');
  });

  const msg = 'Migrated — ' + report.join(', ') + '. Old tabs kept with an _old suffix.';
  Logger.log(msg);
  return msg;
}

// Rename without ever colliding — a half-finished earlier run may have
// already taken the plain name.
function renameUnique_(ss, sheet, base) {
  let name = base, n = 2;
  while (ss.getSheetByName(name)) { name = base + '_' + n; n++; }
  sheet.setName(name);
  return name;
}

// Adds the two name columns to sheets migrated before they existed, and
// splits the existing Name into them. Safe to re-run: it only fills blanks.
function backfillNameParts() {
  const report = [];
  Object.keys(sheets_()).forEach(function(state) {
    const sheet = SpreadsheetApp.openById(sheets_()[state]).getSheetByName('Leads');
    if (!sheet) { report.push(state + ': no Leads tab'); return; }

    // Widen the sheet and rewrite the header to the current schema.
    if (sheet.getMaxColumns() < LEAD_COLS.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), LEAD_COLS.length - sheet.getMaxColumns());
    }
    sheet.getRange(1, 1, 1, LEAD_COLS.length)
         .setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#e8f0fe');

    const lr = sheet.getLastRow();
    if (lr < 2) { report.push(state + ': header updated, no rows'); return; }

    const names = sheet.getRange(2, COL['Name'], lr - 1, 1).getValues();
    const parts = sheet.getRange(2, COL['First Name'], lr - 1, 2).getValues();
    let filled = 0;
    const out = parts.map(function(p, i) {
      if (String(p[0] || '').trim() || String(p[1] || '').trim()) return p;
      const sp = splitName_(names[i][0]);
      if (sp[0] || sp[1]) filled++;
      return sp;
    });
    sheet.getRange(2, COL['First Name'], out.length, 2).setValues(out);
    report.push(state + ': ' + filled + ' split');
  });
  const msg = report.join(', ');
  Logger.log(msg);
  return msg;
}

// Retires the seeded test leads. They carry plausible-looking phone numbers
// that belong to real people, so leaving them mixed into a live pool means
// an agent eventually dials a stranger. Archived, not deleted, so the row
// and its history survive.
function removeDummyLeads() {
  const names = {};
  DUMMY_LEADS.forEach(function(d) { names[String(d[0]).toLowerCase()] = true; });
  const phones = {};
  DUMMY_LEADS.forEach(function(d) { phones[String(d[1]).replace(/\D/g, '')] = true; });

  const report = [];
  Object.keys(sheets_()).forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    if (!sheet) return;
    const lr = sheet.getLastRow();
    if (lr < 2) return;

    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    let hit = 0;
    data.forEach(function(row, i) {
      const nm = String(row[ix_('Name')] || '').toLowerCase();
      const ph = String(row[ix_('Phone')] || '').replace(/\D/g, '');
      const already = String(row[ix_('Status')] || '').toLowerCase() === STATUS.ARCHIVED;
      // Both must match, so a real lead who happens to share a test name stays.
      if (already || !names[nm] || !phones[ph]) return;
      sheet.getRange(i + 2, COL['Status']).setValue(STATUS.ARCHIVED);
      sheet.getRange(i + 2, COL['Status Reason']).setValue('seeded test lead');
      sheet.getRange(i + 2, COL['Archived At']).setValue(stamp_());
      sheet.getRange(i + 2, COL['Archived By']).setValue('system');
      hit++;
    });
    if (hit) report.push(code + ': ' + hit);
  });
  recountStates();
  const msg = report.length ? 'Archived test leads — ' + report.join(', ')
                            : 'No seeded test leads found.';
  Logger.log(msg);
  return msg;
}

// Empties every state of leads, ready for the first real upload.
//
// The current Leads tab is renamed rather than emptied, so nothing is actually
// destroyed — if this is run by mistake, or the wrong batch turns out to have
// been real, the data is still sitting there under a dated name. A fresh Leads
// tab is created with the current header, so Lead IDs start from 000001 again.
//
// Delete the Leads_cleared_* tabs by hand once you are certain.
/**
 * Takes every lead out of rotation, in every state.
 *
 * Written before launch, when wiping the sheet was routine. It is not routine
 * now — agents are dialling, and one run from the editor dropdown empties their
 * stacks mid-call. Every other destructive function here refuses to run without
 * ENV_LABEL; this one never did.
 *
 * Staging runs freely. Production needs the phrase, and the editor's Run button
 * passes no arguments, so picking this from the dropdown by accident cannot
 * wipe anything — it reports what it would have done and stops.
 *
 *   clearAllLeads()                        // staging: wipes. production: refuses.
 *   clearAllLeads('WIPE PRODUCTION LEADS') // production: wipes.
 *
 * Rows are never deleted either way — the tab is renamed Leads_cleared_<stamp>
 * and a fresh one takes its place, so a mistake is recoverable.
 */
function clearAllLeads(confirmPhrase) {
  const PHRASE = 'WIPE PRODUCTION LEADS';
  if (!envLabel_() && String(confirmPhrase || '') !== PHRASE) {
    let total = 0;
    const per = [];
    Object.keys(sheets_()).forEach(function(code) {
      try {
        const sh = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
        const n = sh ? Math.max(0, sh.getLastRow() - 1) : 0;
        if (n) { per.push(code + ': ' + n); total += n; }
      } catch (e) {}
    });
    const msg = 'REFUSED — this is production.\n\n' +
                'Would have cleared ' + total + ' leads:\n  ' + per.join('\n  ') +
                '\n\nAgents are dialling against these. If you really mean it, call:\n' +
                "  clearAllLeads('" + PHRASE + "')\n\n" +
                'The old rows are kept as Leads_cleared_<timestamp> either way.';
    Logger.log(msg);
    return msg;
  }

  const stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd_HHmm');
  const report = [];
  let wiped = 0;

  Object.keys(sheets_()).forEach(function(code) {
    const ss = SpreadsheetApp.openById(sheets_()[code]);
    const sheet = ss.getSheetByName('Leads');
    if (!sheet) return;

    const rows = Math.max(0, sheet.getLastRow() - 1);
    if (!rows) return;                       // already empty, leave it alone

    renameUnique_(ss, sheet, 'Leads_cleared_' + stamp);

    const fresh = ss.insertSheet('Leads');
    fresh.getRange(1, 1, 1, LEAD_COLS.length)
         .setValues([LEAD_COLS]).setFontWeight('bold').setBackground('#e8f0fe');
    fresh.setFrozenRows(1);
    fresh.getRange(2, COL['Phone'], fresh.getMaxRows() - 1, 1).setNumberFormat('@');
    fresh.getRange(2, COL['Callback Date'], fresh.getMaxRows() - 1, 2).setNumberFormat('@');

    report.push(code + ': ' + rows);
    wiped += rows;
  });

  // Counts and cached pickers both describe leads that no longer exist.
  recountStates();
  try { CacheService.getScriptCache().put('states_ver', String(Date.now()), 21600); } catch (e) {}

  const msg = wiped
    ? 'Cleared ' + wiped + ' leads — ' + report.join(', ') +
      '.\nOld data kept in Leads_cleared_' + stamp + ' in each sheet; delete those tabs when you are sure.' +
      '\nEvery state now starts empty and Lead IDs restart at 000001.'
    : 'Nothing to clear — every state was already empty.';
  Logger.log(msg);
  return msg;
}

// Retires every generated test lead, wherever it landed. They all carry a
// number in the 555-0100..0199 block reserved for fiction, which nothing real
// can use — so this is exact, and cannot catch a genuine lead.
//
// Run before agents start. Otherwise a 150-lead stack comes back mostly
// unroutable numbers and the agent spends the morning listening to dead air.
// Archived, not deleted: the rows and their history stay.
function removeTestLeads() {
  const report = [];
  let total = 0;

  Object.keys(sheets_()).forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;

    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    const now = stamp_();
    let hit = 0;

    data.forEach(function(row, i) {
      const phone = String(row[ix_('Phone')] || '').replace(/\D/g, '');
      // 1 + area code + 555 + 01xx
      if (!/^1\d{3}55501\d{2}$/.test(phone)) return;
      if (String(row[ix_('Status')] || '').toLowerCase() === STATUS.ARCHIVED) return;

      sheet.getRange(i + 2, COL['Status']).setValue(STATUS.ARCHIVED);
      sheet.getRange(i + 2, COL['Status Reason']).setValue('generated test lead');
      sheet.getRange(i + 2, COL['Archived At']).setValue(now);
      sheet.getRange(i + 2, COL['Archived By']).setValue('system');
      clearLock_(sheet, i + 2);
      hit++;
    });
    if (hit) { report.push(code + ': ' + hit); total += hit; }
  });

  recountStates();
  const msg = total
    ? 'Archived ' + total + ' test leads — ' + report.join(', ') + '. Real leads untouched.'
    : 'No test leads found.';
  Logger.log(msg);
  return msg;
}

// Counts what each state would actually hand an agent, and how much of it is
// test data. Read-only — run it before and after.
function poolReport() {
  const out = [];
  Object.keys(sheets_()).forEach(function(code) {
    const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
    const lr = sheet ? sheet.getLastRow() : 0;
    if (lr < 2) return;

    const data = sheet.getRange(2, 1, lr - 1, LEAD_COLS.length).getValues();
    let dialable = 0, fake = 0;
    data.forEach(function(row) {
      const st = String(row[ix_('Status')] || '').toLowerCase();
      if (DIALABLE.indexOf(st) === -1) return;
      dialable++;
      const phone = String(row[ix_('Phone')] || '').replace(/\D/g, '');
      if (/^1\d{3}55501\d{2}$/.test(phone)) fake++;
    });
    if (dialable) {
      out.push(code + ': ' + dialable + ' dialable, ' + fake + ' of them test (' +
               (dialable - fake) + ' real)');
    }
  });
  const msg = out.length ? out.join('\n') : 'No dialable leads anywhere.';
  Logger.log(msg);
  return msg;
}

// Read-only. Confirms the script's timezone agrees with TZ and that a stamp
// written now reads back as written now — the check that would have caught
// stacks releasing the moment they were reserved.
function checkClock() {
  const written = stamp_();
  const readBack = parseStamp_(written);
  const driftMin = Math.round((Date.now() - readBack) / 60000);
  let scriptTz = '(unknown)';
  try { scriptTz = Session.getScriptTimeZone(); } catch (e) {}
  let sheetTz = '(unknown)';
  try { sheetTz = SpreadsheetApp.openById(sheets_()[Object.keys(sheets_())[0]]).getSpreadsheetTimeZone(); } catch (e) {}

  const msg = 'TZ constant : ' + TZ +
    '\nScript zone : ' + scriptTz +
    '\nSheet zone  : ' + sheetTz +
    '\nStamp now   : ' + written +
    '\nReads back  : ' + driftMin + ' minutes ago' +
    '\n\n' + (Math.abs(driftMin) <= 1
      ? 'Correct. A lead reserved now will not look idle.'
      : 'WRONG — a lead reserved now already looks ' + driftMin +
        ' minutes old, so the idle sweep will release stacks immediately.');
  Logger.log(msg);
  return msg;
}

// Read-only: the header and one row side by side, so column drift is
// obvious before a large upload lands on top of it. Pass a state code.
function inspectLeadRow(stateCode) {
  const code = String(stateCode || 'OH').toUpperCase();
  if (!sheets_()[code]) return 'No sheet for ' + code;
  const sheet = SpreadsheetApp.openById(sheets_()[code]).getSheetByName('Leads');
  if (!sheet) return code + ': no Leads tab';

  const width = sheet.getLastColumn();
  const header = sheet.getRange(1, 1, 1, width).getValues()[0];
  const lines = [code + ': ' + width + ' columns, ' +
                 Math.max(0, sheet.getLastRow() - 1) + ' rows'];

  const mismatch = [];
  LEAD_COLS.forEach(function(name, i) {
    if (String(header[i] || '').trim() !== name) {
      mismatch.push('col ' + (i + 1) + ' expected "' + name + '" got "' + (header[i] || '') + '"');
    }
  });
  lines.push(mismatch.length ? 'HEADER MISMATCH:\n  ' + mismatch.join('\n  ')
                             : 'Header matches the schema exactly.');

  if (sheet.getLastRow() >= 2) {
    const row = sheet.getRange(2, 1, 1, width).getValues()[0];
    lines.push('\nFirst row:');
    header.forEach(function(h, i) {
      const v = row[i];
      if (v !== '' && v !== null && v !== undefined) {
        lines.push('  ' + (String(h) + '                    ').slice(0, 20) + ' = ' + v);
      }
    });
  }
  const msg = lines.join('\n');
  Logger.log(msg);
  return msg;
}

// What state is each spreadsheet actually in? Read-only.
function inspectSheets() {
  const out = [];
  Object.keys(sheets_()).forEach(function(state) {
    const ss = SpreadsheetApp.openById(sheets_()[state]);
    const tabs = ss.getSheets().map(function(sh) {
      return sh.getName() + '(' + Math.max(0, sh.getLastRow() - 1) + ')';
    });
    const leads = ss.getSheetByName('Leads');
    const migrated = !!(leads && leads.getLastColumn() > 0 &&
      String(leads.getRange(1, 1).getValue()).trim() === 'Lead ID');
    out.push(state + ': ' + (migrated ? 'MIGRATED' : 'not migrated') + ' — ' + tabs.join(', '));
  });
  const msg = out.join('\n');
  Logger.log(msg);
  return msg;
}

// ══════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════
const DATE_COLS = new Set(['DOB', 'Date Added', 'Last Call Start', 'Last Call End', 'Locked At',
  'Last Activity At', 'Call Open At', 'Callback Hold Until', 'Status At',
  'DCID Date', 'DCID Reviewed At', 'Sold Date', 'Follow Up At',
  'Wrong Number Date', 'Scheduled Date', 'Archived At']);
function rowToObj(row) {
  const obj = {};
  LEAD_COLS.forEach((col, i) => {
    const key = col.replace(/\s+/g, '_').toLowerCase();
    // Format Date-type columns as strings so JSON doesn't serialize them as ISO
    obj[key] = DATE_COLS.has(col) ? fmtDateTime(row[i]) : row[i];
  });
  // The UI has read these camelCase keys since before callbacks lived on the
  // lead row. Keep them rather than rewrite 22 call sites.
  obj.callbackDate = fmtDate(row[ix_('Callback Date')]);
  obj.callbackTime = fmtTime(row[ix_('Callback Time')]);
  return obj;
}


// Format Sheets Date value → 'yyyy-MM-dd' string (empty if null/blank)
// (An earlier fmtDate lived here. It was shadowed by the one below — JavaScript
// keeps the last declaration — so it had never run, and it formatted dates
// differently. Removed rather than left for someone to edit and wonder why
// nothing changed.)
// All Sheets stores dates as UTC midnight. When reading date-only or time-only cells,
// we format in UTC to preserve the raw value. Only true datetimes get converted to TZ.

// Dates return MM/dd/yyyy. Sheets auto-parses cell values using the SPREADSHEET's
// timezone (not the script's). Cache once per invocation for perf.

let _cachedSheetTZ = null;
function sheetTZ() {
  if (_cachedSheetTZ) return _cachedSheetTZ;
  try {
    _cachedSheetTZ = SpreadsheetApp.openById(sheets_()['AZ']).getSpreadsheetTimeZone();
  } catch (e) {
    try { _cachedSheetTZ = Session.getScriptTimeZone(); } catch (e2) { _cachedSheetTZ = TZ; }
  }
  return _cachedSheetTZ;
}

function fmtDate(v) {
  if (!v && v !== 0) return '';
  if (v instanceof Date) return Utilities.formatDate(v, sheetTZ(), 'MM/dd/yyyy');
  const s = String(v);
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return isoMatch[2] + '/' + isoMatch[3] + '/' + isoMatch[1];
  return s;
}

function fmtTime(v) {
  if (!v && v !== 0) return '';
  if (v instanceof Date) return Utilities.formatDate(v, sheetTZ(), 'HH:mm');
  return String(v);
}

function fmtDateTime(v) {
  if (!v && v !== 0) return '';
  if (v instanceof Date) {
    const stz = sheetTZ();
    // If time is midnight in the SCRIPT's tz, treat as date-only
    const hm = Utilities.formatDate(v, stz, 'HHmmss');
    if (hm === '000000') return Utilities.formatDate(v, stz, 'MM/dd/yyyy');
    return Utilities.formatDate(v, TZ, 'MM/dd/yyyy HH:mm:ss');
  }
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    try { return Utilities.formatDate(new Date(s), TZ, 'MM/dd/yyyy HH:mm:ss'); } catch (e) {}
  }
  const isoDate = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDate) return isoDate[2] + '/' + isoDate[3] + '/' + isoDate[1];
  return s;
}
