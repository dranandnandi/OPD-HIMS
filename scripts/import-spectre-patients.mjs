// Import Spectre Skin Clinic's old reception register (Excel) as patients.
// Default is a read-only dry run that writes a report; pass --apply to write.
// Only ever touches the one clinic named below; never logs credentials.
//
//   node scripts/import-spectre-patients.mjs "<path to xlsx>"            dry run
//   node scripts/import-spectre-patients.mjs "<path to xlsx>" --apply    import
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import pg from 'pg';
import XLSX from 'xlsx';

const expectedProject = 'kiezgfhonvwryxpubfvl';
const clinicId = '1256ab2e-5e46-4bc5-bc91-1d9a53e3adb7';
const clinicName = 'Spectre Skin Clinic';
const migrationFile = '20261124090000_patient_old_record_notes.sql';
const migrationVersion = '20261124090000';
const migrationName = 'patient_old_record_notes';
// The register has no dates. Imported patients are back-dated to before the
// clinic's first in-app registration (25 Jun 2026), one minute apart in
// register order, so they sort below real registrations and in SSC order.
const createdBase = Date.parse('2026-01-01T00:00:00Z');
const outDir = 'output/spectre-import-20261124';

const file = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const apply = process.argv.includes('--apply');
if (!file) throw new Error('Pass the path to the Excel file.');

// ---------------------------------------------------------------- parse ----
const clean = value => (value == null ? '' : String(value).replace(/\s+/g, ' ').trim());

function parseAgeGender(raw) {
  const text = clean(raw);
  if (!text) return { age: null, gender: null, plain: true };
  const plain = text.match(/^(\d{1,3})\s*\/\s*([MF])$/i);
  if (plain && Number(plain[1]) <= 120) {
    return { age: Number(plain[1]), gender: plain[2].toUpperCase() === 'M' ? 'male' : 'female', plain: true };
  }
  let agePart = text;
  let gender = null;
  const withGender = text.match(/^(.*?)[\s/]*([MF])$/i);
  if (withGender) {
    agePart = withGender[1].trim();
    gender = withGender[2].toUpperCase() === 'M' ? 'male' : 'female';
  }
  let age = null;
  let match;
  if (/^\d{1,3}$/.test(agePart)) age = Number(agePart);
  else if ((match = agePart.match(/^(\d{1,3})\.\d+$/))) age = Number(match[1]);
  else if ((match = agePart.match(/^(\d{1,2})\s+\d\s*\/\s*\d$/))) age = Number(match[1]);      // "2 1/2"
  else if ((match = agePart.match(/^(\d)\d\s*\/\s*\d$/))) age = Number(match[1]);              // "11/2" = 1 1/2
  else if ((match = agePart.match(/^(\d{1,3})\s*y/i))) age = Number(match[1]);                 // "1y8m", "1Y"
  else if ((match = agePart.match(/^(\d{1,2})\s*(m|mth|mths|mnt|mon|month|months)$/i))) age = Math.floor(Number(match[1]) / 12);
  else if (/^\d{1,2}(\.\d+)?\s*(m|mth|mths|mnt|mon|month|months|d|day|days|w|wk|week|weeks)$/i.test(agePart)) age = 0;
  if (age != null && age > 120) age = null;
  return { age, gender, plain: false };
}

function parsePhone(raw) {
  if (raw == null || clean(raw) === '') return { phone: '', note: null };
  const text = typeof raw === 'number' ? String(Math.round(raw)) : clean(raw);
  const groups = text.split(/[^0-9]+/).filter(Boolean);
  const mobiles = [];
  for (const group of groups) {
    let digits = group;
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10 && /^[6-9]/.test(digits)) mobiles.push(digits);
  }
  if (mobiles.length === 1 && groups.length === 1) return { phone: mobiles[0], note: null };
  if (mobiles.length >= 1) return { phone: mobiles[0], note: `Phone as recorded: ${text}` };
  return { phone: '', note: `Phone as recorded: ${text}` };
}

