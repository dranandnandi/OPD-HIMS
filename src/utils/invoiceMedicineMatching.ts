import type { MedicineMaster } from '../types';
import type { InvoiceLine } from '../types/pharmacyImport';

const key = (value?: string | null) => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
/** Distributors prefix/suffix product names with print markers ("#AKILOS P TAB", "*DOLO 650"). They are not part of the name. */
export const cleanInvoiceMedicineName = (value?: string | null) =>
  (value || '').replace(/^[\s#*@$^~!+\-.:]+/, '').replace(/[\s#*@$^~!]+$/, '').replace(/\s+/g, ' ');
const nameKey = (value?: string | null) => cleanInvoiceMedicineName(value).toLowerCase();
/** Distributors abbreviate makers differently ("UNISON" vs "UNISON PHARMA", "TORRENT" vs "TORRENT PHARMA"). */
const mfrKey = (value?: string | null) => key(value).replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\b(pharmaceuticals?|pharma|laboratories|laboratory|labs?|healthcare|health care|lifesciences|life sciences|industries|india|private|pvt|limited|ltd|inc|co|company|corp|corporation)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();
const sameManufacturer = (a?: string | null, b?: string | null) => {
  if (!key(a) || !key(b)) return true;
  const x = mfrKey(a), y = mfrKey(b);
  if (!x || !y) return key(a) === key(b);
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
};
/** MRP and batch never identify a medicine. Never silently pick the first duplicate. */
export function invoiceMedicineMatches(line: Pick<InvoiceLine, 'medicineName' | 'strength' | 'manufacturer'>, medicines: MedicineMaster[]): MedicineMaster[] {
  return medicines.filter(m => nameKey(m.name) === nameKey(line.medicineName) &&
    (!key(line.strength) || !key(m.strength) || key(line.strength) === key(m.strength)) &&
    sameManufacturer(line.manufacturer, m.manufacturer));
}
