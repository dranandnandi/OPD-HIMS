import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, RefreshCw, Search, AlertCircle, FileSpreadsheet } from 'lucide-react';
import { opdAccountingService } from '../../services/opdAccountingService';
import { clinicDate } from '../../utils/accounting';
import { opdAccountingSheets, type AccountingExportRow, type OpdAccountingReport } from '../../utils/opdAccounting';

const currency = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const tabs = [
  ['invoices', 'Bill register'], ['services', 'By service'], ['doctors', 'By doctor'], ['daily', 'Daily billing'],
  ['tax', 'Tax summary'], ['receipts', 'Collections & refunds'], ['outstanding', 'Outstanding & aging'], ['checks', 'Reconciliation'],
] as const;
type Tab = typeof tabs[number][0];
const columns: Record<Tab, string[]> = {
  invoices: ['Bill', 'Date', 'Patient', 'Doctor', 'Taxable value', 'GST', 'Services billed incl GST', 'Service net settled', 'Service balance now', 'Allocation'],
  services: ['Head', 'Service', 'Quantity', 'Gross excl GST', 'Discount excl GST', 'Taxable value', 'GST', 'Billed incl GST'],
  doctors: ['Doctor', 'Gross excl GST', 'Discount excl GST', 'Taxable value', 'GST', 'Billed incl GST'],
  daily: ['Date', 'Gross excl GST', 'Discount excl GST', 'Taxable value', 'GST', 'Billed incl GST'],
  tax: ['GST rate %', 'Tax basis', 'Taxable value', 'GST', 'Billed incl GST'],
  receipts: ['Date', 'Receipt', 'Bill', 'Patient', 'Type', 'Method', 'Collector', 'Whole receipt', 'Service portion', 'Service cash effect', 'Noncash adjustment', 'Allocation'],
  outstanding: ['Bill', 'Date', 'Patient', 'Doctor', 'Bill age (days)', 'Age', 'Service balance', 'Allocation'],
  checks: ['Bill', 'Issue', 'Difference'],
};
const numericCounts = new Set(['Quantity', 'GST rate %', 'Bill age (days)']);
const pageSize = 50;