const workbook = XLSX.read(await readFile(file), { cellDates: false });
const entries = [];
const skipped = [];
for (const sheetName of workbook.SheetNames) {
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: null });
  rows.forEach((row, index) => {
    const [sscRaw, nameRaw, ageGenderRaw, phoneRaw, diagnosisRaw] = [0, 1, 2, 3, 4].map(i => row[i] ?? null);
    const where = { sheet: sheetName, row: index + 1 };
    if ([sscRaw, nameRaw, ageGenderRaw, phoneRaw, diagnosisRaw].every(v => clean(v) === '')) return;
    if (clean(sscRaw).toUpperCase() === 'SSC NO') return;
    if (clean(sscRaw).toLowerCase() === 'total') return;
    const ssc = typeof sscRaw === 'number' && Number.isInteger(sscRaw) && sscRaw > 0 ? sscRaw : null;
    entries.push({ ...where, sscRaw, ssc, name: clean(nameRaw), ageGenderRaw, phoneRaw, diagnosis: clean(diagnosisRaw) });
  });
}

// A few rows have a mistyped SSC cell (" n", "S"). When the neighbours leave
// exactly one number free between them, that number is the row's.
const inferred = [];
entries.forEach((entry, i) => {
  if (entry.ssc != null) return;
  const before = entries[i - 1]?.ssc;
  const after = entries[i + 1]?.ssc;
  if (before != null && after != null && after - before === 2) {
    entry.ssc = before + 1;
    inferred.push({ sheet: entry.sheet, row: entry.row, recorded: clean(entry.sscRaw), usedSsc: entry.ssc, name: entry.name });
  }
});

const seenSsc = new Set();
const duplicateSsc = [];
const oddAgeGender = new Map();
const planned = [];
entries.forEach((entry, order) => {
  if (!entry.name) {
    skipped.push({ reason: 'no name', sheet: entry.sheet, row: entry.row, ssc: clean(entry.sscRaw), name: '', phone: clean(entry.phoneRaw), diagnosis: entry.diagnosis });
    return;
  }
  const notes = [];
  let patientNumber = null;
  if (entry.ssc != null && !seenSsc.has(entry.ssc)) {
    seenSsc.add(entry.ssc);
    patientNumber = String(entry.ssc).padStart(10, '0');
  } else if (entry.ssc != null) {
    duplicateSsc.push({ sheet: entry.sheet, row: entry.row, ssc: entry.ssc, name: entry.name });
    notes.push(`Old SSC No: ${entry.ssc} (number also used by another patient)`);
  } else if (clean(entry.sscRaw)) {
    notes.push(`Old SSC No as recorded: ${clean(entry.sscRaw)}`);
  }
  if (entry.diagnosis) notes.push(`Diagnosis: ${entry.diagnosis}`);
  const ageGender = parseAgeGender(entry.ageGenderRaw);
  if (!ageGender.plain) {
    const raw = clean(entry.ageGenderRaw);
    notes.push(`Age/gender as recorded: ${raw}`);
    const key = `${raw} => age ${ageGender.age ?? 'blank'}, ${ageGender.gender ?? 'gender blank'}`;
    oddAgeGender.set(key, (oddAgeGender.get(key) ?? 0) + 1);
  }
  const phone = parsePhone(entry.phoneRaw);
  if (phone.note) notes.push(phone.note);
  planned.push({
    sheet: entry.sheet, row: entry.row, ssc: entry.ssc,
    patient_number: patientNumber, name: entry.name, phone: phone.phone,
    age: ageGender.age, gender: ageGender.gender,
    old_record_notes: notes.length ? notes.join('\n') : null,
    created_at: new Date(createdBase + order * 60000).toISOString(),
  });
});

