/**
 * FindWell Directory — application intake and one-click publishing.
 *
 * POST /api/apply     the join form posts here
 * GET  /api/approve   the button in your notification email
 * GET  /api/decline   the other button
 * GET  /api/pending   applications still waiting on you
 * GET  /api/review    published listings not yet credential-checked
 * GET  /api/verify    marks one of those verified
 *
 * Everything else falls through to the static site in /public.
 *
 * There is no database. A submission is committed to data/pending/ in the
 * repo; approving moves it into data/listings.json and moves any logo into
 * public/assets/img/providers/. Each action is one commit, so Cloudflare
 * rebuilds once and the listing is live in about a minute.
 *
 * That keeps the setup to three secrets — no D1, no KV, no binding ids.
 */

/** "Arizona" truncated to two characters is "AR" — Arkansas. Map full names
 *  properly, and fall back to the ZIP code when the field is unusable. */
const STATE_NAMES_TO_ABBR = {
  // Canadian provinces and territories
  alberta:'AB', 'british columbia':'BC', manitoba:'MB', 'new brunswick':'NB',
  'newfoundland and labrador':'NL', newfoundland:'NL', 'nova scotia':'NS',
  'northwest territories':'NT', nunavut:'NU', ontario:'ON', 'prince edward island':'PE',
  quebec:'QC', 'québec':'QC', saskatchewan:'SK', yukon:'YT',
  alabama:'AL', alaska:'AK', arizona:'AZ', arkansas:'AR', california:'CA', colorado:'CO',
  connecticut:'CT', delaware:'DE', 'district of columbia':'DC', florida:'FL', georgia:'GA',
  hawaii:'HI', idaho:'ID', illinois:'IL', indiana:'IN', iowa:'IA', kansas:'KS',
  kentucky:'KY', louisiana:'LA', maine:'ME', maryland:'MD', massachusetts:'MA',
  michigan:'MI', minnesota:'MN', mississippi:'MS', missouri:'MO', montana:'MT',
  nebraska:'NE', nevada:'NV', 'new hampshire':'NH', 'new jersey':'NJ', 'new mexico':'NM',
  'new york':'NY', 'north carolina':'NC', 'north dakota':'ND', ohio:'OH', oklahoma:'OK',
  oregon:'OR', pennsylvania:'PA', 'rhode island':'RI', 'south carolina':'SC',
  'south dakota':'SD', tennessee:'TN', texas:'TX', utah:'UT', vermont:'VT',
  virginia:'VA', washington:'WA', 'west virginia':'WV', wisconsin:'WI', wyoming:'WY',
};

/** First three digits of a ZIP identify the state — used as a cross-check. */
const ZIP_STATE = [
  [995,999,'AK'],[850,865,'AZ'],[716,729,'AR'],[900,961,'CA'],[800,816,'CO'],
  [60,69,'CT'],[197,199,'DE'],[200,205,'DC'],[320,349,'FL'],[300,319,'GA'],
  [967,968,'HI'],[832,838,'ID'],[600,629,'IL'],[460,479,'IN'],[500,528,'IA'],
  [660,679,'KS'],[400,427,'KY'],[700,714,'LA'],[39,49,'ME'],[206,219,'MD'],
  [10,27,'MA'],[480,499,'MI'],[550,567,'MN'],[386,397,'MS'],[630,658,'MO'],
  [590,599,'MT'],[680,693,'NE'],[889,898,'NV'],[30,38,'NH'],[70,89,'NJ'],
  [870,884,'NM'],[100,149,'NY'],[270,289,'NC'],[580,588,'ND'],[430,459,'OH'],
  [730,749,'OK'],[970,979,'OR'],[150,196,'PA'],[28,29,'RI'],[290,299,'SC'],
  [570,577,'SD'],[370,385,'TN'],[750,799,'TX'],[840,847,'UT'],[50,59,'VT'],
  [220,246,'VA'],[980,994,'WA'],[247,268,'WV'],[530,549,'WI'],[820,831,'WY'],
];

function stateFromZip(zip) {
  const digits = String(zip || '').replace(/\D/g, '');
  if (digits.length !== 5 && digits.length !== 9) return '';   // not a US ZIP
  const n = parseInt(digits.slice(0, 3), 10);
  if (!Number.isFinite(n)) return '';
  for (const [lo, hi, ab] of ZIP_STATE) if (n >= lo && n <= hi) return ab;
  return '';
}

function normaliseState(raw, zip, country) {
  const t = String(raw || '').trim();
  const byName = STATE_NAMES_TO_ABBR[t.toLowerCase()];
  if (byName) return byName;
  const c = String(country || '').trim();
  if (/^canada$/i.test(c)) return t.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
  const two = t.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
  const fromZip = stateFromZip(zip);
  // a two-letter code that contradicts the ZIP is usually a truncated name
  if (two.length === 2 && (!fromZip || two === fromZip)) return two;
  return fromZip || two;
}

const SCOPE_TO_KEY = {
  'Ayurveda': 'Ayurveda',
  'Acupuncture': 'Acupuncture',
  'Traditional Chinese Medicine': 'TCM',
  'Naturopathic Medicine': 'Naturopathy',
  'Chiropractic': 'Chiropractic',
  'Massage Therapy': 'Massage',
  'Body Work': 'Bodywork',
  'Energy Work': 'EnergyMedicine',
  'Integrative / Functional Medicine (MD, DO, NP, PA, RN)': 'IntegrativeMedicine',
  'Integrative / Functional Medicine (MD, DO, NP, PA)': 'IntegrativeMedicine',
  'Integrative / Functional Medicine': 'IntegrativeMedicine',   // earlier wording
  'Counseling': 'Counseling',
  'Health & Wellness Coaching': 'Coaching',
  'Herbalism': 'Herbalism',
  'Farmer': 'Farms',
  'Grocer': 'Grocers',
  'Nutrition (RD and Nutritionists)': 'Nutrition',
  'Homeopathy': 'Homeopathy',
  'Psychedelic Therapies & Coaching': 'Psychedelic',
};

/** The issuing authority to check, by discipline and state. Extend as the
 *  directory grows into new states. */
/** Where a credential is checked, per discipline. Mirrors the FindWell Directory
 *  tab of the credentialing matrix. `state` holds boards that license; `also`
 *  holds certifying bodies that apply everywhere. Keep the two apart: a
 *  certifying body is never an answer to a licensure question. */
