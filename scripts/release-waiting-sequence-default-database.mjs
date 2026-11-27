// Apply only the waiting-sequence default migration; never log credentials.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import pg from 'pg';

const file = '20261127100000_waiting_sequence_on_by_default.sql';
const version = '20261127100000';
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


const name = 'waiting_sequence_on_by_default';
const sql = await readFile(`supabase/migrations/${file}`, 'utf8');
const normalize = text => text.replaceAll('\r\n','\n').trim();
const inspect = async () => ({
  history: (await client.query('SELECT name,statements FROM supabase_migrations.schema_migrations WHERE version=$1',[version])).rows[0] ?? null,
  columnDefault: (await client.query("SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='clinic_settings' AND column_name='waiting_sequence_enabled'")).rows[0]?.column_default ?? null,
  clinics: (await client.query(`SELECT count(*)::int total,
      count(*) FILTER (WHERE waiting_sequence_enabled)::int enabled,
      count(*) FILTER (WHERE NOT waiting_sequence_enabled)::int disabled,
      count(*) FILTER (WHERE NOT waiting_sequence_enabled AND EXISTS (
        SELECT 1 FROM public.waiting_sequences w WHERE w.clinic_id=c.id AND w.is_active))::int disabled_with_active_steps
    FROM public.clinic_settings c`)).rows[0],
});
let inTransaction = false;
try {
  await client.connect();
  if (!(await client.query("SELECT pg_has_role(current_user,'postgres','MEMBER') allowed")).rows[0].allowed) throw new Error('CLI login lacks the migration role.');
  await client.query('SET ROLE postgres');
  if (!process.argv.includes('--apply')) {
    console.log(JSON.stringify({projectRef,mode:'read-only preflight',...await inspect()},null,2));
  } else {
    await client.query('BEGIN'); inTransaction=true;
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('release-waiting-sequence-default-20261127100000'))");
    const history=(await inspect()).history;
    if(history&&(history.name!==name||normalize(history.statements?.join('\n')??'')!==normalize(sql))) throw new Error('Migration version belongs to different SQL.');
    // Kept so the change can be undone clinic by clinic.
    const previouslyDisabled=(await client.query('SELECT id FROM public.clinic_settings WHERE NOT waiting_sequence_enabled ORDER BY id')).rows.map(r=>r.id);
    if(!history) {
      await client.query(sql);
      await client.query('INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES($1,$2,$3::text[])',[version,name,[sql]]);
    }
    const after=await inspect();
    const checks={
      defaultIsTrue:after.columnDefault==='true',
      noClinicDisabled:Boolean(history)||after.clinics.disabled===0,
      migrationRecorded:after.history?.name===name&&normalize(after.history.statements?.join('\n')??'')===normalize(sql),
    };
    if(Object.values(checks).some(v=>!v)) throw new Error(`Verification failed: ${JSON.stringify(checks)}`);
    await client.query('COMMIT');inTransaction=false;
    const audit={projectRef,migration:file,status:history?'already_applied':'applied',sha256:createHash('sha256').update(sql).digest('hex'),verifiedAt:new Date().toISOString(),checks,...await inspect(),previouslyDisabled};
    delete audit.history;
    await mkdir('output/waiting-sequence-default-20261127',{recursive:true});
    await writeFile('output/waiting-sequence-default-20261127/database-release.json',JSON.stringify(audit,null,2));
    console.log(JSON.stringify({...audit,previouslyDisabled:previouslyDisabled.length},null,2));
  }
}catch(error){
  if(inTransaction)await client.query('ROLLBACK').catch(()=>{});
  console.error(JSON.stringify({error:error.message,code:error.code??null}));process.exitCode=1;
}finally{await client.end().catch(()=>{});}