export default function OpdServiceAccounts() {
  const today = clinicDate();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`), [to, setTo] = useState(today);
  const [period, setPeriod] = useState({ from, to });
  const [report, setReport] = useState<OpdAccountingReport | null>(null);
  const [loading, setLoading] = useState(true), [exporting, setExporting] = useState(false);
  const [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<Tab>('invoices'), [search, setSearch] = useState(''), [page, setPage] = useState(0);
  const requestId = useRef(0);
  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true); setError(''); setReport(null);
    opdAccountingService.getReport(period.from, period.to)
      .then(data => { if (id === requestId.current) setReport(data); })
      .catch(err => { if (id === requestId.current) setError(err instanceof Error ? err.message : 'Could not load accounts.'); })
      .finally(() => { if (id === requestId.current) setLoading(false); });
    return () => { requestId.current++; };
  }, [period, revision]);
  useEffect(() => { setPage(0); }, [tab, search, report]);
  const rows = useMemo(() => (report?.[tab] || []).filter(row => !search.trim() ||
    Object.values(row).some(value => String(value).toLowerCase().includes(search.trim().toLowerCase()))), [report, tab, search]);
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
  async function exportPeriod() {
    if (!report) return;
    setExporting(true); setError('');
    try {
      const XLSX = await import('xlsx');
      const book = XLSX.utils.book_new();
      const sheets = opdAccountingSheets(report);
      const metadata: AccountingExportRow[] = [
        { Measure: 'Clinic-local period (IST)', Value: `${report.from} to ${report.to}` },
        { Measure: 'Report generated / outstanding as at', Value: report.asAt },
        { Measure: 'Services scope', Value: 'OPD non-medicine lines. Pharmacy invoices and medicine lines excluded.' },
        { Measure: 'Billing basis', Value: 'Bill dates; stored totals. Taxable value excludes GST. No payment counted as revenue.' },
        { Measure: 'Cash basis', Value: 'Receipt dates, including older bills. Adjustments excluded from cash.' },
        { Measure: 'Net settled', Value: 'Saved bill settlement, after refunds and including noncash adjustments. This is separate from cash collected in the selected period.' },
        { Measure: 'Mixed bills', Value: 'Cash and balances allocated proportionally. These are estimates, not service-level receipt links.' },
        { Measure: 'Refunds', Value: 'Cash refunds are shown by receipt date; cumulative line refunds are separate. Refunds do not automatically create revenue/GST credit notes.' },
        { Measure: 'Outstanding', Value: 'Current balances, all periods. Age is measured from the bill date. Not a historical closing balance.' },
      ];
      XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(metadata), 'Read me');
      for (const [name, data] of Object.entries(sheets)) {
        const sheet = XLSX.utils.json_to_sheet(data.length ? data : [{ Result: 'No records for this period' }]);
        sheet['!cols'] = Object.keys(data[0] || {}).map(key => ({ wch: Math.min(45, Math.max(16, key.length + 2)) }));
        XLSX.utils.book_append_sheet(book, sheet, name);
      }
      XLSX.writeFile(book, `opd-service-accounts-${report.from}-to-${report.to}.xlsx`);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not export accounts.'); }
    finally { setExporting(false); }
  }
  const summary = report?.summary;
  return <div className="max-w-[1600px] mx-auto p-4 md:p-6 space-y-5">
    <div className="flex flex-wrap justify-between items-start gap-4">
      <div><h1 className="text-2xl font-bold text-gray-900">OPD Service Accounts</h1>
        <p className="text-gray-600 mt-1">Consultations, investigations, procedures and other services. Medicines are reported separately in Pharmacy.</p></div>
      <div className="flex gap-2">
        <button onClick={() => setRevision(n => n + 1)} disabled={loading} className="border rounded-lg px-3 py-2 bg-white flex items-center gap-2 disabled:opacity-50"><RefreshCw className="w-4 h-4" />Refresh</button>
        <button onClick={() => void exportPeriod()} disabled={!report || loading || exporting} className="bg-blue-600 text-white rounded-lg px-4 py-2 flex items-center gap-2 disabled:opacity-50"><Download className="w-4 h-4" />{exporting ? 'Exporting…' : 'Export period to Excel'}</button>
      </div>
    </div>
    <form className="bg-white border rounded-xl p-4 flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); setPeriod({ from, to }); }}>
      <label className="text-sm text-gray-700">From<input aria-label="Accounts from date" type="date" required value={from} onChange={e => setFrom(e.target.value)} className="block border rounded-lg p-2 mt-1" /></label>
      <label className="text-sm text-gray-700">To<input aria-label="Accounts to date" type="date" required value={to} min={from} onChange={e => setTo(e.target.value)} className="block border rounded-lg p-2 mt-1" /></label>
      <button className="bg-gray-900 text-white rounded-lg px-4 py-2">Apply dates</button>
      <div className="flex gap-3 text-sm ml-auto"><Link className="text-blue-700 underline" to="/billing/income">Combined income</Link><Link className="text-blue-700 underline" to="/billing/reconciliation">Daily collection</Link><Link className="text-blue-700 underline" to="/pharmacy">Pharmacy</Link></div>
    </form>
    {error && <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-lg flex gap-2" role="alert"><AlertCircle className="w-5 h-5 shrink-0" />{error}</div>}
    {loading && <p role="status" className="p-8 text-center text-gray-500">Loading service accounts…</p>}
    {report && summary && <>
      <p className="text-sm text-gray-500">Billing and receipt period: {report.from} to {report.to} (IST). Outstanding is current, across all dates.</p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {([
          ['Service revenue excl GST', summary.taxable], ['GST on service bills', summary.gst], ['Services billed incl GST', summary.billed], ['Discounts excl GST', summary.discount],
          ['Service cash received', summary.collections], ['Cash refunds', summary.refunds], ['Net service cash', summary.netCash], ['Current service outstanding', summary.outstanding],
        ] as Array<[string, number]>).map(([label, amount]) => <div key={label} className="border rounded-xl p-4 bg-white"><p className="text-sm text-gray-500">{label}</p><p className="text-xl font-semibold mt-1 tabular-nums">{currency(amount)}</p></div>)}
      </div>
      <div className="bg-blue-50 border border-blue-100 rounded-lg p-4 text-sm text-blue-900 space-y-1">
        <p><strong>{summary.bills} service bills.</strong> {summary.excludedPharmacy} pharmacy invoices and {summary.cancelled} cancelled OPD bills excluded from service revenue. Combined income already includes pharmacy; adding its total to pharmacy sales would double count them.</p>
        <p>Collections follow receipt dates. Mixed medicine/service bills use proportional allocations, marked in the tables. Noncash adjustments: <strong>{currency(summary.adjustments)}</strong>.</p>
        <p>GST is separated using the recorded line rate; this report does not determine tax classification. Cash refunds are separate from revenue and GST credit notes.</p>
      </div>
      <section className="bg-white border rounded-xl overflow-hidden">
        <div className="flex overflow-x-auto border-b" role="tablist" aria-label="Account reports">{tabs.map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`whitespace-nowrap px-4 py-3 text-sm border-b-2 ${tab === key ? 'border-blue-600 text-blue-700 font-semibold' : 'border-transparent text-gray-600'}`}>{label}{key === 'checks' && report.checks.length > 0 ? ` (${report.checks.length})` : ''}</button>)}</div>
        <div className="p-4 flex flex-wrap gap-3 items-center justify-between">
          <div className="flex items-center gap-2"><FileSpreadsheet className="w-5 h-5 text-gray-400" /><h2 className="font-semibold">{tabs.find(([key]) => key === tab)?.[1]}</h2><span className="text-sm text-gray-500">{rows.length} records</span></div>
          <label className="flex items-center gap-2 border rounded-lg px-3 py-2"><Search className="w-4 h-4 text-gray-400" /><input aria-label="Search account table" placeholder="Search this table" value={search} onChange={e => setSearch(e.target.value)} className="text-sm outline-none" /></label>
        </div>
        {tab === 'outstanding' && <p className="px-4 pb-3 text-sm text-amber-800">Balances as at {new Date(report.asAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST, across all periods. Age is measured from the bill date.</p>}
        {tab === 'tax' && <p className="px-4 pb-3 text-sm text-gray-600">Tax is derived from saved service totals and recorded rates. This is a reconciliation schedule, not a GST return.</p>}
        <div className="overflow-x-auto" role="tabpanel"><table className="min-w-full text-sm"><thead className="bg-gray-50"><tr>{columns[tab].map(column => <th key={column} className="px-4 py-3 text-left whitespace-nowrap font-medium text-gray-600">{column}</th>)}</tr></thead>
          <tbody className="divide-y">{visible.map((row, index) => <tr key={`${page}-${index}`} className="hover:bg-gray-50">{columns[tab].map(column => <td key={column} className="px-4 py-3 whitespace-nowrap tabular-nums">{typeof row[column] === 'number' && !numericCounts.has(column) ? currency(row[column] as number) : String(row[column] ?? '')}</td>)}</tr>)}
            {!visible.length && <tr><td colSpan={columns[tab].length} className="text-center text-gray-500 p-8">{tab === 'checks' && !search ? 'No reconciliation exceptions found.' : 'No matching records.'}</td></tr>}
          </tbody></table></div>
        <div className="border-t p-4 flex justify-between items-center text-sm text-gray-600"><span>Showing {rows.length ? page * pageSize + 1 : 0}–{Math.min((page + 1) * pageSize, rows.length)} of {rows.length}. Excel includes the entire applied period.</span>
          <div className="flex gap-2"><button disabled={!page} onClick={() => setPage(n => n - 1)} className="border rounded px-3 py-1 disabled:opacity-40">Previous</button><button disabled={(page + 1) * pageSize >= rows.length} onClick={() => setPage(n => n + 1)} className="border rounded px-3 py-1 disabled:opacity-40">Next</button></div></div>
      </section>
    </>}
  </div>;
}