// -------------------------------------------------------------- connect ----
const projectRef = (await readFile('supabase/.temp/project-ref', 'utf8')).trim();
if (projectRef !== expectedProject) throw new Error('Unexpected linked project.');
const exported = spawnSync('supabase.exe', ['db', 'dump', '--linked', '--dry-run'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
if (exported.status !== 0) throw new Error('Supabase CLI login failed.');
const connection = {};
for (const name of ['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE']) {
  const match = exported.stdout.match(new RegExp(`^\\s*(?:export\\s+)?${name}=(?:"([^"\\n]*)"|'([^'\\n]*)'|([^\\s\\n]+))\\s*$`, 'm'));
  if (!match) throw new Error(`CLI did not provide ${name}.`);
  connection[name] = match[1] ?? match[2] ?? match[3];
}
if (!connection.PGHOST.endsWith('.supabase.com') || !connection.PGUSER.includes(projectRef)) throw new Error('Database target mismatch.');
const caResponse = await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt', { signal: AbortSignal.timeout(20000) });
if (!caResponse.ok) throw new Error('Could not download the published Supabase CA certificate.');
const ca = await caResponse.text();
if (!new X509Certificate(ca).subject.includes('Supabase')) throw new Error('Unexpected database CA.');
const client = new pg.Client({
  host: connection.PGHOST, port: Number(connection.PGPORT), user: connection.PGUSER,
  password: connection.PGPASSWORD, database: connection.PGDATABASE,
  ssl: { rejectUnauthorized: true, ca: [...rootCertificates, ca] }, connectionTimeoutMillis: 15000,
});

const nameKey = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const normalize = text => text.replaceAll('\r\n', '\n').trim();
const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const toCsv = (rows, columns) => [columns.join(','), ...rows.map(row => columns.map(c => csvCell(row[c])).join(','))].join('\r\n');

let inTransaction = false;
try {
  await client.connect();
  const role = (await client.query("SELECT pg_has_role(current_user,'postgres','MEMBER') allowed")).rows[0];
  if (!role.allowed) throw new Error('CLI login lacks the administration role.');
  await client.query('SET ROLE postgres');

  if (apply) {
    await client.query('BEGIN'); inTransaction = true;
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='180s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('import-spectre-patients-20261124'))");
  } else {
    await client.query('BEGIN TRANSACTION READ ONLY'); inTransaction = true;
  }

  const clinic = (await client.query('SELECT id, clinic_name FROM public.clinic_settings WHERE id=$1', [clinicId])).rows[0];
  if (!clinic || clinic.clinic_name !== clinicName) throw new Error('Clinic identity does not match.');

  const existing = (await client.query(
    'SELECT id, patient_number, name, phone FROM public.patients WHERE clinic_id=$1', [clinicId])).rows;
  const last10 = phone => { const d = (phone ?? '').replace(/[^0-9]/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
  const existingByKey = new Map();
  const existingPhones = new Set();
  const existingNumbers = new Set(existing.map(p => p.patient_number));
  for (const patient of existing) {
    const phone = last10(patient.phone);
    if (!phone) continue;
    existingPhones.add(phone);
    existingByKey.set(`${phone}|${nameKey(patient.name)}`, patient);
  }

  const toInsert = [];
  const alreadyRegistered = [];
  let samePhoneDifferentName = 0;
  for (const row of planned) {
    const match = row.phone ? existingByKey.get(`${row.phone}|${nameKey(row.name)}`) : null;
    if (match) {
      alreadyRegistered.push({ reason: 'already registered in app', sheet: row.sheet, row: row.row, ssc: row.ssc ?? '', name: row.name,
        phone: row.phone, diagnosis: row.old_record_notes ?? '', appPatientNumber: match.patient_number, appName: match.name });
      continue;
    }
    if (row.patient_number && existingNumbers.has(row.patient_number)) {
      throw new Error(`Patient number ${row.patient_number} already exists for this clinic - the import appears to have run already.`);
    }
    if (row.phone && existingPhones.has(row.phone)) samePhoneDifferentName += 1;
    toInsert.push(row);
  }

  const phoneCounts = new Map();
  for (const row of toInsert) if (row.phone) phoneCounts.set(row.phone, (phoneCounts.get(row.phone) ?? 0) + 1);
  const summary = {
    mode: apply ? 'apply' : 'dry run (nothing written)',
    clinic: clinic.clinic_name,
    rowsInFile: entries.length,
    toImport: toInsert.length,
    skippedNoName: skipped.length,
    skippedAlreadyRegistered: alreadyRegistered.length,
    existingPatientsBefore: existing.length,
    expectedPatientsAfter: existing.length + toInsert.length,
    details: {
      keepSscAsPatientNumber: toInsert.filter(r => r.patient_number).length,
      appAssignedNumber: toInsert.filter(r => !r.patient_number).length,
      sscInferredFromNeighbours: inferred,
      duplicateSsc,
      blankPhone: toInsert.filter(r => !r.phone).length,
      blankAge: toInsert.filter(r => r.age == null).length,
      blankGender: toInsert.filter(r => !r.gender).length,
      withDiagnosis: toInsert.filter(r => r.old_record_notes?.includes('Diagnosis:')).length,
      rowsSharingAPhoneInFile: [...phoneCounts.values()].filter(n => n > 1).reduce((a, b) => a + b, 0),
      samePhoneAsAnAppPatientButDifferentName: samePhoneDifferentName,
      nonStandardAgeGender: Object.fromEntries([...oddAgeGender.entries()].sort((a, b) => b[1] - a[1])),
    },
    sample: toInsert.slice(0, 3).concat(toInsert.slice(-2)).map(({ sheet, row, ...rest }) => rest),
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(`${outDir}/not-imported.csv`,
    toCsv([...skipped, ...alreadyRegistered], ['reason', 'sheet', 'row', 'ssc', 'name', 'phone', 'diagnosis', 'appPatientNumber', 'appName']));

  if (!apply) {
    await client.query('ROLLBACK'); inTransaction = false;
    await writeFile(`${outDir}/dry-run-report.json`, JSON.stringify(summary, null, 2));
    await writeFile(`${outDir}/to-import-preview.csv`,
      toCsv(toInsert, ['ssc', 'patient_number', 'name', 'phone', 'age', 'gender', 'old_record_notes', 'created_at']));
    console.log(JSON.stringify(summary, null, 2));
  } else {
    const sql = await readFile(`supabase/migrations/${migrationFile}`, 'utf8');
    const history = (await client.query('SELECT name,statements FROM supabase_migrations.schema_migrations WHERE version=$1', [migrationVersion])).rows[0];
    if (history && (history.name !== migrationName || normalize(history.statements?.join('\n') ?? '') !== normalize(sql))) {
      throw new Error('Migration version is already used by different SQL.');
    }
    if (!history) {
      await client.query(sql);
      await client.query('INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES($1,$2,$3::text[])', [migrationVersion, migrationName, [sql]]);
    }

    let inserted = 0;
    for (let start = 0; start < toInsert.length; start += 500) {
      const chunk = toInsert.slice(start, start + 500).map(({ sheet, row, ssc, ...rest }) => rest);
      const result = await client.query(
        `INSERT INTO public.patients (clinic_id, patient_number, name, phone, age, gender, old_record_notes, created_at)
         SELECT $1::uuid, r.patient_number, r.name, r.phone, r.age, r.gender::gender_enum, r.old_record_notes, r.created_at
         FROM jsonb_to_recordset($2::jsonb) AS r(patient_number text, name text, phone text, age integer, gender text, old_record_notes text, created_at timestamptz)
         ORDER BY r.created_at`,
        [clinicId, JSON.stringify(chunk)]);
      inserted += result.rowCount;
    }
    const after = Number((await client.query('SELECT count(*) n FROM public.patients WHERE clinic_id=$1', [clinicId])).rows[0].n);
    const otherClinics = Number((await client.query(
      "SELECT count(*) n FROM public.patients WHERE clinic_id IS DISTINCT FROM $1 AND (patient_number LIKE '0000%' OR old_record_notes IS NOT NULL)", [clinicId])).rows[0].n);
    if (inserted !== toInsert.length || after !== existing.length + toInsert.length || otherClinics !== 0) {
      throw new Error(`Verification failed: inserted ${inserted}, expected ${toInsert.length}; clinic total ${after}; other clinics touched ${otherClinics}.`);
    }
    await client.query('COMMIT'); inTransaction = false;
    const audit = { ...summary, inserted, patientsAfter: after, migration: history ? 'already applied' : 'applied',
      fileSha256: createHash('sha256').update(await readFile(file)).digest('hex'), committedAt: new Date().toISOString() };
    delete audit.sample;
    await writeFile(`${outDir}/import-audit.json`, JSON.stringify(audit, null, 2));
    console.log(JSON.stringify(audit, null, 2));
  }
} catch (error) {
  if (inTransaction) await client.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  await client.end().catch(() => {});
}