const SOURCES = {
  Acupuncture: { licensed: true,
    state: {
      AZ: ['the Arizona Acupuncture Board of Examiners', 'https://acupuncture.az.gov/'],
      CA: ['the California Acupuncture Board, through the DCA licence search', 'https://search.dca.ca.gov/'],
      FL: ['the Florida Board of Acupuncture, through the Department of Health licence search',
           'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
      CO: ['the Colorado Office of Acupuncture Regulation, through the DORA licence lookup',
           'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'] },
    also: [
      ['NCBAHM, formerly NCCAOM, for Dipl. Ac. and Dipl. O.M.', 'https://www.ncbahm.org/find-a-practitioner-directory/', 2],
    ] },
  TCM: { licensed: true,
    state: {
      AZ: ['the Arizona Acupuncture Board of Examiners', 'https://acupuncture.az.gov/'],
      CA: ['the California Acupuncture Board, through the DCA licence search', 'https://search.dca.ca.gov/'],
      FL: ['the Florida Board of Acupuncture, through the Department of Health licence search',
           'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
      CO: ['the Colorado Office of Acupuncture Regulation, through the DORA licence lookup',
           'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'] },
    also: [
      ['NCBAHM, formerly NCCAOM, for Dipl. C.H. and Dipl. O.M.', 'https://www.ncbahm.org/find-a-practitioner-directory/', 2],
    ] },
  Naturopathy: { licensed: true, state: {
    AZ: ['the Arizona Naturopathic Physicians Medical Board', 'https://nd.az.gov/resources/license-verification-request'],
    CA: ['the California Board of Naturopathic Medicine, through the DCA licence search', 'https://search.dca.ca.gov/'],
    CO: ['the Colorado Office of Naturopathic Doctor Registration, through the DORA licence lookup',
         'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'] } },
  Chiropractic: { licensed: true, state: {
    AZ: ['the Arizona Board of Chiropractic Examiners', 'https://chiroboard.az.gov/find-chiropractor'],
    CA: ['the California Board of Chiropractic Examiners, through the DCA licence search',
         'https://search.dca.ca.gov/?BD=8500&TP=DC'],
    CO: ['the Colorado State Board of Chiropractic Examiners, through the DORA licence lookup',
         'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
    FL: ['the Florida Board of Chiropractic Medicine, through the Department of Health licence search',
         'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'] } },
  Massage: { licensed: true, state: {
    AZ: ['the Arizona Massage Therapy Board', 'https://massagetherapy.az.gov/applications/status'],
    CO: ['the Colorado Office of Massage Therapy Licensure, through the DORA licence lookup',
         'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
    FL: ['the Florida Board of Massage Therapy, through the Department of Health licence search',
         'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'] } },
  Counseling: { licensed: true,
    state: {
      AZ: ['the Arizona Board of Behavioral Health Examiners', 'https://azbbhe.us/'],
      CA: ['the California Board of Behavioral Sciences, through the DCA licence search', 'https://search.dca.ca.gov/'],
      CO: ['the Colorado mental health boards (LPC, LMFT, LCSW, psychologist), through the DORA licence lookup',
           'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
      FL: ['the Florida Board of Clinical Social Work, Marriage and Family Therapy and Mental Health Counseling, through the Department of Health licence search',
           'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
      SC: ['the South Carolina Board of Examiners for Licensure of Professional Counselors, Marriage and Family Therapists, Addiction Counselors and Psycho-Educational Specialists',
           'https://verify.llronline.com/LicLookup/Counselors/Counselors.aspx?div=18&AspxAutoDetectCookieSupport=1'],
      TN: ['the Tennessee Board for Professional Counselors, Marital and Family Therapists and Clinical Pastoral Therapists, through the Department of Health licence search',
           'https://apps.health.tn.gov/Licensure/default.aspx'] },
    stateAlso: { CA: [
      ['the California Board of Psychology, for a psychologist', 'https://search.dca.ca.gov/', 1],
    ] },
    also: [
      ['BCIA, for BCN or BCB neurofeedback and biofeedback certification', 'https://www.bcia.org/', 2],
    ] },
  IntegrativeMedicine: { licensed: true,
    state: {
      AZ: ['the Arizona Medical Board', 'https://www.azmd.gov/PhysicianCenter/PhysicianCenter/license-verification'],
      CA: ['the Medical Board of California, through the DCA licence search', 'https://search.dca.ca.gov/'],
      CO: ['the Colorado Medical Board, through the DORA licence lookup', 'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
      FL: ['the Florida Board of Medicine, through the Department of Health licence search', 'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'] },
    stateAlso: {
      CA: [
        ['the Osteopathic Medical Board of California, for a DO', 'https://search.dca.ca.gov/', 1],
        ['the California Physician Assistant Board, for a PA', 'https://search.dca.ca.gov/', 1],
        ['the California Board of Registered Nursing, for an NP', 'https://search.dca.ca.gov/', 1],
      ],
      AZ: [
      ['the Arizona Board of Osteopathic Examiners, for a DO', 'https://azdo.gov/', 1],
      ['the Arizona Regulatory Board of Physician Assistants, for a PA', 'https://www.azpa.gov/', 1],
      ['the Arizona State Board of Nursing, for an NP (APRN) or RN', 'https://azbn.boardsofnursing.org/licenselookup', 1],
    ],
      CO: [
        ['the Colorado Board of Nursing, for an NP (APRN) or RN, through the DORA licence lookup', 'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx', 1],
      ],
      FL: [
        ['the Florida Board of Osteopathic Medicine, for a DO', 'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders', 1],
        ['the Florida Board of Nursing, for an NP (APRN) or RN', 'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders', 1],
      ],
    },
    also: [
      ['NCCPA, for PA-C certification', 'https://www.nccpa.net/', 2],
      ['ABOIM through ABPS, for integrative medicine certification', 'https://www.abpsus.org/integrative-medicine-board-certification/', 2],
      ['the American Board of Lifestyle Medicine', 'https://ablm.org/diplomates/', 2],
      ['the Institute for Functional Medicine, for FMCP or FMCP-M', 'https://www.ifm.org/certification', 2],
    ] },
  Nutrition: { licensed: false,
    // Dietetics is licensed in some states and not others. Where a state board
    // is on file it answers first; elsewhere the RD or CNS credential is the check.
    state: {
      FL: ['the Florida Dietetics and Nutrition Practice Council, through the Department of Health licence search',
           'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
    },
    also: [
      ['the Commission on Dietetic Registration, for RD or RDN', 'https://www.cdrnet.org/', 2],
      ['the Board for Certification of Nutrition Specialists, for CNS', 'https://theana.org/certify', 2],
      ['the Holistic Nutrition Credentialing Board, for BCHN', 'https://hncb.org/', 2],
    ] },
  Bodywork: { licensed: false,
    state: { AZ: ['the Arizona Massage Therapy Board', 'https://massagetherapy.az.gov/applications/status'] },
    also: [
      ['NCBAHM, for Dipl. ABT', 'https://www.ncbahm.org/find-a-practitioner-directory/', 2],
      ['AOBTA, for Certified Practitioner or Instructor in Asian bodywork', 'https://aobta.org/search/custom.asp?id=5142', 3],
      ['Upledger Institute International, for CST-T or CST-D', 'https://www.upledger.com/courses/certification-programs/1', 3],
      ['BCTA/NA, for RCST', 'https://www.craniosacraltherapy.org/rcst-criteria-', 3],
    ] },
  Ayurveda: { licensed: false, also: [['the NAMA Certification Board', 'https://www.namacb.org/', 2]] },
  Coaching: { licensed: false, also: [
    ['the National Board for Health & Wellness Coaching', 'https://members.nbhwc.org/search/custom.asp?id=6956', 2],
    ['the International Coaching Federation', 'https://coachingfederation.org/credentialing/icf-credentials-overview/compare-credentials/', 2],
  ] },
  Homeopathy: { licensed: false,
    // Arizona licenses homeopathic practitioners as well as MD(H) and DO(H)
    // physicians; most states license neither, so CCH is the usual check.
    stateAlso: { AZ: [['the Arizona Board of Homeopathic and Integrated Medicine Examiners', 'https://homeopath.az.gov/directory-homeopathic-practitioners']] },
    also: [
      ['the Council for Homeopathic Certification, for CCH', 'https://www.homeopathicdirectory.com/', 2],
    ] },
  Psychedelic: { licensed: false,
    // Oregon and Colorado license psilocybin facilitators; elsewhere the
    // practitioner's own clinical license (if any) and training are what to check.
    stateAlso: {
      OR: [['Oregon Psilocybin Services (Oregon Health Authority)', 'https://www.oregon.gov/oha/PH/PREVENTIONWELLNESS/Pages/Oregon-Psilocybin-Services.aspx']],
      CO: [['the Colorado Natural Medicine Program, through the DORA license lookup', 'https://apps2.colorado.gov/dora/licensing/Lookup/LicenseLookup.aspx']],
    } },
  Herbalism: { licensed: false, also: [['the American Herbalists Guild', 'https://directory.americanherbalistsguild.com/support', 3]] },
  EnergyMedicine: { licensed: false },
  Farmer: { licensed: false },
  Grocer: { licensed: false },
};

const isLicensed = (c) => !!(SOURCES[c] || {}).licensed;

const DISCIPLINE_LABELS = {
  Ayurveda: 'Ayurveda', Acupuncture: 'Acupuncture', TCM: 'TCM',
  Naturopathy: 'Naturopathy', IntegrativeMedicine: 'Integrative & functional medicine',
  Counseling: 'Counseling', Coaching: 'Health & wellness coaching',
  Massage: 'Massage therapy', Bodywork: 'Body work', EnergyMedicine: 'Energy work',
  Chiropractic: 'Chiropractic', Herbalism: 'Herbology', Nutrition: 'Nutrition', Homeopathy: 'Homeopathy', Psychedelic: 'Psychedelic therapies and coaching',
  Farmer: 'Local farms', Grocer: 'Local grocers',
};

/** Checkboxes for the disciplines, used before approving and after publishing. */
function disciplineBoxes(selected = [], name = 'cats') {
  return Object.entries(DISCIPLINE_LABELS).map(([k, label]) => `
    <label style="display:inline-block;margin:0 14px 6px 0;font-size:14px">
      <input type="checkbox" name="${name}" value="${k}"${selected.includes(k) ? ' checked' : ''}>
      ${esc(label)}${isLicensed(k) ? ' <span style="color:#9a6b1f">(licensed)</span>' : ''}</label>`).join('');
}

const cleanCats = (list) => [...new Set(list.filter((c) => DISCIPLINE_LABELS[c]))];

/** What a source can prove, strongest first. A listing's verification line may
 *  never claim a tier above the one actually checked, and for a licensed
 *  discipline tier 1 is the only answer to the licensure question. */
const TIERS = {
  1: 'Licence — legal authority to practise',
  2: 'National certification — earned by examination',
  3: 'Professional association — peer reviewed, renewable',
};

/** Licences that show up inside a record rather than in its disciplines, such
 *  as a nurse who practises acupuncture. Each adds its own tier 1 source. */
const CREDENTIAL_HINTS = [
  { test: /\b(RN|registered nurse)\b/i, byState: {
      AZ: ['the Arizona State Board of Nursing, for the RN licence', 'https://www.azbn.gov/'],
      CA: ['the California Board of Registered Nursing, through the DCA licence search', 'https://search.dca.ca.gov/'],
      TN: ['the Tennessee Department of Health, for the RN licence', 'https://apps.health.tn.gov/Licensure/default.aspx'],
      CO: ['the Colorado Board of Nursing, for the RN licence, through the DORA licence lookup', 'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
      FL: ['the Florida Board of Nursing, for the RN licence', 'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
    } },
  { test: /\b(NP|FNP|APRN|ARNP|DNP|nurse practitioner)\b/i, byState: {
      AZ: ['the Arizona State Board of Nursing, for an NP (APRN) or RN', 'https://azbn.boardsofnursing.org/licenselookup'],
      CA: ['the California Board of Registered Nursing, for the NP, through the DCA licence search', 'https://search.dca.ca.gov/'],
      CO: ['the Colorado Board of Nursing, for an NP (APRN) or RN, through the DORA licence lookup', 'https://apps2.colorado.gov/dora/licensing/lookup/licenselookup.aspx'],
      FL: ['the Florida Board of Nursing, for an NP (APRN) or RN', 'https://mqa-internet.doh.state.fl.us/mqasearchservices/healthcareproviders'],
    },
    everywhere: ['Nursys QuickConfirm, the national nursing licence lookup, for an NP or RN in most states', 'https://www.nursys.com/LQC/LQCSearch.aspx', 1],
    national: [
      ['the AANP Certification Board, for FNP-C and other NP board certification', 'https://www.aanpcert.org/', 2],
      ['the ANCC, for FNP-BC and other NP board certification', 'https://www.nursingworld.org/certification/', 2],
    ] },
];

/** Every place worth opening for this listing, ordered by tier. */
function sourcesFor(listing) {
  const out = []; const seen = new Set();
  const add = (pair, tier) => {
    if (pair && !seen.has(pair[0])) {
      seen.add(pair[0]);
      out.push({ name: pair[0], url: pair[1], tier: pair[2] || tier });
    }
  };
  for (const c of listing.categories || []) add(((SOURCES[c] || {}).state || {})[listing.state], 1);
  for (const c of listing.categories || []) {
    (((SOURCES[c] || {}).stateAlso || {})[listing.state] || []).forEach((x) => add(x, 1));
  }
  const text = `${listing.credentials || ''} ${listing.licensure || ''} ${listing.training || ''}`;
  for (const hint of CREDENTIAL_HINTS) {
    if (!hint.test.test(text)) continue;
    add((hint.byState || {})[listing.state], 1);
    if (hint.everywhere) add(hint.everywhere, 1);
    (hint.national || []).forEach((x) => add(x, 2));
  }
  for (const c of listing.categories || []) ((SOURCES[c] || {}).also || []).forEach((x) => add(x, 3));
  return out.sort((a, b) => a.tier - b.tier);
}

/** True when the listing claims a licensed discipline, so a certification or a
 *  membership must not be recorded as though it settled the licence. */
function licenceOutstanding(listing) {
  return (listing.categories || []).some(isLicensed) && !boardFor(listing);
}

function boardFor(listing) {
  const cats = listing.categories || [];
  for (const c of cats) {
    const hit = ((SOURCES[c] || {}).state || {})[listing.state];
    if (hit) return { name: hit[0], url: hit[1] };
  }
  // a licensed discipline in a state we have no board for: leave it to the
  // admin rather than offering a certifying body as if it answered the question
  if (cats.some(isLicensed)) return null;
  return sourcesFor(listing)[0] || null;
}

/** Checks that run before an application reaches the inbox. Nothing here
 *  approves or declines anything; it prepares the human decision. */
function preChecks(s, listing, existing) {
  const out = [];
  const flag = (t) => out.push({ level: 'flag', text: t });
  const note = (t) => out.push({ level: 'note', text: t });
  const cats = listing.categories || [];
  const licensedCats = cats.filter(isLicensed);
  const licenceText = `${s.licensed || ''} ${s.license || ''}`;
  const blob = `${s.short || ''} ${s.long || ''} ${s.certs || ''} ${s.training || ''}`;

  if (!s.attestation) flag('The accuracy attestation was not ticked.');

  if (licensedCats.length && !/\d/.test(licenceText)) {
    flag(`${licensedCats.join(' and ')} is a licensed discipline, but no licence number was given, `
       + 'so this listing cannot be confirmed as it stands.');
  }
  if (licenceOutstanding(listing) && sourcesFor(listing).length) {
    note('A licensed discipline here has no board on file, and the other links below are certifications '
       + 'and memberships. None of them settle the licence, so do not record one as the confirmation.');
  }
  for (const c of licensedCats) {
    if (!((SOURCES[c] || {}).state || {})[listing.state]) {
      note(`No board on file yet for ${c} in ${listing.state}. Find the regulator before `
         + 'confirming, and add it to the matrix while you are there.');
    }
  }
  const dietetics = cats.includes('Nutrition');
  if (dietetics && /^yes$/i.test(String(s.licensed || '').trim())) {
    note('A dietetics or nutrition licence is claimed. Licensing varies by state, so check the state board '
       + 'where they practise, and the Commission on Dietetic Registration for an RD or RDN.');
  }
  if (!dietetics && !licensedCats.length && /^yes$/i.test(String(s.licensed || '').trim())) {
    note('They answered yes to holding a licence, but none of the disciplines they chose are licensed ones. '
       + 'Often this means the discipline was mis-ticked, so ask what the licence is in.');
  }
  if (!dietetics && !licensedCats.length && /\blicen[sc]/i.test(blob + ' ' + licenceText)) {
    note('None of the disciplines here are licensed, yet the application uses the word licensed. '
       + 'Worth reading closely before it becomes a published claim.');
  }
  if (cats.includes('IntegrativeMedicine')
      && !/\b(MD|DO|NP|RN|PA-?C?|physician assistant|nurse practitioner|registered nurse|medical doctor|osteopath)\b/i.test(licenceText + ' ' + blob)) {
    note('Listed under integrative and functional medicine, which is defined by a medical licence, and nothing '
       + 'here shows one. If the licence is in another discipline, the listing belongs under that discipline with '
       + 'the functional medicine work described in the text.');
  }
  if (cats.includes('Naturopathy')
      && !/\b(N\.?\s?M\.?\s?D|N\.?\s?D)\b\.?|naturopathic (doctor|physician|medical doctor)/i.test(licenceText + ' ' + blob)) {
    flag('Naturopathic medicine is ticked, but nothing here shows an ND or NMD licence. This category is for '
       + 'licensed naturopathic doctors only. Traditional naturopaths, homeopaths and practitioners certified by '
       + 'private boards such as ANMCAB belong under the discipline that matches their training, so untick '
       + 'Naturopathic medicine before approving unless they can give a state licence number.');
  }
  if (/\b(NP|FNP|APRN|ARNP|DNP|nurse practitioner)\b/i.test(licenceText + ' ' + blob)) {
    note('A nurse practitioner. The licence is held with the state board of nursing, not the medical board, '
       + 'so check it there or on Nursys QuickConfirm, which is free and covers most states. Board '
       + 'certification such as FNP-C or FNP-BC is separate from the licence and is checked with the AANP '
       + 'Certification Board or the ANCC.');
  }
  if (cats.includes('IntegrativeMedicine') && !s.integrative && !s.certs) {
    note('Listed under integrative and functional medicine with no integrative training or certification reported.');
  }
  if (/\b(shiatsu|acupressure|amma|anma|tui ?na|asian bodywork|thai (massage|bodywork)|AOBTA)\b/i.test(blob)) {
    note('Asian bodywork is described. The bodies are AOBTA, whose CP and Instructor grades sit on a '
       + '500 hour curriculum, and NCBAHM for Dipl. ABT. Allied membership at AOBTA is 30 hours and is '
       + 'not a practice credential, so read which one is claimed.');
  }
  if ((cats.includes('TCM') || cats.includes('Acupuncture')) && /herb/i.test(blob)) {
    note('Chinese herbs are mentioned. That is NCBAHM (Dipl. C.H. or Dipl. O.M.), not the herbalists guild, '
       + 'whose RH is a general membership and covers no tradition in particular.');
  }
  const titleish = `${s.practice || ''} ${blob}`;
  if (!cats.includes('IntegrativeMedicine')
      && /\b(medical (group|center|centre|clinic|practice)|physician|\bMD\b|\bDO\b)\b/i.test(titleish)) {
    note('The practice name or wording uses medical language while no medical licence is claimed. '
       + 'Some titles are real and state granted, such as Florida\'s Acupuncture Physician, so the fix '
       + 'is usually to publish the exact credential rather than to argue about the title.');
  }
  if (/\b(neurofeedback|biofeedback|qEEG|BCN\b|BCIA)\b/i.test(blob)) {
    note('Neurofeedback is described. BCIA is the certifying body, and its own guidance says board '
       + 'certification is not a licence to practise, so check the state licence separately. BCIA now '
       + 'distinguishes BCN-L for licensed clinicians from BCN-P for performance work, so ask which is held.');
  }
  if (/IFMCP/i.test(blob)) note('IFMCP is named. IFM has replaced it with FMCP and FMCP-M, so ask which one they hold.');
  if (/ABIHM/i.test(blob)) note('ABIHM is named. It closed to new candidates in 2016 and ABOIM is the successor.');

  const year = (String(s.years || '').match(/\b(19|20)\d{2}\b/) || [])[0];
  const thisYear = new Date().getFullYear();
  if (year && (Number(year) > thisYear || thisYear - Number(year) > 60)) {
    note(`Practising since ${year} reads oddly, so it may be a typing slip.`);
  }

  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  for (const l of existing || []) {
    if (l.slug === listing.slug) {
      flag(`A listing already exists at /provider/${l.slug}/.`);
    } else if (l.email && s.email && String(l.email).toLowerCase() === String(s.email).toLowerCase()) {
      note(`Same email as the listing for ${l.name}. That may be a second practitioner at one practice, which is welcome, or a duplicate.`);
    } else if (l.website && s.website && host(l.website) && host(l.website) === host(s.website)) {
      note(`Same website as ${l.name}. If they practise together each listing still stands on its own credentials.`);
    }
  }

  if (/\b(our (team|practitioners|providers|clinicians|doctors|physicians)|we are a (group|team)|our staff)\b/i.test(blob)) {
    note('The description reads like a practice rather than one practitioner, and listings are individual.');
  }

  if (!out.length) out.push({ level: 'ok', text: 'Nothing caught here. The credential itself still needs checking.' });
  return out;
}


// ---------------------------------------------------------------- NPI pre-check

/** The national NPI Registry (CMS) is free and open. Clinicians report their
 *  own licence numbers to it, so a match is strong evidence but not the
 *  board's word: it decides how the email reads, never what is published. */
const NPI_API = 'https://npiregistry.cms.hhs.gov/api/';
const NPI_VIEW = 'https://npiregistry.cms.hhs.gov/provider-view/';

const normLic = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const licDigits = (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, '');

/** Licence numbers the applicant gave, in the forms worth comparing. */
function licenceTokens(text) {
  const out = new Set();
  const plain = String(text || '').replace(/\b(since|from|in|year|years|est|established)\b/gi, ' ');
  for (const m of plain.toUpperCase().matchAll(/(?<![A-Z])[A-Z]{0,6}[\s\-.#]*\d[\d\-.]{2,}[A-Z]?/g)) {
    const n = normLic(m[0]);
    if (/^(19[5-9]\d|20[0-3]\d)$/.test(n)) continue;      // a year, not a licence
    if (licDigits(n).length >= 3) out.add(n);
  }
  return [...out];
}

function sameLicence(a, b) {
  const x = normLic(a), y = normLic(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (short.length >= 4 && long.endsWith(short)) return true;
  const dx = licDigits(x), dy = licDigits(y);
  return dx.length >= 3 && dx === dy;
}

function splitName(person) {
  const clean = String(person || '')
    .replace(/,.*$/, '')
    .replace(/^(dr|doctor|mr|mrs|ms|mx)\.?\s+/i, '')
    .replace(/\s+/g, ' ').trim();
  const parts = clean.split(' ');
  return { first: parts[0] || '', last: parts.length > 1 ? parts[parts.length - 1] : '' };
}

async function npiQuery(params) {
  const q = new URLSearchParams({ version: '2.1', limit: '50', ...params });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(`${NPI_API}?${q}`, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`NPI Registry answered ${r.status}`);
    const data = await r.json();
    return Array.isArray(data.results) ? data.results : [];
  } finally { clearTimeout(timer); }
}

/** Decide from NPI results whether the name and licence line up. Pure, so it
 *  can be tested without the network. */
function npiVerdict(results, { first, last, state, licence }) {
  const tokens = licenceTokens(licence);
  const f = first.toLowerCase();
  const people = results.filter((r) => {
    const b = r.basic || {};
    const fn = String(b.first_name || '').toLowerCase();
    return fn && (fn === f || fn.startsWith(f.slice(0, 3)) || f.startsWith(fn.slice(0, 3)));
  });
  const describe = (r, t) => {
    const b = r.basic || {};
    const name = [b.first_name, b.last_name].filter(Boolean).join(' ')
      .toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const cred = b.credential ? `, ${b.credential}` : '';
    return `${name}${cred}, ${t.desc || 'no profession given'}, ${t.state || '??'} licence ${t.license || 'not given'} (NPI ${r.number})`;
  };
  for (const r of people) {
    for (const t of r.taxonomies || []) {
      if (t.license && tokens.some((x) => sameLicence(x, t.license)) && (!state || !t.state || t.state === state)) {
        return { level: 'match', npi: r.number, url: NPI_VIEW + r.number, desc: t.desc || '',
                 text: `NPI record matches: ${describe(r, t)}.` };
      }
    }
  }
  for (const r of people) {
    for (const t of r.taxonomies || []) {
      if (t.license && tokens.some((x) => sameLicence(x, t.license))) {
        return { level: 'partial', npi: r.number, url: NPI_VIEW + r.number,
                 text: `The licence number matches an NPI record, but in ${t.state}, not ${state}: ${describe(r, t)}.` };
      }
    }
  }
  const inState = people.filter((r) => (r.taxonomies || []).some((t) => t.state === state)
    || (r.addresses || []).some((a) => a.state === state));
  const pool = inState.length ? inState : people;
  if (pool.length) {
    const r = pool[0];
    const t = (r.taxonomies || []).find((x) => x.primary) || (r.taxonomies || [])[0] || {};
    const more = pool.length > 1 ? ` ${pool.length - 1} other record${pool.length > 2 ? 's' : ''} under this name too.` : '';
    return { level: 'partial', npi: r.number, url: NPI_VIEW + r.number,
             text: tokens.length
               ? `An NPI record exists under this name, but its licence number differs from the one given: ${describe(r, t)}.${more} Check the number with the board.`
               : `An NPI record exists under this name, with no licence number given to compare: ${describe(r, t)}.${more}` };
  }
  return { level: 'none',
           text: 'No NPI record under this name. That is common for practitioners who do not bill insurance, '
               + 'so on its own it is not a concern. Check with the board below.' };
}

/** Only clinicians with a licence are likely to hold an NPI. */
function wantsNpi(listing, licenceText) {
  return (listing.categories || []).some(isLicensed) || /\d{3,}/.test(String(licenceText || ''));
}

async function npiCheck(person, state, licence) {
  const { first, last } = splitName(person);
  if (!first || !last) return null;
  try {
    let results = await npiQuery({ first_name: first, last_name: last, enumeration_type: 'NPI-1' });
    if (!results.length) results = await npiQuery({ last_name: last, state, enumeration_type: 'NPI-1' });
    return npiVerdict(results, { first, last, state, licence });
  } catch (err) {
    return { level: 'error', text: `The NPI Registry could not be reached just now (${err.message}). Check with the board below.` };
  }
}

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD')
    .replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 60);
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

/**
 * Compare a ?key= value against SIGNING_SECRET.
 * Base64 secrets contain "+", and a "+" in a query string decodes to a space,
 * so it is put back. Whitespace at either end is ignored — a trailing newline
 * pasted into the dashboard is otherwise invisible and breaks every check.
 */
function keyOk(url, env) {
  const provided = (url.searchParams.get('key') || '').trim().replace(/ /g, '+');
  const expected = (env.SIGNING_SECRET || '').trim();
  return { ok: !!expected && safeEqual(provided, expected),
           got: provided.length, want: expected.length };
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' },
});

function page(title, body, status = 200) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
background:#f7fafa;color:#17302f;display:grid;place-items:center;min-height:100vh;margin:0;padding:2rem}
.card{background:#fff;border:1px solid #dbe3e3;border-radius:10px;padding:2rem;max-width:34rem}
h1{font-size:1.4rem;margin:0 0 .6rem}p{margin:0 0 .8rem;color:#4a5f5f}a{color:#2e5f5c}
ul{padding-left:0;list-style:none}</style></head><body><div class="card">${body}</div></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

const b64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
};

const b64bytes = (buf) => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
};

const fromB64 = (s) => new TextDecoder().decode(
  Uint8Array.from(atob(String(s).replace(/\n/g, '')), (c) => c.charCodeAt(0)));

// ---------------------------------------------------------------- github

function gh(env, path, init = {}) {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'findwell-worker',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
}

async function ghJson(env, path, init) {
  const res = await gh(env, path, init);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${path} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function readFile(env, path) {
  const branch = env.GH_BRANCH || 'main';
  return ghJson(env, `/repos/${env.GH_REPO}/contents/${encodeURI(path)}?ref=${branch}`);
}

/**
 * Base64 contents of a file, whatever its size.
 * The contents API returns an empty `content` for anything over 1 MB — which
 * is most phone photographs — so fall back to the blob API, which handles up
 * to 100 MB. Reading the contents response alone silently produced empty files.
 */
async function readBlob(env, path) {
  const meta = await readFile(env, path);
  if (!meta) return null;
  if (meta.content && meta.encoding === 'base64' && meta.content.trim()) {
    return meta.content.replace(/\n/g, '');
  }
  if (!meta.sha) return null;
  const blob = await ghJson(env, `/repos/${env.GH_REPO}/git/blobs/${meta.sha}`);
  if (!blob || !blob.content) return null;
  return blob.content.replace(/\n/g, '');
}

/**
 * Write and delete several files in one commit, so Cloudflare rebuilds once.
 * files: [{ path, contentBase64 }] or [{ path, remove: true }]
 */
async function commitFiles(env, message, files, attempt = 0) {
  const repo = env.GH_REPO;
  const branch = env.GH_BRANCH || 'main';

  const ref = await ghJson(env, `/repos/${repo}/git/ref/heads/${branch}`);
  const headSha = ref.object.sha;
  const head = await ghJson(env, `/repos/${repo}/git/commits/${headSha}`);

  const tree = [];
  for (const f of files) {
    if (f.remove) {
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }
    const blob = await ghJson(env, `/repos/${repo}/git/blobs`, {
      method: 'POST',
      body: JSON.stringify({ content: f.contentBase64, encoding: 'base64' }),
    });
    tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
  }

  const newTree = await ghJson(env, `/repos/${repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: head.tree.sha, tree }),
  });
  const commit = await ghJson(env, `/repos/${repo}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({ message, tree: newTree.sha, parents: [headSha] }),
  });

  // If a deploy (or another application) commits between reading the branch
  // head and updating it, GitHub rejects this as not a fast-forward. Re-read
  // and try again rather than losing the submission.
  const res = await gh(env, `/repos/${repo}/git/refs/heads/${branch}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: commit.sha }),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    const conflict = res.status === 409 || res.status === 422;
    if (conflict && attempt < 3) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      return commitFiles(env, message, files, attempt + 1);
    }
    throw new Error(`GitHub ref update ${res.status}: ${body}`);
  }
  return commit.sha;
}

// ---------------------------------------------------------------- email

/** A plain-text copy of an email. Links keep their address in brackets, so a
 *  mail client that hides styled buttons still shows where they go. */
function htmlToText(html) {
  return html
    .replace(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, label) =>
      `${label.replace(/<[^>]+>/g, '').trim()} (${href.replace(/&amp;/g, '&')})`)
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ': ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#8599;/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function sendEmail(env, { to, subject, html, replyTo }) {
  if (!env.RESEND_API_KEY || !to) return { skipped: true };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM || 'FindWell Directory <noreply@findwelldirectory.com>',
      to: [to], subject, html, text: htmlToText(html),
      // Always replyable: MAIL_FROM may be a noreply address, so point
      // replies at a mailbox someone actually reads.
      reply_to: replyTo || env.ADMIN_EMAIL || undefined,
    }),
  });
  return { ok: res.ok, status: res.status };
}

const shell = (inner) => `<div style="font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#17302f;max-width:36rem">
${inner}
<p style="margin-top:2rem;padding-top:1rem;border-top:1px solid #dbe3e3;font-size:13px;color:#5f7473">
FindWell Directory — a network of holistic health care providers<br>
<a href="https://findwelldirectory.com" style="color:#2e5f5c">findwelldirectory.com</a></p></div>`;

const receivedEmail = (s) => shell(`<h2 style="font-size:20px;margin:0 0 12px">We have your application</h2>
<p>Thank you for applying to the FindWell Directory. We have your details for <strong>${esc(s.practice)}</strong>.</p>
<p>We review each application and check credentials and license numbers against the issuing board before publishing. We will email you as soon as your listing is live, and will only be in touch before then if we have a question.</p>
<p>If anything you sent needs correcting, just reply to this email.</p>
<p style="margin-top:24px">Warmly,<br>Amita Nathwani, CEO<br>Emma Vasseur, Practitioner Liaison<br>FindWell Directory</p>`);

const publishedEmail = (s, url, joinUrl) => shell(`<h2 style="font-size:20px;margin:0 0 12px">Your listing is live</h2>
<p>Thank you for joining the FindWell Directory. Your listing for <strong>${esc(s.practice)}</strong> is now published:</p>
<p><a href="${esc(url)}" style="display:inline-block;background:#c23a4b;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">View your listing</a></p>
<p>Please take a look when you have a moment. If anything needs changing, now or later, whether a fee, your description, a credential or your photo, you can update it yourself. Go to <a href="${esc(url.split('/provider/')[0] + '/update/?p=' + (url.split('/provider/')[1] || '').replace(/\/.*$/, ''))}" style="color:#2e5f5c">findwelldirectory.com/update</a>, choose your practice, and we'll email a secure link to this address that opens your listing ready to edit. To change your name or your practice name, just reply to this email.</p>
<p>We also confirm license numbers and certifications with the issuing board. That is usually quick, and we will only be in touch if we have a question.</p>
<div style="margin:24px 0 0;padding:18px 20px;background:#f5f7f1;border-radius:8px">
<p style="margin:0 0 8px;font-weight:600;font-size:17px">Add the badge to your website</p>
<p style="margin:0 0 12px">A small "Find me on FindWell" badge links patients from your website to your listing, and helps both of us show up in search. It takes a minute to add.</p>
<p style="margin:0"><a href="${esc(url.split('/provider/')[0] + '/badge/?p=' + (url.split('/provider/')[1] || '').replace(/\/.*$/, ''))}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Get your badge</a></p>
</div>
<div style="margin:28px 0 8px;padding:18px 20px;background:#eff4f4;border-radius:8px">
<p style="margin:0 0 8px;font-weight:600;font-size:17px">Know a practitioner who belongs here?</p>
<p style="margin:0 0 12px">The directory becomes more useful to patients with every practitioner who joins, and the people who know good practitioners best are other practitioners. If there are colleagues whose work you trust, we would be grateful if you passed this along. Listing is free and always will be, with no paid placement and no leads sold, and the application takes about ten minutes.</p>
<p style="margin:0 0 12px"><a href="${esc(joinUrl)}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Invite a colleague to join</a></p>
<p style="margin:0;font-size:14px;color:#5f7473">You are welcome to forward this email as it is. The link above works for anyone.</p>
</div>
<p style="margin-top:24px">Warmly,<br>Amita Nathwani, CEO<br>Emma Vasseur, Practitioner Liaison<br>FindWell Directory</p>`);

function npiBlock(npi) {
  if (!npi) return '';
  const look = {
    match: ['#e9f4ee', '#2e7d4f', 'Licence pre-check'],
    partial: ['#fbf3e2', '#9a6b1f', 'Licence pre-check'],
    none: ['#f4f4f1', '#5f7473', 'Licence pre-check'],
    error: ['#f4f4f1', '#5f7473', 'Licence pre-check'],
  }[npi.level] || ['#f4f4f1', '#5f7473', 'Licence pre-check'];
  return `<div style="margin:0 0 12px;padding:10px 12px;background:${look[0]};border-radius:6px;font-size:14px;line-height:1.45">
<span style="color:${look[1]};font-weight:700">${look[2]}:</span> ${esc(npi.text)}
${npi.url ? ` <a href="${esc(npi.url)}" style="color:${look[1]}">See the NPI record &#8599;</a>` : ''}
<br><span style="font-size:12px;color:#5f7473">From the national NPI Registry, where clinicians report their own details. Strong evidence, but the board is still the word that counts.</span></div>`;
}

function adminEmail(s, approveUrl, declineUrl, checks = [], places = [], npi = null, confirm = null) {
  const tone = { flag: ['#c23a4b', 'Look at this'], note: ['#9a6b1f', 'Worth a look'], ok: ['#2e5f5c', 'Clear'] };
  const confirmBlock = confirm ? `<div style="margin:14px 0 0;padding:12px 14px;background:#fff;border:1px solid #cfe4d8;border-radius:8px">
<p style="margin:0 0 6px;font-weight:600;font-size:14px">Checked the board and it matches?</p>
<p style="margin:0 0 10px;font-size:14px;line-height:1.5">Open <a href="${esc(confirm.boardUrl)}" style="color:#2e5f5c">${esc(confirm.board)} &#8599;</a>, look up the licence, then press this to publish the listing as <em>${esc(confirm.what)}, confirmed with ${esc(confirm.board)}</em>, dated the day you press it.</p>
<a href="${esc(confirm.url)}" style="display:inline-block;background:#b45f3c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Approve &amp; mark licence confirmed</a></div>` : '';
  const block = (checks.length || npi || confirm) ? `<div style="margin:0 0 20px;padding:14px 16px;background:#fbfaf7;border:1px solid #e6e1d7;border-radius:8px">
<p style="margin:0 0 10px;font-weight:600">Before you approve</p>
${npiBlock(npi)}
${checks.map((c) => `<p style="margin:0 0 8px;font-size:14px;line-height:1.45">
<span style="color:${tone[c.level][0]};font-weight:600">${tone[c.level][1]}:</span> ${esc(c.text)}</p>`).join('')}
${places.length ? `<p style="margin:12px 0 4px;font-weight:600;font-size:14px">Where to check this one, in order</p>
${[1, 2, 3].map((t) => {
  const group = places.filter((p) => p.tier === t);
  if (!group.length) return '';
  return `<p style="margin:8px 0 2px;font-size:13px;color:#5f7473">${esc(TIERS[t])}</p>
<p style="margin:0;font-size:14px;line-height:1.7">${group.map((p) =>
  `<a href="${esc(p.url)}" style="color:#2e5f5c">${esc(p.name)} &#8599;</a>`).join('<br>')}</p>`;
}).join('')}` : ''}
${confirmBlock}
</div>` : '';
  return adminEmailBody(s, approveUrl, declineUrl, block);
}

function adminEmailBody(s, approveUrl, declineUrl, checkBlock) {
  const row = (k, v) => v
    ? `<tr><td style="padding:4px 12px 4px 0;color:#5f7473;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`
    : '';
  return shell(`<h2 style="font-size:20px;margin:0 0 4px">New application — ${esc(s.practice)}</h2>
<p style="margin:0 0 16px;color:#5f7473">${esc(s.first)} ${esc(s.last)}${s.post ? ', ' + esc(s.post) : ''} · ${esc(s.city)}, ${esc(s.state)}</p>
<p style="margin:0 0 20px">
<a href="${esc(approveUrl)}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:600;margin-right:8px">Approve &amp; publish</a>
<a href="${esc(declineUrl)}" style="display:inline-block;background:#fff;color:#c23a4b;border:1px solid #c23a4b;text-decoration:none;padding:10px 19px;border-radius:6px;font-weight:600">Decline</a></p>
<p style="margin:-8px 0 20px;font-size:13px;color:#5f7473">Buttons not showing? <a href="${esc(approveUrl)}" style="color:#2e5f5c">Approve this application</a> or <a href="${esc(declineUrl)}" style="color:#c23a4b">decline it</a>.</p>
${checkBlock}
<table style="border-collapse:collapse;font-size:14px">
${row('Scope', s.scope.join(', '))}
${row('Licensed', s.licensed)}${row('License no.', s.license)}
${row('Certifications', s.certs)}${row('Years', s.years)}
${row('Training', s.training)}
${row('Integrative training', s.integrative || 'none reported')}
${row('Telehealth', s.telehealth)}${row('Physical location', s.physical)}
${row('Address', s.address)}
${row('Email', s.email)}${row('Phone', s.phone ? `${s.phone}${s.phonePrivate ? ' (keep off the listing)' : ''}` : '')}${row('Website', s.website)}
${row('Social', s.social)}
${row('Payments', s.payments.join(', '))}${row('Pricing', s.pricing)}
${row('Short description', s.short)}${row('Description', s.long)}
${row('Logo', s.logo_note || (s.logo_name ? s.logo_name : 'none'))}
${row('Referred by', s.referred_by)}
${row('Attested accurate', s.attestation ? 'Yes' : 'NOT TICKED')}
</table>
<p style="margin-top:20px;padding:12px;background:#eff4f4;border-radius:6px;font-size:14px">
<strong>Internal — not published</strong><br>
Desired size: ${esc(s.size) || '—'}<br>
Open to Welliva coverage: ${esc(s.openins) || '—'}${/^(yes|tell me more)$/i.test(s.openins || '') ? ' (worth a follow up)' : ''}<br>
Uses an EHR: ${esc(s.ehr) || '—'}</p>
<p style="font-size:13px;color:#5f7473">Approving publishes the listing and rebuilds the site — live in about a minute.</p>`);
}

// ---------------------------------------------------------------- geocode

async function geocode(address) {
  if (!address) return {};
  try {
    const url = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress'
      + `?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return {};
    const m = (await res.json())?.result?.addressMatches?.[0]?.coordinates;
    if (m) return { lat: Number(m.y), lng: Number(m.x) };
  } catch { /* fall through */ }
  try {
    // Census covers the US only; OpenStreetMap covers Canada (and the US as a backup)
    const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us,ca&q='
      + encodeURIComponent(address), {
      headers: { 'User-Agent': 'FindWellDirectory/1.0 (info@findwelldirectory.com)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return {};
    const hit = (await res.json())?.[0];
    return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : {};
  } catch { return {}; }
}

// ---------------------------------------------------------------- intake

/** The form sends the chosen scopes as one comma-joined string, and some
 *  labels now contain commas of their own, so match known scopes in the text
 *  rather than splitting on the comma. Also tolerates earlier wording. */
function scopeList(raw) {
  let rest = String(raw || '');
  const found = [];
  for (const label of Object.keys(SCOPE_TO_KEY).sort((a, b) => b.length - a.length)) {
    if (rest.includes(label)) {
      found.push(label);
      rest = rest.replace(label, '');
    }
  }
  return found;
}

function readForm(form) {
  const g = (k) => (form.get(k) || '').toString().trim();
  const split = (k) => g(k).split(',').map((s) => s.trim()).filter(Boolean);
  const s = {
    first: g('First name'), last: g('Last name'), post: g('Credentials after your name'), practice: g('Practice or business name'),
    email: g('email'), phone: g('Phone'), phonePrivate: g('Hide phone from listing') === 'Yes',
    website: g('Website'), social: g('Social media'),
    physical: g('physical'), country: g('Country'),
    addr1: g('Address line 1'), addr2: g('Address line 2'),
    city: g('City'), state: normaliseState(g('State'), g('ZIP code'), g('Country')), zip: g('ZIP code'),
    scope: scopeList(g('Scope of practice')), short: g('Describe your practice'),
    licensed: g('licensed'), license: g('State(s) and license number(s)'),
    certs: g('Certificates or affiliations'), years: g('Years in practice'),
    training: g('Primary training and education'), integrative: g('Integrative training'),
    payments: split('Payment methods'), pricing: g('Pricing structure'),
    telehealth: g('telehealth'), long: g('Listing description'),
    size: g('Desired size of practice'), openins: g('openins'), ehr: g('ehr'),
    attestation: g('Attestation'),
    referred_by: g('Referred by'),
    honeypot: g('_gotcha'),
  };
  s.address = s.physical === 'Yes'
    ? [s.addr1, s.addr2, `${s.city}, ${s.state} ${s.zip}`.trim()].filter(Boolean).join(', ')
    : '';
  return s;
}

function validate(s) {
  const missing = [];
  for (const [k, label] of [['first', 'first name'], ['last', 'last name'],
    ['practice', 'practice name'], ['email', 'email'], ['city', 'city'], ['state', 'state']]) {
    if (!s[k]) missing.push(label);
  }
  if (s.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email)) missing.push('a valid email');
  if (!s.scope.length) missing.push('scope of practice');

  return missing;
}

/** A licence field containing only a state name, or nothing, has no number. */
function looksLikeLicence(v) {
  const t = String(v || '').trim();
  if (!t) return false;
  const stripped = t.toLowerCase().replace(/[^a-z]/g, '');
  if (STATE_NAMES_TO_ABBR[t.trim().toLowerCase()]) return false;
  if (stripped.length && !/\d/.test(t) && stripped.length < 12) return false;
  return true;
}

function toListing(s, coords, logoPath) {
  const year = new Date().getFullYear();
  const years = parseInt(s.years, 10);
  return {
    slug: slugify(s.practice),
    name: s.practice,
    person: `${s.first} ${s.last}`.trim(),
    postnominals: s.post || '',
    logo: logoPath || null,
    categories: s.scope.map((x) => SCOPE_TO_KEY[x]).filter(Boolean),
    city: s.city, state: s.state, zip: s.zip, address: s.address,
    country: s.country || 'United States',
    lat: coords.lat ?? null, lng: coords.lng ?? null,
    telehealth: s.telehealth === 'Yes',
    phone: s.phone, phone_private: !!s.phonePrivate, email: s.email, website: s.website,
    social: s.social.split(/[\s,]+/).filter((u) => /^https?:/.test(u)),
    // Never leave a row blank when the applicant gave us something. Someone
    // who is licensed often puts everything in the licence field and leaves
    // certifications empty, and vice versa.
    // Both fields are now asked of every applicant, so certifications are the
    // credential and the licence stands on its own line.
    credentials: s.certs || '—',
    licensure: s.licensed === 'Yes'
      ? (looksLikeLicence(s.license) ? s.license : 'State licensed — number not provided')
      : (s.certs
          ? 'No state licensure exists for this discipline'
          : 'No state licensure exists for this discipline'),
    training: s.training || '—',
    integrative_training: s.integrative || '',
    since: Number.isFinite(years) && years > 0 && years < 90 ? year - years : null,
    affiliations: '',
    pricing: s.pricing || '—',
    payments: s.payments.join(', ') || '—',
    insurance: s.payments.includes('Insurance')
      ? 'Accepted — verify your plan with the practice' : 'Not accepted',
    blurb: s.short || '',
    long: s.long || '',
    verified: false,
  };
}

// ---------------------------------------------------------------- practitioner edits

/* Practitioners change their own listing. A one-time link goes only to the
 * email already on the listing, so only they can open the form. Most changes
 * go live at once; adding a discipline waits for an admin, a new email
 * address needs a click from that address, and a changed license or
 * credentials takes the board confirmation off until it is checked again. */

const EDIT_TTL_HOURS = 48;
const EDIT_SECTIONS = [
  ['About you', [
    ['person', 'Your name', 'fixed'],
    ['name', 'Practice name', 'fixed'],
    ['postnominals', 'Credentials after your name', 'text', 'The letters you sign with, e.g. L.Ac., CNS, LMT.'],
  ]],
  ['About the practice', [
    ['blurb', 'Short description', 'area', 'The first thing people read on your listing.'],
    ['long', 'Longer description (optional)', 'area'],
  ]],
  ['Fees', [
    ['pricing', 'Fees', 'area', 'One fee per line. Start a line with ## to make it a small heading.'],
    ['payments', 'Payment methods', 'text', 'e.g. Cash, Credit Cards, HSA/FSA'],
    ['insurance', 'Insurance', 'text', 'e.g. Not accepted, or which plans you take.'],
  ]],
  ['Contact and location', [
    ['phone', 'Phone', 'text', 'We keep this on file even if you hide it from your listing.'],
    ['phone_private', 'Keep my phone number off my public listing', 'check'],
    ['website', 'Website', 'text'],
    ['social', 'Social media links', 'area', 'One link per line.'],
    ['address', 'Street address', 'text', 'Leave blank if you have no public premises.'],
    ['city', 'City', 'text'],
    ['state', 'State or province', 'text'],
    ['zip', 'ZIP or postal code', 'text'],
    ['location_note', 'Where you see people', 'area', 'Shown when there is no street address, e.g. "In-person sessions by appointment. Distance Reiki available."'],
    ['telehealth', 'I offer telehealth or distance sessions', 'check'],
  ]],
  ['Training and credentials', [
    ['credentials', 'Certifications', 'area'],
    ['licensure', 'License (state and number)', 'area', 'If you change this, we confirm it with the board again.'],
    ['training', 'Training and education', 'area'],
    ['since', 'Year you began practicing', 'text'],
    ['affiliations', 'Memberships', 'area'],
  ]],
];
// names are shown but not editable here: a change of name comes to us by email
const EDIT_FIELD_KEYS = EDIT_SECTIONS.flatMap(([, f]) => f.filter((x) => x[2] !== 'fixed').map((x) => x[0]));
const RECHECK_FIELDS = ['credentials', 'licensure'];
const PLACE_FIELDS = ['address', 'city', 'state', 'zip'];

const nowStamp = () => new Date().toISOString();
const phxDate = () => new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Phoenix' });

/* Staff links ("mode=staff") go to the FindWell inbox and can change
 * everything at once, names and disciplines included. */
const staffInbox = (env) => env.STAFF_EMAIL || 'findwelldirectory@gmail.com';
const editMode = (m) => (m === 'staff' ? 'staff' : 'edit');

async function editSig(env, slug, exp, mode = 'edit') {
  return hmac((env.SIGNING_SECRET || '').trim(), `${editMode(mode)}:${slug}:${exp}`);
}

/** A hidden phone is not in the public files: fetch it from the data so the
 *  form can show it to the practitioner or staff. */
async function withPrivatePhone(env, rec) {
  if (!rec || !rec.phone_private || rec.phone) return rec;
  try {
    const of = await readFile(env, 'data/overrides.json');
    const od = of ? JSON.parse(fromB64(of.content)) : {};
    if (od[rec.slug] && od[rec.slug].phone) return { ...rec, phone: od[rec.slug].phone };
    const lf = await readFile(env, 'data/listings.json');
    const row = lf ? JSON.parse(fromB64(lf.content)).find((l) => l.slug === rec.slug) : null;
    if (row && row.phone) return { ...rec, phone: row.phone };
  } catch { /* the form still works, with the phone box empty */ }
  return rec;
}

async function publishedRecord(env, slug) {
  if (!/^[a-z0-9-]{1,120}$/.test(slug || '')) return null;
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  try {
    const res = await env.ASSETS.fetch(new Request(`${base}/assets/data/p/${slug}.json`));
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

function maskEmail(e) {
  const [u, d] = String(e || '').split('@');
  if (!d) return 'the email on your listing';
  return `${u.slice(0, 1)}${'•'.repeat(Math.max(2, Math.min(u.length - 1, 6)))}@${d}`;
}

const fieldText = (k, v) => {
  if (v === null || v === undefined || v === '—') return '';
  if (Array.isArray(v)) return v.join('\n');
  if (k === 'telehealth' || k === 'phone_private') return v ? 'yes' : '';
  return String(v).replace(/\r\n/g, '\n').trim();
};

/** POST /api/edit-link  slug=…  → emails a one-time link to the listing's own address */
async function handleEditLink(request, env) {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  const form = await request.formData();
  const slug = String(form.get('slug') || '');
  const rec = await publishedRecord(env, slug);
  if (!rec) return json({ ok: false, reason: 'notfound' }, 404);
  if (form.get('staff')) {
    const exp = Date.now() + EDIT_TTL_HOURS * 3600 * 1000;
    const base = env.SITE_URL || 'https://findwelldirectory.com';
    const link = `${base}/api/edit?mode=staff&slug=${encodeURIComponent(slug)}&exp=${exp}&sig=${await editSig(env, slug, exp, 'staff')}`;
    await sendEmail(env, {
      to: staffInbox(env), subject: `Staff edit: ${rec.name}`,
      html: shell(`<h2 style="font-size:20px;margin:0 0 12px">Edit ${esc(rec.name)}</h2>
<p>This link opens the listing for staff editing. Everything can be changed, including names, disciplines and the email on the listing, and it all goes live at once.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#b45f3c;color:#fff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:600">Edit this listing</a></p>
<p style="font-size:14px;color:#5f7473">Works for ${EDIT_TTL_HOURS} hours. Don't forward it: anyone with the link can edit the listing.</p>`),
    });
    return json({ ok: true, to: maskEmail(staffInbox(env)), staff: true });
  }
  const to = String(rec.email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return json({ ok: false, reason: 'noemail' });

  const exp = Date.now() + EDIT_TTL_HOURS * 3600 * 1000;
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const link = `${base}/api/edit?slug=${encodeURIComponent(slug)}&exp=${exp}&sig=${await editSig(env, slug, exp)}`;
  await sendEmail(env, {
    to, subject: `Update your FindWell listing: ${rec.name}`,
    html: shell(`<h2 style="font-size:20px;margin:0 0 12px">Update your listing</h2>
<p>Someone (we hope you) asked to update <strong>${esc(rec.name)}</strong> on FindWell Directory. This link opens your listing with everything filled in, ready to change:</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:600">Update my listing</a></p>
<p style="font-size:14px;color:#5f7473">The link works for ${EDIT_TTL_HOURS} hours. If you didn't ask for it, you can ignore this email and nothing will change.</p>`),
  });
  return json({ ok: true, to: maskEmail(to) });
}

function editFormPage(rec, slug, exp, sig, note = '', staff = false) {
  const field = ([k, label, type, hint]) => {
    const v = fieldText(k, rec[k]);
    if (staff && type === 'fixed') type = 'text';
    const id = `e-${k}`;
    if (type === 'fixed') {
      return `<div class="field"><span class="lbl-fixed">${esc(label)}</span><p class="fixed">${esc(v || '\u2014')}</p></div>`;
    }
    if (type === 'check') {
      return `<div class="field full"><label class="check"><input type="checkbox" name="${k}" value="yes"${v ? ' checked' : ''}> ${esc(label)}</label></div>`;
    }
    const control = type === 'area'
      ? `<textarea class="control" id="${id}" name="${k}" rows="${k === 'blurb' || k === 'long' || k === 'pricing' ? 6 : 3}">${esc(v)}</textarea>`
      : `<input class="control" id="${id}" name="${k}" value="${esc(v)}">`;
    return `<div class="field${type === 'area' ? ' full' : ''}"><label for="${id}">${esc(label)}</label>${control}${hint ? `<p class="hint">${esc(hint)}</p>` : ''}</div>`;
  };
  const sections = EDIT_SECTIONS.map(([title, fields]) =>
    `<fieldset class="ed-sec"><legend>${esc(title)}</legend><div class="grid2">${fields.map(field).join('')}${
      !staff && fields.some((f) => f[2] === 'fixed') ? '<p class="fixed-note">To change your name or your practice name, please write to us at <a href="mailto:findwelldirectory@gmail.com">findwelldirectory@gmail.com</a>.</p>' : ''}</div></fieldset>`).join('');
  const cats = Object.entries(DISCIPLINE_LABELS).map(([k, label]) =>
    `<label class="check ed-cat"><input type="checkbox" name="cats" value="${k}"${(rec.categories || []).includes(k) ? ' checked' : ''}> ${esc(label)}</label>`).join('');
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Update ${esc(rec.name)} — FindWell Directory</title>
<link rel="stylesheet" href="/assets/site.css">
<style>
body{background:var(--paper,#f7f6f0)}
.ed{max-width:52rem;margin:0 auto;padding:2rem 1.2rem 4rem}
.ed-top{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin-bottom:1.5rem}
.ed-top img{height:56px}
.ed-sec{border:0;background:#fff;border-radius:22px;padding:1.4rem 1.5rem;margin:0 0 1.2rem}
.ed-sec legend{font-family:'Young Serif',Georgia,serif;font-size:1.35rem;color:#1f3d2b;padding:0;float:left;width:100%;margin:0 0 .8rem}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(15rem,100%),1fr));gap:.9rem 1rem;clear:both}
.ed input[type=file]{max-width:100%}
.ed-sec{min-width:0}
.ed-logo{flex-wrap:wrap}
.ed-logo>div{min-width:0;flex:1 1 12rem}
.grid2 .full{grid-column:1/-1}
.field label{display:block;font-weight:600;margin:0 0 .3rem}
.field .control{width:100%;box-sizing:border-box}
.check{display:flex;gap:.5rem;align-items:center;font-weight:500}
.lbl-fixed{display:block;font-weight:600;margin:0 0 .3rem}
.fixed{margin:0;padding:.7rem 0;color:#3f4f45}
.fixed-note{grid-column:1/-1;margin:0;font-size:.9rem;color:#5f7473}
.ed-cats{display:flex;flex-wrap:wrap;gap:.4rem 1.2rem;clear:both}
.ed-note{background:#fbefd4;border-radius:14px;padding:.9rem 1.1rem;margin:0 0 1.2rem}
.ed-logo{display:flex;gap:1rem;align-items:center;clear:both}
.ed-logo img{width:84px;height:84px;object-fit:contain;background:#f7f6f0;border-radius:16px}
</style></head><body>
<div class="ed">
<div class="ed-top"><a href="/"><img src="/assets/img/logo-400.png" alt="FindWell Directory"></a><a href="/provider/${esc(slug)}/">See your listing</a></div>
<h1 style="margin:0 0 .4rem">Update ${esc(rec.name)}</h1>
<p style="margin:0 0 1.4rem;color:#4f5f55">Change anything below and press <strong>Save changes</strong>. Most changes are live within a couple of minutes.</p>
${note ? `<div class="ed-note">${note}</div>` : ''}
<form method="POST" action="/api/edit" enctype="multipart/form-data">
<input type="hidden" name="slug" value="${esc(slug)}"><input type="hidden" name="exp" value="${esc(exp)}"><input type="hidden" name="sig" value="${esc(sig)}"><input type="hidden" name="mode" value="${staff ? 'staff' : 'edit'}">
${sections}
<fieldset class="ed-sec"><legend>Disciplines</legend>
<p class="hint" style="clear:both">${staff ? 'Staff edit: additions and removals both take effect at once.' : "Removing one takes effect at once. Adding one is checked by us first, so it appears once we've approved it."}</p>
<div class="ed-cats">${cats}</div></fieldset>
<fieldset class="ed-sec"><legend>Logo or photo</legend>
<div class="ed-logo">${rec.logo ? `<img src="${esc(rec.logo)}" alt="Current logo">` : ''}
<div><input type="file" name="logo" accept="image/png,image/jpeg,image/webp"><p class="hint">PNG, JPG or WebP, up to 5 MB. Leave empty to keep the current one.</p></div></div></fieldset>
<fieldset class="ed-sec"><legend>Email on your listing</legend>
<div class="grid2"><div class="field full"><label for="e-email">Email</label><input class="control" id="e-email" name="email" type="email" value="${esc(rec.email || '')}">
<p class="hint">${staff ? 'Staff edit: a new address takes effect at once.' : "This is also where update links are sent. If you change it, we'll email the new address to confirm before it takes effect."}</p></div></div></fieldset>
${staff && rec.verified ? `<fieldset class="ed-sec"><legend>Board confirmation</legend><label class="check" style="clear:both"><input type="checkbox" name="unverify" value="yes"> Take the board confirmation off this listing and put it back on the verification list</label><p class="hint">Use this if the license itself changed. Otherwise the confirmation stays.</p></fieldset>` : ''}
<p><button class="btn btn-primary" type="submit">Save changes</button></p>
</form>
${staff ? `<form method="POST" action="/api/remove" class="ed-sec ed-remove" onsubmit="return confirm('Remove ${esc(rec.name).replace(/'/g, '&#39;')} from the site?')">
<input type="hidden" name="slug" value="${esc(slug)}"><input type="hidden" name="exp" value="${esc(exp)}"><input type="hidden" name="sig" value="${esc(sig)}">
<h2 style="font-family:'Young Serif',Georgia,serif;font-weight:400;font-size:1.35rem;color:#8a2f1f;margin:0 0 .4rem">Remove this listing</h2>
<p style="margin:0 0 .8rem;color:#4f5f55">Takes ${esc(rec.name)} off the site within a couple of minutes. Everything on it is kept, so it can be put back later.</p>
<div class="field" style="margin:0 0 .8rem"><label for="e-why">Reason (for our records, optional)</label><input class="control" id="e-why" name="why" style="width:100%;box-sizing:border-box"></div>
<label class="check" style="margin:0 0 1rem"><input type="checkbox" name="sure" value="yes" required> Yes, remove this listing</label>
<button class="btn" type="submit" style="background:#a63d2a;color:#fff">Remove listing</button>
</form>` : ''}
</div></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

async function checkEditToken(env, slug, exp, sig, mode = 'edit') {
  if (!slug || !exp || !sig) return 'missing';
  if (Number(exp) < Date.now()) return 'expired';
  return safeEqual(String(sig), await editSig(env, slug, exp, mode)) ? '' : 'invalid';
}

const linkProblem = (why) => page('Link problem', why === 'expired'
  ? `<h1>That link has expired</h1><p>Links work for ${EDIT_TTL_HOURS} hours. <a href="/update/">Ask for a new one</a>.</p>`
  : '<h1>That link is not valid</h1><p><a href="/update/">Ask for a new one</a>.</p>', 403);

/** GET /api/edit?slug&exp&sig → the form; POST → apply the changes */
async function handleEdit(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'POST') {
    const slug = url.searchParams.get('slug') || '';
    const exp = url.searchParams.get('exp') || '';
    const sig = url.searchParams.get('sig') || '';
    const mode = editMode(url.searchParams.get('mode'));
    const why = await checkEditToken(env, slug, exp, sig, mode);
    if (why) return linkProblem(why);
    const rec = await withPrivatePhone(env, await publishedRecord(env, slug));
    if (!rec) return page('Not found', '<h1>We could not find that listing</h1>', 404);
    return editFormPage(rec, slug, exp, sig,
      mode === 'staff' ? '<strong>Staff editing.</strong> Everything here can be changed, and it goes live at once.' : '', mode === 'staff');
  }

  const form = await request.formData();
  const slug = String(form.get('slug') || '');
  const staff = editMode(String(form.get('mode') || '')) === 'staff';
  const why = await checkEditToken(env, slug, String(form.get('exp') || ''), String(form.get('sig') || ''), staff ? 'staff' : 'edit');
  if (why) return linkProblem(why);
  const rec = await withPrivatePhone(env, await publishedRecord(env, slug));
  if (!rec) return page('Not found', '<h1>We could not find that listing</h1>', 404);

  // ---- what changed
  const changes = {};
  for (const k of staff ? [...EDIT_FIELD_KEYS, 'person', 'name'] : EDIT_FIELD_KEYS) {
    const raw = (k === 'telehealth' || k === 'phone_private') ? (form.get(k) ? 'yes' : '') : String(form.get(k) ?? '').replace(/\r\n/g, '\n').trim().slice(0, 6000);
    if (raw === fieldText(k, rec[k])) continue;
    if (k === 'name' && !raw) continue;                     // a listing always has a name
    let v = raw;
    if (k === 'telehealth' || k === 'phone_private') v = !!raw;
    else if (k === 'social') v = raw.split(/[\s,]+/).filter((u) => /^https?:\/\//i.test(u));
    else if (k === 'since') { const y = parseInt(raw, 10); v = y > 1900 && y <= new Date().getFullYear() ? y : null; }
    else if (k === 'website' && v && !/^https?:\/\//i.test(v)) v = `https://${v}`;
    changes[k] = v;
  }
  if ('state' in changes || 'zip' in changes) {
    changes.state = normaliseState(changes.state ?? rec.state, changes.zip ?? rec.zip, 'United States') || (changes.state ?? rec.state);
  }

  // ---- disciplines: removals now, additions wait for an admin
  const wanted = cleanCats(form.getAll('cats').map(String));
  const current = rec.categories || [];
  let added = wanted.filter((c) => !current.includes(c));
  const kept = current.filter((c) => wanted.includes(c));
  if (staff) {
    if (wanted.length && (added.length || kept.length !== current.length)) changes.categories = wanted;
    added = [];
  } else if (kept.length !== current.length && kept.length) changes.categories = kept;

  // ---- logo
  const files = [];
  const logo = form.get('logo');
  if (logo && typeof logo === 'object' && logo.size > 0) {
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[logo.type];
    if (ext && logo.size <= 5 * 1024 * 1024) {
      const stamp = nowStamp().replace(/[^0-9]/g, '').slice(0, 12);
      const path = `public/assets/img/providers/${slug}-${stamp}.${ext}`;
      files.push({ path, contentBase64: b64bytes(await logo.arrayBuffer()) });
      changes.logo = path.replace(/^public/, '');
    }
  }

  // ---- location: re-place the pin
  if (PLACE_FIELDS.some((k) => k in changes)) {
    const addr = changes.address ?? rec.address;
    const city = changes.city ?? rec.city; const st = changes.state ?? rec.state; const zip = changes.zip ?? rec.zip;
    const c = addr ? await geocode(`${addr}${/\d{5}/.test(addr) ? '' : `, ${city}, ${st} ${zip}`}`) : {};
    changes.lat = c.lat ?? null; changes.lng = c.lng ?? null;   // none: the build uses the city centre
  }

  // ---- email: only after the new address confirms
  const newEmail = String(form.get('email') || '').trim();
  let emailChange = newEmail && newEmail.toLowerCase() !== String(rec.email || '').toLowerCase()
    && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(newEmail);
  if (staff && emailChange) { changes.email = newEmail; emailChange = false; }

  const recheck = rec.verified && (staff ? !!form.get('unverify') : RECHECK_FIELDS.some((k) => k in changes));
  const changedKeys = Object.keys(changes).filter((k) => !['lat', 'lng'].includes(k));
  if (!changedKeys.length && !added.length && !emailChange) {
    return page('No changes', `<h1>Nothing to change</h1><p>Everything matched your listing as it is. <a href="/provider/${esc(slug)}/">See your listing</a></p>`);
  }

  // ---- write
  const overrides = await readFile(env, 'data/overrides.json');
  const od = overrides ? JSON.parse(fromB64(overrides.content)) : {};
  if (Object.keys(changes).length) {
    od[slug] = { ...(od[slug] || {}), ...changes };
    files.push({ path: 'data/overrides.json', contentBase64: b64(JSON.stringify(od, null, 2) + '\n') });
  }
  if (recheck) {
    // the confirmation was for the old details: take it off until it is checked again
    const vf = await readFile(env, 'data/verifications.json');
    if (vf) {
      const vd = JSON.parse(fromB64(vf.content));
      if (vd[slug]) { delete vd[slug]; files.push({ path: 'data/verifications.json', contentBase64: b64(JSON.stringify(vd, null, 2) + '\n') }); }
    }
    const lf = await readFile(env, 'data/listings.json');
    if (lf) {
      const ld = JSON.parse(fromB64(lf.content));
      const row = ld.find((l) => l.slug === slug);
      if (row && row.verification) { row.verification = null; row.verified = false; files.push({ path: 'data/listings.json', contentBase64: b64(JSON.stringify(ld, null, 2) + '\n') }); }
    }
    const af = await readFile(env, 'data/unverifiable.json');
    if (af) {
      const ad = JSON.parse(fromB64(af.content));
      if (ad[slug]) { delete ad[slug]; files.push({ path: 'data/unverifiable.json', contentBase64: b64(JSON.stringify(ad, null, 2) + '\n') }); }
    }
  }
  let changeId = null;
  if (added.length) {
    changeId = `${nowStamp().slice(0, 10)}-${slug}`;
    files.push({ path: `data/changes/${changeId}.json`, contentBase64: b64(JSON.stringify({
      slug, name: rec.name, add: added, current: kept.length ? kept : current, requested_at: nowStamp(),
    }, null, 2) + '\n') });
  }
  const logF = await readFile(env, 'data/edit-log.json');
  const log = logF ? JSON.parse(fromB64(logF.content)) : [];
  log.push({ slug, name: rec.name, at: nowStamp(), changed: changedKeys, added, email: emailChange ? 'pending' : '', recheck, by: staff ? 'staff' : 'practitioner' });
  files.push({ path: 'data/edit-log.json', contentBase64: b64(JSON.stringify(log.slice(-500), null, 2) + '\n') });

  await commitFiles(env, `${staff ? 'Staff' : 'Practitioner'} update: ${rec.name}`, files);

  const base = env.SITE_URL || 'https://findwelldirectory.com';
  if (added.length) {
    const sig = await hmac((env.SIGNING_SECRET || '').trim(), `change:${changeId}`);
    const yes = `${base}/api/change?id=${encodeURIComponent(changeId)}&sig=${sig}&do=approve`;
    const no = `${base}/api/change?id=${encodeURIComponent(changeId)}&sig=${sig}&do=decline`;
    await sendEmail(env, {
      to: env.ADMIN_EMAIL, subject: `Discipline request: ${rec.name}`,
      html: shell(`<h2 style="font-size:20px;margin:0 0 12px">${esc(rec.name)} asks to be listed under more disciplines</h2>
<p>${esc(rec.person || '')} would like to add: <strong>${esc(added.map((c) => DISCIPLINE_LABELS[c]).join(', '))}</strong>.</p>
<p>Listed now under: ${esc((current || []).map((c) => DISCIPLINE_LABELS[c]).join(', ') || 'none')}.</p>
<p><strong>Training on the listing:</strong> ${esc(fieldText('training', changes.training ?? rec.training) || '—')}<br>
<strong>Certifications:</strong> ${esc(fieldText('credentials', changes.credentials ?? rec.credentials) || '—')}<br>
<strong>License:</strong> ${esc(fieldText('licensure', changes.licensure ?? rec.licensure) || '—')}</p>
<p><a href="${yes}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Approve</a>
&nbsp; <a href="${no}" style="color:#9a6b1f">Decline</a></p>
<p style="font-size:13px;color:#5f7473">Their other changes are already live.</p>`),
    });
  }
  if (emailChange) {
    const exp = Date.now() + EDIT_TTL_HOURS * 3600 * 1000;
    const sig = await hmac((env.SIGNING_SECRET || '').trim(), `email:${slug}:${newEmail.toLowerCase()}:${exp}`);
    const link = `${base}/api/edit-email?slug=${encodeURIComponent(slug)}&email=${encodeURIComponent(newEmail)}&exp=${exp}&sig=${sig}`;
    await sendEmail(env, { to: newEmail, subject: 'Confirm the email for your FindWell listing',
      html: shell(`<h2 style="font-size:20px;margin:0 0 12px">Confirm this email address</h2>
<p>Please confirm that <strong>${esc(newEmail)}</strong> should be the email on <strong>${esc(rec.name)}</strong> in FindWell Directory. Update links will come here from now on.</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:600">Confirm this email</a></p>
<p style="font-size:14px;color:#5f7473">The link works for ${EDIT_TTL_HOURS} hours. If you didn't expect this, ignore it and nothing will change.</p>`) });
  }

  const items = [];
  if (staff) {
    return page('Saved', `<h1>Saved</h1><p>${esc(changedKeys.length ? `Changed: ${changedKeys.join(', ')}.` : '')}${recheck ? ' The board confirmation is off and the listing is back on the verification list.' : ''} Live in a couple of minutes.</p>
<p><a href="/provider/${esc(slug)}/">See the listing</a></p>`);
  }
  if (changedKeys.length) items.push(`<li>Your changes are saved and will be live in a couple of minutes.</li>`);
  if (recheck) items.push('<li>Because your license or credentials changed, your listing shows them as reported until we confirm them with the board again.</li>');
  if (added.length) items.push(`<li>We'll look at adding ${esc(added.map((c) => DISCIPLINE_LABELS[c]).join(', '))} and let you know.</li>`);
  if (emailChange) items.push(`<li>We've sent a confirmation to ${esc(newEmail)}. The new email takes effect once you click it.</li>`);
  return page('Saved', `<h1>Thank you</h1><ul style="padding-left:1.1rem;list-style:disc">${items.join('')}</ul>
<p><a href="/provider/${esc(slug)}/">See your listing</a></p>`);
}

async function readRemoved(env) {
  const f = await readFile(env, 'data/removed.json');
  return f ? JSON.parse(fromB64(f.content)) : {};
}

/** POST /api/remove (staff link) takes a listing off the site; GET with a
 *  restore signature puts it back. */
async function handleRemove(request, env) {
  const url = new URL(request.url);
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  if (request.method !== 'POST') {
    const slug = url.searchParams.get('slug') || '';
    const sig = url.searchParams.get('sig') || '';
    if (!/^[a-z0-9-]{1,120}$/.test(slug) || !safeEqual(sig, await hmac((env.SIGNING_SECRET || '').trim(), `restore:${slug}`))) {
      return page('Invalid link', '<h1>That link is not valid</h1>', 403);
    }
    const removed = await readRemoved(env);
    if (!removed[slug]) return page('Done', '<h1>Already on the site</h1>');
    const name = removed[slug].name || slug;
    delete removed[slug];
    await commitFiles(env, `Restored listing: ${name}`,
      [{ path: 'data/removed.json', contentBase64: b64(JSON.stringify(removed, null, 2) + '\n') }]);
    return page('Restored', `<h1>${esc(name)} is back</h1><p>It will be on the site again within a couple of minutes. <a href="${base}/provider/${esc(slug)}/">See the listing</a></p>`);
  }
  const form = await request.formData();
  const slug = String(form.get('slug') || '');
  const why = await checkEditToken(env, slug, String(form.get('exp') || ''), String(form.get('sig') || ''), 'staff');
  if (why) return linkProblem(why);
  if (!form.get('sure')) return page('Not removed', '<h1>Nothing removed</h1><p>Tick the box to confirm, then press Remove.</p>');
  const rec = await publishedRecord(env, slug);
  const removed = await readRemoved(env);
  removed[slug] = { name: rec ? rec.name : slug, why: String(form.get('why') || '').trim().slice(0, 300), date: phxDate(), at: nowStamp() };
  const logF = await readFile(env, 'data/edit-log.json');
  const log = logF ? JSON.parse(fromB64(logF.content)) : [];
  log.push({ slug, name: removed[slug].name, at: nowStamp(), changed: ['removed from the site'], added: [], email: '', recheck: false, by: 'staff' });
  await commitFiles(env, `Removed listing: ${removed[slug].name}`, [
    { path: 'data/removed.json', contentBase64: b64(JSON.stringify(removed, null, 2) + '\n') },
    { path: 'data/edit-log.json', contentBase64: b64(JSON.stringify(log.slice(-500), null, 2) + '\n') },
  ]);
  const restore = `${base}/api/remove?slug=${encodeURIComponent(slug)}&sig=${await hmac((env.SIGNING_SECRET || '').trim(), `restore:${slug}`)}`;
  await sendEmail(env, { to: staffInbox(env), subject: `Removed: ${removed[slug].name}`,
    html: shell(`<p><strong>${esc(removed[slug].name)}</strong> was removed from FindWell Directory on ${esc(removed[slug].date)}${removed[slug].why ? `. Reason: ${esc(removed[slug].why)}` : ''}.</p>
<p>Everything on the listing is kept. To put it back:</p>
<p><a href="${esc(restore)}" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Restore this listing</a></p>`) });
  return page('Removed', `<h1>${esc(removed[slug].name)} is being removed</h1>
<p>It will be off the site within a couple of minutes. Everything on it is kept, and a <strong>Restore</strong> link has been sent to the FindWell inbox in case you need it back.</p>
<p><a href="${esc(restore)}">Undo now</a></p>`);
}

/** GET /api/edit-email: the new address confirms itself */
async function handleEditEmail(request, env) {
  const url = new URL(request.url);
  const slug = url.searchParams.get('slug') || '';
  const email = (url.searchParams.get('email') || '').trim();
  const exp = url.searchParams.get('exp') || '';
  const sig = url.searchParams.get('sig') || '';
  if (!exp || Number(exp) < Date.now()) return linkProblem('expired');
  if (!safeEqual(sig, await hmac((env.SIGNING_SECRET || '').trim(), `email:${slug}:${email.toLowerCase()}:${exp}`))) return linkProblem('invalid');
  const rec = await publishedRecord(env, slug);
  if (!rec) return page('Not found', '<h1>We could not find that listing</h1>', 404);
  if (String(rec.email || '').toLowerCase() === email.toLowerCase()) {
    return page('Done', `<h1>Already confirmed</h1><p>${esc(email)} is the email on your listing.</p>`);
  }
  const f = await readFile(env, 'data/overrides.json');
  const od = f ? JSON.parse(fromB64(f.content)) : {};
  od[slug] = { ...(od[slug] || {}), email };
  const logF = await readFile(env, 'data/edit-log.json');
  const log = logF ? JSON.parse(fromB64(logF.content)) : [];
  log.push({ slug, name: rec.name, at: nowStamp(), changed: ['email'], added: [], email: 'confirmed', recheck: false });
  await commitFiles(env, `Practitioner update: ${rec.name} (email)`, [
    { path: 'data/overrides.json', contentBase64: b64(JSON.stringify(od, null, 2) + '\n') },
    { path: 'data/edit-log.json', contentBase64: b64(JSON.stringify(log.slice(-500), null, 2) + '\n') },
  ]);
  if (rec.email) {
    await sendEmail(env, { to: rec.email, subject: 'The email on your FindWell listing changed',
      html: shell(`<p>The email on <strong>${esc(rec.name)}</strong> in FindWell Directory is now ${esc(email)}. If you didn't make this change, please reply to this email and we'll put it right.</p>`) });
  }
  return page('Confirmed', `<h1>Email confirmed</h1><p>${esc(email)} is now the email on ${esc(rec.name)}.</p><p><a href="/provider/${esc(slug)}/">See your listing</a></p>`);
}

/** GET /api/change?id&sig&do=approve|decline — an admin decides on added disciplines */
async function handleChange(request, env) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const sig = url.searchParams.get('sig') || '';
  const act = url.searchParams.get('do');
  if (!/^[a-z0-9-]+$/.test(id) || !safeEqual(sig, await hmac((env.SIGNING_SECRET || '').trim(), `change:${id}`))) {
    return page('Invalid link', '<h1>That link is not valid</h1>', 403);
  }
  const f = await readFile(env, `data/changes/${id}.json`);
  if (!f) return page('Done', '<h1>Already handled</h1><p>This request has already been approved or declined.</p>');
  const req = JSON.parse(fromB64(f.content));
  const files = [{ path: `data/changes/${id}.json`, remove: true }];
  let cats = null;
  if (act === 'approve') {
    const of = await readFile(env, 'data/overrides.json');
    const od = of ? JSON.parse(fromB64(of.content)) : {};
    const rec = await publishedRecord(env, req.slug);
    cats = cleanCats([...((rec && rec.categories) || req.current || []), ...req.add]);
    od[req.slug] = { ...(od[req.slug] || {}), categories: cats };
    files.push({ path: 'data/overrides.json', contentBase64: b64(JSON.stringify(od, null, 2) + '\n') });
  }
  await commitFiles(env, `${act === 'approve' ? 'Approved' : 'Declined'} discipline request: ${req.name}`, files);
  return page('Done', act === 'approve'
    ? `<h1>Approved</h1><p>${esc(req.name)} is now listed under ${esc(cats.map((c) => DISCIPLINE_LABELS[c]).join(', '))}. Live in about a minute.</p>`
    : `<h1>Declined</h1><p>${esc(req.name)} stays under its current disciplines. If you'd like to tell them why, reply to their last email.</p>`);
}

/** Once a day: a short summary of what practitioners changed themselves */
async function dailySummary(env) {
  const f = await readFile(env, 'data/edit-log.json');
  if (!f) return;
  const since = Date.now() - 24 * 3600 * 1000;
  const recent = JSON.parse(fromB64(f.content)).filter((e) => Date.parse(e.at) >= since);
  if (!recent.length || !env.ADMIN_EMAIL) return;
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const rows = recent.map((e) => `<li style="margin:0 0 8px"><a href="${base}/provider/${esc(e.slug)}/" style="color:#2e5f5c">${esc(e.name)}</a>${e.by === 'staff' ? ' (staff)' : ''}: ${
    esc([e.changed.length ? `changed ${e.changed.join(', ')}` : '', e.added.length ? `asked to add ${e.added.map((c) => DISCIPLINE_LABELS[c] || c).join(', ')}` : '',
      e.email === 'confirmed' ? 'confirmed a new email' : e.email === 'pending' ? 'new email awaiting confirmation' : ''].filter(Boolean).join('; '))}${
    e.recheck ? ' <strong style="color:#9a6b1f">License or credentials changed: back on your verification list.</strong>' : ''}</li>`).join('');
  await sendEmail(env, { to: env.ADMIN_EMAIL, subject: `FindWell: ${recent.length} listing update${recent.length === 1 ? '' : 's'} in the last day`,
    html: shell(`<h2 style="font-size:20px;margin:0 0 12px">What practitioners changed</h2><ul style="padding-left:1.1rem">${rows}</ul>
<p style="font-size:13px;color:#5f7473">These are already live. Discipline requests come separately, with an Approve button.</p>`) });
}

// ---------------------------------------------------------------- routes

/** The email with Approve and Decline buttons, checks done first. */
async function notifyAdmin(env, id, s) {
  const sig = await hmac((env.SIGNING_SECRET || '').trim(), id);
  const base = env.SITE_URL || 'https://findwelldirectory.com';

  // run the checks before the notification goes out, so the email arrives
  // with the homework done rather than just the answers the applicant gave
  let checks = [], places = [], npi = null, confirm = null;
  try {
    const preview = {
      slug: slugify(s.practice), state: s.state,
      categories: s.scope.map((x) => SCOPE_TO_KEY[x]).filter(Boolean),
      credentials: s.certs, licensure: s.license, training: s.training,
    };
    const current = await readFile(env, 'data/listings.json');
    const existing = current ? JSON.parse(fromB64(current.content)) : [];
    checks = preChecks(s, preview, existing);
    places = sourcesFor(preview);
    if (wantsNpi(preview, s.license)) npi = await npiCheck(`${s.first} ${s.last}`, s.state, s.license);
    const board = boardFor(preview);
    if (board && (preview.categories || []).some(isLicensed) && looksLikeLicence(s.license)) {
      const csig = await hmac((env.SIGNING_SECRET || '').trim(), `${id}:confirm`);
      confirm = {
        board: board.name, boardUrl: board.url, what: confirmWhat(s, preview),
        url: `${base}/api/approve?id=${encodeURIComponent(id)}&sig=${sig}&confirm=${csig}`,
      };
    }
  } catch { /* the notification matters more than the checks */ }
  return sendEmail(env, {
      to: env.ADMIN_EMAIL, replyTo: s.email,
      subject: `New application — ${s.practice}`
        + (/^(yes|tell me more)$/i.test(s.openins || '') ? ` · Welliva: ${s.openins}` : ''),
      html: adminEmail(s,
        `${base}/api/approve?id=${encodeURIComponent(id)}&sig=${sig}`,
        `${base}/api/decline?id=${encodeURIComponent(id)}&sig=${sig}`,
        checks, places, npi, confirm),
    });
}

/** GET /api/renotify — one-off: resend the approval email for applications
 *  received since RENOTIFY_SINCE whose first email went astray. Each is sent
 *  once (marked renotified_at), always to ADMIN_EMAIL, so the link is harmless. */
const RENOTIFY_SINCE = '2026-12-08T00:00:00Z';
async function handleRenotify(request, env) {
  const dir = await readFile(env, 'data/pending');
  const files = Array.isArray(dir) ? dir.filter((f) => f.name.endsWith('.json')) : [];
  const sent = [], marks = [];
  for (const f of files) {
    const id = f.name.replace(/\.json$/, '');
    const raw = await readFile(env, `data/pending/${f.name}`);
    if (!raw) continue;
    const s = JSON.parse(fromB64(raw.content));
    if (s.renotified_at || !s.received_at || s.received_at < RENOTIFY_SINCE) continue;
    await notifyAdmin(env, id, s);
    s.renotified_at = new Date().toISOString();
    marks.push({ path: `data/pending/${f.name}`, contentBase64: b64(JSON.stringify(s, null, 2)) });
    sent.push(s.practice);
  }
  if (marks.length) await commitFiles(env, `Resent approval emails: ${sent.length}`, marks);
  return page('Resent', sent.length
    ? `<h1>Sent ${sent.length} approval email${sent.length === 1 ? '' : 's'}</h1><p>To ${esc(env.ADMIN_EMAIL || '')}:</p><ul style="padding-left:1.1rem;list-style:disc">${sent.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
    : '<h1>Nothing to resend</h1><p>Every recent application has already had its email resent.</p>');
}

async function handleApply(request, env) {
  const form = await request.formData();
  const s = readForm(form);
  if (s.honeypot) return json({ ok: true });              // bot: accept, store nothing

  if (s.country && !/^(united states|canada)$/i.test(s.country)) {
    return json({ ok: false, error: 'Thank you for your interest. FindWell currently lists practitioners in the United States and Canada only.' }, 400);
  }
  const missing = validate(s);
  if (missing.length) return json({ ok: false, error: `Missing ${missing.join(', ')}.` }, 400);

  const id = `${new Date().toISOString().slice(0, 10)}-${slugify(s.practice) || 'application'}`;
  const files = [];

  // Accept the upload generously and record why anything was skipped, rather
  // than dropping it silently. Some browsers send an empty or unexpected MIME
  // type, so fall back to the file extension.
  const file = form.get('Logo or headshot');
  if (file && typeof file === 'object' && typeof file.arrayBuffer === 'function') {
    const name = (file.name || '').toLowerCase();
    const byName = name.match(/\.(png|jpe?g|webp|heic|heif|gif)$/);
    const type = (file.type || '').toLowerCase();
    const isImage = type.startsWith('image/') || !!byName;

    let ext = null;
    if (type.includes('png') || /\.png$/.test(name)) ext = 'png';
    else if (type.includes('webp') || /\.webp$/.test(name)) ext = 'webp';
    else if (type.includes('gif') || /\.gif$/.test(name)) ext = 'gif';
    else if (type.includes('heic') || type.includes('heif') || /\.heic$|\.heif$/.test(name)) ext = 'heic';
    else if (isImage) ext = 'jpg';

    if (file.size === 0) {
      s.logo_note = 'no file chosen';
    } else if (!isImage) {
      s.logo_note = `skipped — not an image (${esc(file.name || 'unnamed')}, ${type || 'no type'})`;
    } else if (file.size > 10 * 1024 * 1024) {
      s.logo_note = `skipped — ${Math.round(file.size / 1048576)} MB, over the 10 MB limit`;
    } else {
      try {
        s.logo_name = file.name || `logo.${ext}`;
        s.logo_ext = ext;
        s.logo_size = file.size;
        files.push({
          path: `data/pending/${id}-logo.${ext}`,
          contentBase64: b64bytes(await file.arrayBuffer()),
        });
        s.logo_note = `${s.logo_name}, ${Math.round(file.size / 1024)} KB`;
      } catch (err) {
        s.logo_note = `failed to read — ${err.message}`;
      }
    }
  } else {
    s.logo_note = 'no file field received';
  }

  s.received_at = new Date().toISOString();
  files.push({ path: `data/pending/${id}.json`, contentBase64: b64(JSON.stringify(s, null, 2)) });

  await commitFiles(env, `Application: ${s.practice}`, files);

  await Promise.all([
    notifyAdmin(env, id, s),
    sendEmail(env, {
      to: s.email,
      subject: 'We have your FindWell Directory application',
      html: receivedEmail(s),
    }),
  ]);

  return json({ ok: true });
}

const STATE_FULL = Object.fromEntries(Object.entries(STATE_NAMES_TO_ABBR)
  .map(([k, v]) => [v, k.replace(/\b\w/g, (c) => c.toUpperCase())]));

/** The sentence a confirmed listing carries, e.g. "Arizona licensed
 *  acupuncturist — licence AC-4821". */
function confirmWhat(s, listing) {
  const where = STATE_FULL[listing.state] || listing.state;
  const lic = String(s.license || '').trim();
  return `${where} license${lic ? ` ${lic}` : ''}`;
}

async function handleApprove(request, env) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  if (!safeEqual((url.searchParams.get('sig') || '').trim(), await hmac((env.SIGNING_SECRET || '').trim(), id))) {
    return page('Invalid link',
      '<h1>That link is not valid</h1><p>Open the original email and press the button again.</p>', 403);
  }

  const pending = await readFile(env, `data/pending/${id}.json`);
  if (!pending) {
    return page('Already handled',
      '<h1>Nothing to do</h1><p>This application has already been approved or declined.</p>');
  }
  const s = JSON.parse(fromB64(pending.content));
  const slug = slugify(s.practice);
  const files = [];

  let logoPath = null;
  let logoProblem = '';
  if (s.logo_ext) {
    const path = `data/pending/${id}-logo.${s.logo_ext}`;
    const content = await readBlob(env, path);
    if (content) {
      logoPath = `/assets/img/providers/${slug}.${s.logo_ext}`;
      files.push({
        path: `public/assets/img/providers/${slug}.${s.logo_ext}`,
        contentBase64: content,
      });
      files.push({ path, remove: true });
    } else {
      logoProblem = `The uploaded image could not be read back from ${esc(path)}.`;
    }
  } else {
    logoProblem = s.logo_note ? `At intake: ${esc(s.logo_note)}` : 'No image was received with the application.';
  }

  const coords = await geocode(s.address || `${s.city}, ${s.state} ${s.zip}`);

  const current = await readFile(env, 'data/listings.json');
  const listings = current ? JSON.parse(fromB64(current.content)) : [];
  const listing = toListing(s, coords, logoPath);
  // disciplines corrected on the pending page win over what was ticked
  const chosen = cleanCats(url.searchParams.getAll('cats'));
  if (chosen.length) listing.categories = chosen;
  // "Approve & mark licence confirmed": the admin checked the board before pressing
  let confirmed = null;
  const csig = (url.searchParams.get('confirm') || '').trim();
  if (csig && safeEqual(csig, await hmac((env.SIGNING_SECRET || '').trim(), `${id}:confirm`))) {
    const board = boardFor(listing);
    if (board) {
      confirmed = {
        what: confirmWhat(s, listing), source: board.name,
        date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Phoenix' }),
        by: 'admin', recorded_at: new Date().toISOString(),
      };
      listing.verification = confirmed;
    }
  }
  const idx = listings.findIndex((l) => l.slug === listing.slug);
  if (idx > -1) listings[idx] = listing; else listings.push(listing);

  files.push({
    path: 'data/listings.json',
    contentBase64: b64(JSON.stringify(listings, null, 2) + '\n'),
  });
  files.push({ path: `data/pending/${id}.json`, remove: true });

  await commitFiles(env, `Publish listing: ${s.practice}`, files);

  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const listingUrl = `${base}/provider/${listing.slug}/`;
  await sendEmail(env, {
    to: s.email,
    subject: 'Your FindWell Directory listing is live',
    html: publishedEmail(s, listingUrl, `${base}/join/?ref=${encodeURIComponent(listing.slug)}`),
  });

  return page('Published', `<h1>Published</h1>
<p><strong>${esc(s.practice)}</strong> has been added and the site is rebuilding. It will be live at
<a href="${esc(listingUrl)}">${esc(listingUrl)}</a> in about a minute.</p>
${confirmed
  ? `<p style="background:#eff6f2;border:1px solid #cfe4d8;border-radius:6px;padding:10px 12px">Published as <strong>${esc(confirmed.what)}</strong>, confirmed with ${esc(confirmed.source)}, ${esc(confirmed.date)}.</p>`
  : ''}
<p>${esc(s.first)} has been emailed to say the listing is live.</p>
${logoPath
  ? '<p>Their logo was published with it.</p>'
  : `<p style="color:#c23a4b">No logo was published. ${logoProblem}</p>`}
${coords.lat ? '' : '<p style="color:#c23a4b">The address could not be geocoded, so this listing will not appear in distance searches until coordinates are added by hand.</p>'}
${confirmed ? '' : `<p style="font-size:14px"><a href="${base}/api/review?key=${encodeURIComponent(env.SIGNING_SECRET)}">Mark it verified</a> once you have checked the licence number.</p>`}`);
}

/** Why an application was declined, and the sentence the applicant reads.
 *  `advertise` adds the line pointing them to advertising instead. */
const DECLINE_REASONS = {
  business: { label: 'A business, not a practitioner',
    text: 'FindWell lists individual practitioners rather than businesses, so that every listing can show one person\'s credentials. We would be glad to receive a new application with the practitioner\'s name and credentials that we can verify, such as a license number or a certification.',
    advertise: false, resubmit: true },
  products: { label: 'A product, not a service',
    text: 'FindWell lists practitioners who offer services directly to clients, and we are not accepting products on our site.',
    advertise: true },
  location: { label: 'Outside the United States and Canada',
    text: 'At this time, we are listing practitioners in the United States and Canada only.',
    advertise: false },
  conventional: { label: 'Conventional physician without integrative training',
    text: 'FindWell is a directory of holistic and integrative practitioners, and we are not able to list a conventional medical practice without integrative or holistic training.',
    advertise: true },
};

const declineEmail = (s, reason) => {
  const r = DECLINE_REASONS[reason];
  return shell(`<p>Dear ${esc(s.first || 'applicant')},</p>
<p>Thank you for applying to the FindWell Directory, and for your interest in our community.</p>
<p>After reviewing your application, we are not able to publish a listing for <strong>${esc(s.practice)}</strong>. ${esc(r.text)}</p>
${r.resubmit ? `<p><a href="https://findwelldirectory.com/join/" style="display:inline-block;background:#2e5f5c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Apply again</a></p>
<p style="font-size:14px;color:#5f7473">Several practitioners from one practice are welcome, each with their own application.</p>` : ''}
${r.advertise ? '<p>Instead, please consider advertising your business on our website. To learn more, email us at <a href="mailto:findwelldirectory@gmail.com" style="color:#2e5f5c">findwelldirectory@gmail.com</a>.</p>' : ''}
<p style="margin-top:24px">Warmly,<br>Amita Nathwani, CEO<br>Emma Vasseur, Practitioner Liaison<br>FindWell Directory</p>`);
};

/** Declining is two steps. Opening the link shows a choice of reason, so a
 *  mail scanner that follows links cannot decline anything; the choice is
 *  then sent as a POST, which removes the application and, unless "quietly"
 *  was chosen, emails the applicant. */
async function handleDecline(request, env) {
  const url = new URL(request.url);
  const params = request.method === 'POST'
    ? new URLSearchParams(await request.text()) : url.searchParams;
  const id = params.get('id') || '';
  const sig = (params.get('sig') || '').trim();
  if (!safeEqual(sig, await hmac((env.SIGNING_SECRET || '').trim(), id))) {
    return page('Invalid link', '<h1>That link is not valid</h1>', 403);
  }
  const pending = await readFile(env, `data/pending/${id}.json`);
  if (!pending) return page('Already handled', '<h1>Nothing to do</h1><p>Already approved or declined.</p>');
  const s = JSON.parse(fromB64(pending.content));

  if (request.method !== 'POST') {
    const opts = Object.entries(DECLINE_REASONS).map(([k, r], i) => `
      <label style="display:block;padding:10px 12px;border:1px solid #dbe3e3;border-radius:8px;margin-bottom:8px;cursor:pointer">
        <input type="radio" name="reason" value="${k}"${i === 0 ? ' checked' : ''}> <strong>${esc(r.label)}</strong>
        <span style="display:block;font-size:14px;color:#4a5f5f;margin:4px 0 0 22px">${esc(r.text)}</span></label>`).join('');
    return page('Decline application', `<h1>Decline ${esc(s.practice)}?</h1>
      <p>${esc([s.first, s.last].filter(Boolean).join(' '))}${s.email ? ` &middot; ${esc(s.email)}` : ''}</p>
      <form method="POST" action="/api/decline">
        <input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="sig" value="${esc(sig)}">
        <p style="font-weight:600;color:#17302f;margin-top:1rem">Choose the reason to send them</p>
        ${opts}
        <label style="display:block;padding:10px 12px;border:1px dashed #c0cccc;border-radius:8px;margin-bottom:14px;cursor:pointer">
          <input type="radio" name="reason" value="quiet"> <strong>Decline without sending an email</strong>
          <span style="display:block;font-size:14px;color:#4a5f5f;margin:4px 0 0 22px">For spam and test entries.</span></label>
        <button type="submit" style="background:#c23a4b;color:#fff;border:0;padding:11px 20px;border-radius:6px;font-weight:600;font-size:15px;cursor:pointer">Decline</button>
      </form>`);
  }

  const reason = params.get('reason') || 'quiet';
  const files = [{ path: `data/pending/${id}.json`, remove: true }];
  if (s.logo_ext) files.push({ path: `data/pending/${id}-logo.${s.logo_ext}`, remove: true });
  await commitFiles(env, `Decline application: ${s.practice}`, files);

  if (!DECLINE_REASONS[reason] || !s.email) {
    return page('Declined', '<h1>Declined</h1><p>Nothing was published and no email was sent to the applicant.</p>');
  }
  const sent = await sendEmail(env, {
    to: s.email, replyTo: env.ADMIN_EMAIL,
    subject: 'Your FindWell Directory application',
    html: declineEmail(s, reason),
  });
  return page('Declined', sent && sent.ok
    ? `<h1>Declined</h1><p>Nothing was published, and ${esc(s.email)} has been sent a note explaining why.</p>`
    : `<h1>Declined</h1><p>Nothing was published, but the email to ${esc(s.email)} did not go out. You may want to write to them directly.</p>`);
}

async function handlePending(request, env) {
  const url = new URL(request.url);
  if (!keyOk(url, env).ok) return page('Not authorised', '<h1>Not authorised</h1>', 403);
  const dir = await readFile(env, 'data/pending');
  const files = Array.isArray(dir) ? dir.filter((f) => f.name.endsWith('.json')) : [];
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const key = encodeURIComponent((env.SIGNING_SECRET || '').trim());

  const rows = await Promise.all(files.map(async (f) => {
    const id = f.name.replace(/\.json$/, '');
    const sig = await hmac((env.SIGNING_SECRET || '').trim(), id);
    let s2 = {};
    try {
      const raw = await readFile(env, `data/pending/${id}.json`);
      if (raw) s2 = JSON.parse(fromB64(raw.content));
    } catch { /* show the row even if the file will not parse */ }
    const proposed = cleanCats((s2.scope || []).map((x) => SCOPE_TO_KEY[x]).filter(Boolean));
    const who = [s2.first, s2.last].filter(Boolean).join(' ');
    return `<li style="padding:14px 0;border-top:1px solid #dbe3e3">
      <strong>${esc(s2.practice || id)}</strong>${who ? ` — ${esc(who)}` : ''}
      ${s2.city ? `<br><span style="font-size:14px;color:#5f7473">${esc(s2.city)}, ${esc(s2.state || '')}
        · ${esc(s2.licensed === 'Yes' ? `licensed: ${s2.license || 'no number given'}` : 'no licence claimed')}</span>` : ''}
      <form method="GET" action="${base}/api/approve" style="margin-top:8px">
        <input type="hidden" name="id" value="${esc(id)}">
        <input type="hidden" name="sig" value="${esc(sig)}">
        <div style="font-size:13px;color:#5f7473;margin-bottom:4px">Disciplines to publish, as they ticked them. Untick anything they are not licensed or credentialed in.</div>
        ${disciplineBoxes(proposed)}
        <div style="margin-top:8px">
          <button type="submit" style="background:#2e5f5c;color:#fff;border:0;padding:8px 16px;border-radius:6px;font-weight:600">Approve with these</button>
          &nbsp;<a href="${base}/api/decline?id=${encodeURIComponent(id)}&sig=${sig}" style="font-size:14px">decline</a>
        </div>
      </form></li>`;
  }));
  return page('Pending applications',
    `<h1>Pending applications</h1>
     <p style="font-size:14px"><a href="${base}/api/review?key=${key}">Go to credential review</a></p>
     <ul style="list-style:none;padding:0">${rows.join('') || '<li>Nothing waiting.</li>'}</ul>`);
}

/** Checks for listings written into build.py are kept in their own file. */
async function readChecks(env) {
  const f = await readFile(env, 'data/verifications.json');
  return f ? { data: JSON.parse(fromB64(f.content)), exists: true } : { data: {}, exists: false };
}

/** The original listings live in build.py, not data/listings.json. The build
 *  publishes a summary of every provider, which is how the review page sees them. */
async function seedListings(env) {
  try {
    const base = env.SITE_URL || 'https://findwelldirectory.com';
    const res = await env.ASSETS.fetch(new Request(`${base}/assets/data/providers.json`));
    if (!res.ok) return [];
    return (await res.json()).filter((p) => p.seed);
  } catch { return []; }
}

async function withSeeds(env, listings) {
  const have = new Set(listings.map((l) => l.slug));
  const [seeds, checks] = await Promise.all([seedListings(env), readChecks(env)]);
  return [...listings, ...seeds.filter((p) => !have.has(p.slug))]
    .map((l) => (checks.data[l.slug] ? { ...l, verification: checks.data[l.slug] } : l));
}

/** Field edits from the review page. Kept in data/overrides.json so a listing
 *  written into build.py can be corrected the same way as an approved one. */
async function handleCategories(request, env) {
  const form = await request.formData();
  const url = new URL(request.url);
  const key = (form.get('key') || url.searchParams.get('key') || '').trim();
  if (!keyOk(new URL(`${url.origin}/?key=${encodeURIComponent(key)}`), env).ok) {
    return page('Not authorised', '<h1>Not authorised</h1>', 403);
  }
  const slug = String(form.get('slug') || '');
  const cats = cleanCats(form.getAll('cats').map(String));
  if (!slug) return page('Not found', '<h1>Not found</h1>', 404);

  const f = await readFile(env, 'data/overrides.json');
  const data = f ? JSON.parse(fromB64(f.content)) : {};
  data[slug] = { ...(data[slug] || {}), categories: cats };
  await commitFiles(env, `Disciplines: ${slug}`,
    [{ path: 'data/overrides.json', contentBase64: b64(JSON.stringify(data, null, 2) + '\n') }]);

  const base = env.SITE_URL || 'https://findwelldirectory.com';
  return page('Saved', `<h1>Disciplines saved</h1>
<p>${esc(slug)} now reads: ${cats.length ? esc(cats.map((c) => DISCIPLINE_LABELS[c]).join(', ')) : 'none'}.</p>
<p>Live in about a minute. <a href="${base}/api/review?key=${encodeURIComponent((env.SIGNING_SECRET || '').trim())}">Back to the list</a></p>`);
}

async function handleReview(request, env) {
  const url = new URL(request.url);
  if (!keyOk(url, env).ok) return page('Not authorised', '<h1>Not authorised</h1>', 403);

  const current = await readFile(env, 'data/listings.json');
  const listings = current ? JSON.parse(fromB64(current.content)) : [];
  const gone = await readRemoved(env);
  const everyone = (await withSeeds(env, listings)).filter((l) => !gone[l.slug]);
  const showAll = url.searchParams.get('all') === '1';
  const showAside = url.searchParams.get('aside') === '1';
  const aside = (await readAside(env)).data;
  const waiting = showAll ? everyone
    : showAside ? everyone.filter((l) => aside[l.slug] && !l.verification)
    : everyone.filter((l) => !l.verification && !aside[l.slug]);
  const keyParam = encodeURIComponent((env.SIGNING_SECRET || '').trim());
  const asideCount = everyone.filter((l) => aside[l.slug] && !l.verification).length;
  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const today = new Date().toLocaleDateString('en-GB',
    { day: 'numeric', month: 'short', year: 'numeric' });

  const rows = await Promise.all(waiting.map(async (l) => {
    const sig = await hmac((env.SIGNING_SECRET || '').trim(), 'verify:' + l.slug);
    const board = boardFor(l);
    const what = l.licensure && !/no state licensure/i.test(l.licensure)
      ? l.licensure : 'Credentials confirmed';
    const npi = wantsNpi(l, l.licensure) ? await npiCheck(l.person, l.state, l.licensure) : null;
    return `<li style="padding:16px 0;border-top:1px solid #dbe3e3">
      <strong>${esc(l.name)}</strong> — ${esc(l.person)}, ${esc(l.city)}, ${esc(l.state)}<br>
      ${l.verification ? `<span style="font-size:13px;color:#c23a4b">Currently: ${esc(l.verification.what)} with ${esc(l.verification.source)}, ${esc(l.verification.date)}</span><br>` : ''}
      <span style="color:#5f7473;font-size:14px">${esc(l.licensure || '')}</span><br>
      ${npi ? `<div style="margin:6px 0">${npiBlock(npi)}</div>` : ''}
      ${licenceOutstanding(l) ? `<div style="font-size:13px;color:#c23a4b;margin-bottom:6px">
        Licence outstanding: find the regulator for ${esc(l.state)} first. A certification or membership
        below does not settle it.</div>` : ''}
      ${sourcesFor(l).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener"
          style="font-size:14px" title="${esc(TIERS[p.tier] || '')}">Open ${esc(p.name)} &#8599;</a>`).join(' &nbsp;·&nbsp; ')}
      ${sourcesFor(l).length ? ' &nbsp;·&nbsp; ' : ''}
      <a href="${base}/provider/${esc(l.slug)}/" target="_blank" style="font-size:14px">view listing</a>
      <form method="POST" action="${base}/api/categories" style="margin:8px 0 10px">
        <input type="hidden" name="slug" value="${esc(l.slug)}">
        <input type="hidden" name="key" value="${esc((env.SIGNING_SECRET || '').trim())}">
        <div style="font-size:13px;color:#5f7473;margin-bottom:4px">Disciplines</div>
        ${disciplineBoxes(l.categories || [])}
        <button type="submit" style="font-size:13px;padding:5px 10px;border:1px solid #2e5f5c;background:#fff;color:#2e5f5c;border-radius:5px">Save disciplines</button>
      </form>
      <form method="POST" action="${base}/api/verify" style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <input type="hidden" name="slug" value="${esc(l.slug)}">
        <input type="hidden" name="sig" value="${sig}">
        <input type="hidden" name="key" value="${esc((env.SIGNING_SECRET || '').trim())}">
        <input name="what" value="${esc(what)}" style="flex:1 1 16rem;padding:6px 8px;border:1px solid #dbe3e3;border-radius:5px;font:inherit;font-size:14px">
        <input name="source" value="${esc(board ? board.name : '')}" placeholder="checked with…"
               style="flex:1 1 16rem;padding:6px 8px;border:1px solid #dbe3e3;border-radius:5px;font:inherit;font-size:14px">
        <input name="date" value="${esc(today)}" style="width:8rem;padding:6px 8px;border:1px solid #dbe3e3;border-radius:5px;font:inherit;font-size:14px">
        <button type="submit" style="background:#2e5f5c;color:#fff;border:0;padding:8px 14px;border-radius:5px;font:inherit;font-weight:600;cursor:pointer">Mark confirmed</button>
      </form>
      <form method="POST" action="${base}/api/aside" style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <input type="hidden" name="slug" value="${esc(l.slug)}">
        <input type="hidden" name="sig" value="${sig}">
        <input type="hidden" name="key" value="${esc((env.SIGNING_SECRET || '').trim())}">
        ${aside[l.slug]
          ? `<span style="font-size:13px;color:#5f7473">Set aside ${esc(aside[l.slug].date)}${aside[l.slug].why ? `: ${esc(aside[l.slug].why)}` : ''}</span>
             <input type="hidden" name="undo" value="1">
             <button type="submit" style="font-size:13px;padding:6px 12px;border:1px solid #2e5f5c;background:#fff;color:#2e5f5c;border-radius:5px;cursor:pointer">Back to the to-do list</button>`
          : `<input name="why" placeholder="Why it can't be verified (optional)" style="flex:1 1 16rem;padding:6px 8px;border:1px solid #dbe3e3;border-radius:5px;font:inherit;font-size:13px">
             <button type="submit" style="font-size:13px;padding:6px 12px;border:1px solid #9a6b1f;background:#fff;color:#9a6b1f;border-radius:5px;cursor:pointer">Published but not verified</button>`}
      </form>
    </li>`;
  }));

  const intro = showAside
    ? `<h1>Published but not verified</h1>
<p>Listings you have set aside because they cannot be verified. They stay published as reported
by the practitioner. <a href="${base}/api/review?key=${keyParam}">Back to the to-do list</a></p>`
    : `<h1>Awaiting verification</h1>
<p>Listings published as reported by the practitioner. Open the board, check the
number, then press the button — the fields are already filled in. If a listing can never be
verified, press <em>Published but not verified</em> to take it off this list; it stays on the site as it is.</p>
${asideCount ? `<p style="font-size:14px"><a href="${base}/api/review?key=${keyParam}&aside=1">${asideCount} set aside as published but not verified</a></p>` : ''}`;
  return page(showAside ? 'Published but not verified' : 'Awaiting verification', `${intro}
<ul style="margin:1rem 0 0">${rows.join('') ||
  `<li style="padding:12px 0">${showAside ? 'Nothing set aside.' : 'Everything has been checked.'}</li>`}</ul>`);
}

/** /api/selftest?key=… reports whether the pieces the Worker depends on answer. */
async function handleSelftest(request, env) {
  const url = new URL(request.url);
  if (!keyOk(url, env).ok) return page('Not authorised', '<h1>Not authorised</h1>', 403);
  const rows = [];
  rows.push(['Signing secret', env.SIGNING_SECRET ? 'set' : 'MISSING']);
  rows.push(['Resend key', env.RESEND_API_KEY ? 'set' : 'MISSING']);
  rows.push(['GitHub token', env.GH_TOKEN ? 'set' : 'MISSING']);
  try {
    const r = await npiQuery({ last_name: url.searchParams.get('last') || 'Smith', state: url.searchParams.get('state') || 'AZ', limit: '3' });
    rows.push(['NPI Registry', `answering, ${r.length} sample record${r.length === 1 ? '' : 's'}`]);
    const first = url.searchParams.get('first');
    if (first) {
      const v = await npiCheck(`${first} ${url.searchParams.get('last') || ''}`, url.searchParams.get('state') || '', url.searchParams.get('licence') || '');
      rows.push(['NPI check', v ? `${v.level}: ${v.text}` : 'no name given']);
    }
  } catch (err) {
    rows.push(['NPI Registry', `NOT reachable: ${err.message}`]);
  }
  return page('Self test', `<h1>Self test</h1><table style="border-collapse:collapse">${rows.map(([k, v]) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#5f7473">${esc(k)}</td><td style="padding:6px 0">${esc(v)}</td></tr>`).join('')}</table>`);
}

async function readAside(env) {
  const f = await readFile(env, 'data/unverifiable.json');
  return f ? { data: JSON.parse(fromB64(f.content)) } : { data: {} };
}

/** "Published but not verified": takes a listing off the to-do list without
 *  changing what the site says about it. Kept in its own file so the build
 *  never reads it. */
async function handleAside(request, env) {
  if (request.method !== 'POST') return page('Not allowed', '<h1>Not allowed</h1>', 405);
  const f = await request.formData();
  const slug = (f.get('slug') || '').toString();
  const sig = (f.get('sig') || '').toString().trim();
  const undo = !!f.get('undo');
  const why = (f.get('why') || '').toString().trim().slice(0, 300);
  const expected = await hmac((env.SIGNING_SECRET || '').trim(), 'verify:' + slug);
  if (!safeEqual(sig, expected)) return page('Invalid link', '<h1>That link is not valid</h1>', 403);

  const aside = (await readAside(env)).data;
  if (undo) delete aside[slug];
  else aside[slug] = {
    date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Phoenix' }),
    why, recorded_at: new Date().toISOString(),
  };
  await commitFiles(env, `${undo ? 'Back to verify list' : 'Published but not verified'}: ${slug}`,
    [{ path: 'data/unverifiable.json', contentBase64: b64(JSON.stringify(aside, null, 2) + '\n') }]);

  const base = env.SITE_URL || 'https://findwelldirectory.com';
  const key = encodeURIComponent((env.SIGNING_SECRET || '').trim());
  return page('Done', `<h1>${undo ? 'Back on the to-do list' : 'Set aside'}</h1>
<p>${undo ? 'It is back on the list of listings awaiting verification.'
          : 'It stays published as reported by the practitioner, and it is off the to-do list.'}</p>
<p><a href="${base}/api/review?key=${key}">Back to the list</a></p>`);
}

async function handleVerify(request, env) {
  const url = new URL(request.url);
  let slug, sig, what, source, date, key;

  if (request.method === 'POST') {
    const f = await request.formData();
    slug = (f.get('slug') || '').toString();
    sig = (f.get('sig') || '').toString();
    key = (f.get('key') || '').toString();
    what = (f.get('what') || '').toString().trim();
    source = (f.get('source') || '').toString().trim();
    date = (f.get('date') || '').toString().trim();
  } else {
    slug = url.searchParams.get('slug') || '';
    sig = url.searchParams.get('sig') || '';
  }

  const expected = await hmac((env.SIGNING_SECRET || '').trim(), 'verify:' + slug);
  if (!safeEqual(sig.trim(), expected)) {
    return page('Invalid link', '<h1>That link is not valid</h1>', 403);
  }
  if (!source) {
    return page('Missing source',
      '<h1>Name the source</h1><p>Say which body the credential was checked with. ' +
      'A confirmation without a source is not worth publishing.</p>', 400);
  }

  const current = await readFile(env, 'data/listings.json');
  const listings = current ? JSON.parse(fromB64(current.content)) : [];
  const verification = {
    what: what || 'Credentials confirmed',
    source,
    date: date || new Date().toISOString().slice(0, 10),
    by: 'admin',
    recorded_at: new Date().toISOString(),
  };

  let row = listings.find((l) => l.slug === slug);
  if (row) {
    row.verification = verification;
    await commitFiles(env, `Verified: ${row.name}`,
      [{ path: 'data/listings.json', contentBase64: b64(JSON.stringify(listings, null, 2) + '\n') }]);
  } else {
    // one of the original listings written into build.py
    row = (await seedListings(env)).find((p) => p.slug === slug);
    if (!row) return page('Not found', '<h1>Not found</h1>', 404);
    const checks = await readChecks(env);
    checks.data[slug] = verification;
    await commitFiles(env, `Verified: ${row.name}`,
      [{ path: 'data/verifications.json', contentBase64: b64(JSON.stringify(checks.data, null, 2) + '\n') }]);
  }
  row.verification = verification;

  const base = env.SITE_URL || 'https://findwelldirectory.com';
  return page('Confirmed', `<h1>Confirmed</h1>
<p><strong>${esc(row.name)}</strong> now reads:</p>
<p style="background:#eff6f2;border:1px solid #cfe4d8;border-radius:6px;padding:10px 12px">
<strong>${esc(row.verification.what)}</strong> with ${esc(source)}, ${esc(row.verification.date)}.</p>
<p>Live in about a minute. <a href="${base}/api/review?key=${encodeURIComponent((env.SIGNING_SECRET || '').trim())}">Back to the list</a></p>`);
}

// ---------------------------------------------------------------- entry

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/apply' && request.method === 'POST') return await handleApply(request, env);
      if (url.pathname === '/api/approve') return await handleApprove(request, env);
      if (url.pathname === '/api/decline') return await handleDecline(request, env);
      if (url.pathname === '/api/pending') return await handlePending(request, env);
      if (url.pathname === '/api/selftest') return await handleSelftest(request, env);
      if (url.pathname === '/api/review') return await handleReview(request, env);
      if (url.pathname === '/api/categories') return await handleCategories(request, env);
      if (url.pathname === '/api/verify') return await handleVerify(request, env);
      if (url.pathname === '/api/aside') return await handleAside(request, env);
      if (url.pathname === '/api/edit-link') return await handleEditLink(request, env);
      if (url.pathname === '/api/edit') return await handleEdit(request, env);
      if (url.pathname === '/api/edit-email') return await handleEditEmail(request, env);
      if (url.pathname === '/api/change') return await handleChange(request, env);
      if (url.pathname === '/api/remove') return await handleRemove(request, env);
      if (url.pathname === '/api/renotify') return await handleRenotify(request, env);
    } catch (err) {
      console.error(err);
      if (url.pathname === '/api/apply') {
        return json({ ok: false, error: `Server error: ${String(err.message).slice(0, 160)}` }, 500);
      }
      return page('Error', `<h1>Something went wrong</h1><p>${esc(err.message)}</p>`, 500);
    }
    return env.ASSETS.fetch(request);
  },
  // wrangler.jsonc triggers.crons: once a day, the practitioner-update summary
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dailySummary(env).catch((err) => console.error(err)));
  },
};
