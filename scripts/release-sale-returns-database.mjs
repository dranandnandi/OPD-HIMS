// Customer medicine returns: read-only preflight by default, `--apply` to release.
// Applies only 20261124100000_pharmacy_sale_returns.sql; never logs credentials.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import pg from 'pg';

const file = '20261124100000_pharmacy_sale_returns.sql';
const version = '20261124100000';
const name = 'pharmacy_sale_returns';
const expectedProject = 'kiezgfhonvwryxpubfvl';
const outputDir = 'output/pharmacy-sale-returns-20261124';
const projectRef = (await readFile('supabase/.temp/project-ref', 'utf8')).trim();
if (projectRef !== expectedProject) throw new Error('Unexpected linked project.');

const exported = spawnSync('supabase.exe', ['db', 'dump', '--linked', '--dry-run'], {
  encoding: 'utf8', windowsHide: true, timeout: 60000,
});
if (exported.status !== 0) {
  const detail = (exported.stderr ?? '')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database URL]')
    .replace(/(PGPASSWORD\s*=|password\s*[:=])[^\s\n]+/gi, '$1[redacted]');
  throw new Error(`Supabase CLI login failed (${exported.error?.code ?? exported.status}): ${detail}`);
}
const connection = {};
for (const key of ['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE']) {
  const match = exported.stdout.match(new RegExp(`^\\s*(?:export\\s+)?${key}=(?:"([^"\\n]*)"|'([^'\\n]*)'|([^\\s\\n]+))\\s*$`, 'm'));
  if (!match) throw new Error(`CLI did not provide ${key}.`);
  connection[key] = match[1] ?? match[2] ?? match[3];
  if (/\$\{|\$\(/.test(connection[key])) throw new Error('Unresolved database connection value.');
}
if (!connection.PGHOST.endsWith('.supabase.com') || !connection.PGUSER.includes(projectRef)) throw new Error('Database target mismatch.');
const caResponse = await fetch('https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt', { signal: AbortSignal.timeout(20000) });
if (!caResponse.ok) throw new Error('Could not download the published Supabase CA certificate.');
const ca = await caResponse.text();
const certificate = new X509Certificate(ca);
if (!certificate.ca || !certificate.subject.includes('Supabase')) throw new Error('Unexpected database CA.');
const client = new pg.Client({
  host: connection.PGHOST, port: Number(connection.PGPORT), user: connection.PGUSER,
  password: connection.PGPASSWORD, database: connection.PGDATABASE,
  ssl: { rejectUnauthorized: true, ca: [...rootCertificates, ca] }, connectionTimeoutMillis: 15000,
});

const sql = await readFile(`supabase/migrations/${file}`, 'utf8');
const normalize = text => text.replaceAll('\r\n', '\n').trim();
const one = async (text, args = []) => (await client.query(text, args)).rows[0];
const inspect = async () => ({
  history: await one('SELECT name,statements FROM supabase_migrations.schema_migrations WHERE version=$1', [version]) ?? null,
  // Everything the migration builds on. All must be true before it can apply.
  requires: await one(`SELECT
    to_regclass('public.pharmacy_operation_requests') IS NOT NULL AS operation_requests,
    to_regclass('public.refund_requests') IS NOT NULL AS refund_requests,
    to_regprocedure('public.indian_fy_label(date)') IS NOT NULL AS fy_label,
    to_regprocedure('public.user_clinic_ids()') IS NOT NULL AS clinic_scope,
    EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.refund_requests'::regclass AND tgname='trigger_enforce_refund_request_rules') AS refund_approval_guard,
    (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='bill_items'
      AND column_name IN ('billed_quantity','billed_unit','refunded_quantity','refunded_amount','medicine_id','batch_id','expiry_date'))=7 AS bill_item_columns,
    (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='payment_records'
      AND column_name IN ('record_type','refund_request_id','reason','approved_by'))=4 AS payment_record_columns,
    (SELECT data_type='numeric' FROM information_schema.columns WHERE table_schema='public' AND table_name='medicines_master' AND column_name='current_stock') AS fractional_stock`),
  installed: await one(`SELECT
    to_regclass('public.pharmacy_sale_returns') IS NOT NULL AS returns_table,
    to_regclass('public.pharmacy_sale_return_items') IS NOT NULL AS return_items_table,
    to_regprocedure('public.save_pharmacy_sale_return(uuid,uuid,jsonb)') IS NOT NULL AS rpc`),
  // The GST credit-note rows move from bill_items.refunded_amount to the new
  // credit notes. Nothing wrote those columns before, so this should be zero.
  legacyRefundedLines: Number((await one(`SELECT count(*) c FROM public.bill_items bi JOIN public.bills b ON b.id=bi.bill_id
    WHERE b.bill_type='pharmacy' AND (COALESCE(bi.refunded_amount,0)>0 OR COALESCE(bi.refunded_quantity,0)>0)`)).c),
});

let inTransaction = false;
try {
  await client.connect();
  const role = await one("SELECT pg_has_role(current_user,'postgres','MEMBER') allowed");
  if (!role.allowed) throw new Error('CLI login lacks the migration role.');
  await client.query('SET ROLE postgres');
  const before = await inspect();
  if (!process.argv.includes('--apply')) {
    console.log(JSON.stringify({ projectRef, mode: 'read-only preflight', applied: !!before.history, ...before, history: before.history?.name ?? null }, null, 2));
  } else {
    if (Object.values(before.requires).some(value => !value)) throw new Error(`Missing prerequisites: ${JSON.stringify(before.requires)}`);
    if (before.legacyRefundedLines > 0 && !before.history) throw new Error('Existing refunded pharmacy lines found; review the GST credit-note change before applying.');
    await client.query('BEGIN'); inTransaction = true;
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('release-pharmacy-sale-returns-20261124100000'))");
    const history = (await inspect()).history;
    if (history && (history.name !== name || normalize(history.statements?.join('\n') ?? '') !== normalize(sql))) {
      throw new Error('Migration version is already used by different SQL.');
    }
    if (!history) {
      // The file carries its own BEGIN/COMMIT; run it inside this transaction so
      // the schema and its history row commit together.
      await client.query(sql.replace(/^BEGIN;\s*$/gmi, '').replace(/^COMMIT;\s*$/gmi, ''));
      await client.query('INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES($1,$2,$3::text[])', [version, name, [sql]]);
    }
    const privileges = await one(`SELECT
      has_function_privilege('authenticated','public.save_pharmacy_sale_return(uuid,uuid,jsonb)','EXECUTE') AS rpc_for_staff,
      NOT has_function_privilege('anon','public.save_pharmacy_sale_return(uuid,uuid,jsonb)','EXECUTE') AS rpc_closed_to_anon,
      has_table_privilege('authenticated','public.pharmacy_sale_returns','SELECT') AS staff_can_read,
      NOT has_table_privilege('authenticated','public.pharmacy_sale_returns','INSERT') AS no_direct_writes,
      NOT has_table_privilege('authenticated','public.pharmacy_sale_return_items','UPDATE') AS no_direct_item_writes,
      (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.pharmacy_sale_returns'::regclass,'public.pharmacy_sale_return_items'::regclass,'public.pharmacy_sale_return_counters'::regclass)) AS row_security`);
    const after = await inspect();
    const checks = { ...after.installed, ...privileges,
      migrationRecorded: after.history?.name === name && normalize(after.history.statements?.join('\n') ?? '') === normalize(sql) };
    if (Object.values(checks).some(value => !value)) throw new Error(`Schema verification failed: ${JSON.stringify(checks)}`);
    await client.query('COMMIT'); inTransaction = false;
    const audit = { projectRef, migration: file, status: history ? 'already_applied' : 'applied',
      sha256: createHash('sha256').update(sql).digest('hex'), verifiedAt: new Date().toISOString(), checks };
    await mkdir(outputDir, { recursive: true });
    await writeFile(`${outputDir}/database-release.json`, JSON.stringify(audit, null, 2));
    console.log(JSON.stringify(audit, null, 2));
  }
} catch (error) {
  if (inTransaction) await client.query('ROLLBACK').catch(() => {});
  console.error(JSON.stringify({ error: error.message, code: error.code ?? null }));
  process.exitCode = 1;
} finally { await client.end().catch(() => {}); }
