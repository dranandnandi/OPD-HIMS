// Upgrade only the explicitly requested Meditrust clinic to gold; never log credentials.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import pg from 'pg';

const expectedProject = 'kiezgfhonvwryxpubfvl';
const projectRef = (await readFile('supabase/.temp/project-ref', 'utf8')).trim();
if (projectRef !== expectedProject) throw new Error('Unexpected linked project.');
const env = await readFile('.env', 'utf8');
const setting = name => env.match(new RegExp(`^${name}\\s*=\\s*["']?([^\\s"']+)`, 'm'))?.[1];
const activeUrl = setting('VITE_SUPABASE_USE_FALLBACK') === 'true'
  ? setting('VITE_SUPABASE_URL_FALLBACK') : setting('VITE_SUPABASE_URL');
const activeKey = setting('VITE_SUPABASE_USE_FALLBACK') === 'true'
  ? setting('VITE_SUPABASE_ANON_KEY_FALLBACK') : setting('VITE_SUPABASE_ANON_KEY');
const keyProject = activeKey ? JSON.parse(Buffer.from(activeKey.split('.')[1], 'base64url').toString()).ref : null;
const allowedHosts = [`${projectRef}.supabase.co`, 'clinic.anprohealthtech.com'];
if (!activeUrl || !allowedHosts.includes(new URL(activeUrl).hostname) || keyProject !== projectRef) throw new Error('Frontend database does not match linked project.');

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
for (const name of ['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE']) {
  const match = exported.stdout.match(new RegExp(`^\\s*(?:export\\s+)?${name}=(?:"([^"\\n]*)"|'([^'\\n]*)'|([^\\s\\n]+))\\s*$`, 'm'));
  if (!match) throw new Error(`CLI did not provide ${name}.`);
  connection[name] = match[1] ?? match[2] ?? match[3];
  if (/\$\{|\$\(/.test(connection[name])) throw new Error('Unresolved database connection value.');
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


let inTransaction = false;
try {
  await client.connect();
  const role = (await client.query("SELECT pg_has_role(current_user,'postgres','MEMBER') allowed")).rows[0];
  if (!role.allowed) throw new Error('CLI login lacks the administration role.');
  await client.query('SET ROLE postgres');
  const matches = (await client.query("SELECT id,clinic_name,clinic_tier FROM public.clinic_settings WHERE clinic_name ILIKE '%meditrust%' ORDER BY clinic_name,id")).rows;
  if (!process.argv.includes('--apply')) {
    console.log(JSON.stringify({projectRef, mode:'read-only preflight', clinics:matches},null,2));
  } else {
    const target = matches.filter(row => row.clinic_name.toLowerCase().replace(/[^a-z0-9]/g,'') === 'meditrustclinics');
    if (target.length !== 1) throw new Error('Expected exactly one Meditrust Clinics record.');
    await client.query('BEGIN'); inTransaction = true;
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
    const before = (await client.query('SELECT id,clinic_name,clinic_tier FROM public.clinic_settings WHERE id=$1 FOR UPDATE',[target[0].id])).rows[0];
    if (!before || before.clinic_name !== target[0].clinic_name) throw new Error('Clinic identity changed.');
    const updated = await client.query("UPDATE public.clinic_settings SET clinic_tier='gold' WHERE id=$1 AND clinic_tier IS DISTINCT FROM 'gold' RETURNING id,clinic_name,clinic_tier",[before.id]);
    const after = (await client.query('SELECT id,clinic_name,clinic_tier FROM public.clinic_settings WHERE id=$1',[before.id])).rows[0];
    if (after?.clinic_tier !== 'gold' || updated.rowCount > 1) throw new Error('Gold plan verification failed.');
    await client.query('COMMIT'); inTransaction = false;
    const committed = (await client.query('SELECT id,clinic_name,clinic_tier FROM public.clinic_settings WHERE id=$1',[before.id])).rows[0];
    if (committed?.clinic_tier !== 'gold') throw new Error('Committed plan verification failed.');
    const audit = {projectRef,status:updated.rowCount ? 'updated' : 'already_gold',before,after:committed,verifiedAt:new Date().toISOString()};
    await mkdir('output/meditrust-gold-20261116',{recursive:true});
    await writeFile('output/meditrust-gold-20261116/plan-update.json',JSON.stringify(audit,null,2));
    console.log(JSON.stringify(audit,null,2));
  }
} catch(error) {
  if(inTransaction) await client.query('ROLLBACK').catch(()=>{});
  console.error(JSON.stringify({error:error.message,code:error.code??null}));
  process.exitCode=1;
} finally {await client.end().catch(()=>{});}
