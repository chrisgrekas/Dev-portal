import type { CustomerType, Role } from '../api/types';
import { getLang, msg, type Lang } from './i18n';

/** Ρόλος πελάτη — με τη σειρά που εμφανίζεται στο UI. */
export const CUSTOMER_TYPES: CustomerType[] = ['fleet', 'manufacturer', 'expert', 'insurance', 'bodyshop', 'other_partner'];
export const CUSTOMER_TYPE_LABEL: Record<CustomerType, string> = {
  fleet: 'Fleet',
  manufacturer: 'Manufacturer',
  expert: 'Expert',
  insurance: 'Insurance',
  bodyshop: 'Bodyshop',
  other_partner: 'Other Partner',
};

// Πάντα 24ωρη ώρα (π.χ. 21:46), χωρίς π.μ./μ.μ.
const LOCALES: Record<Lang, string> = { el: 'el-GR', en: 'en-GB', it: 'it-IT', de: 'de-DE', fr: 'fr-FR', es: 'es-ES' };
const formatters = (locale: string) => ({
  dateTime: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  day: new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  relative: new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }),
});
const cache: Partial<Record<Lang, ReturnType<typeof formatters>>> = {};
/** Οι μορφές της τρέχουσας γλώσσας· φτιάχνονται μία φορά η καθεμία. */
const fmt = () => (cache[getLang()] ??= formatters(LOCALES[getLang()]));

export const formatDateTime = (iso: string) => fmt().dateTime.format(new Date(iso));
export const formatDay = (iso: string) => fmt().day.format(new Date(iso));
export const formatTime = (iso: string) => fmt().time.format(new Date(iso));
export const dayKey = (iso: string) => new Date(iso).toDateString();

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];

export function timeAgo(iso: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  for (const [unit, seconds] of UNITS) {
    if (abs >= seconds) return fmt().relative.format(Math.round(diff / seconds), unit);
  }
  return msg('μόλις τώρα');
}

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Διαχειριστής',
  editor: 'Συντάκτης',
  viewer: 'Αναγνώστης',
  sales: 'Sales',
};

export const ROLES: Role[] = ['viewer', 'sales', 'editor', 'admin'];

export const formatNumber = (n: number) => n.toLocaleString(LOCALES[getLang()]);

/** «1 rule» / «12 rules» */
export const count = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;
