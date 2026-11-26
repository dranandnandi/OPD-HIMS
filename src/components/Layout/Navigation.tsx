import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Users,
  FileText,
  Calendar,
  BarChart3,
  Settings,
  Activity,
  CalendarDays,
  CreditCard,
  LogOut,
  Pill,
  Star,
  TrendingUp,
  PieChart,
  RefreshCw,
  ChevronDown,
  LayoutDashboard,
  BedDouble,
  UserPlus,
  Receipt,
  Warehouse,
  ShieldCheck,
  Percent,
  MessageCircle,
  ClipboardList, RotateCcw, BookOpen, Truck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuth } from '../Auth/useAuth';
import { hasReceptionAccess } from '../../utils/roleAccess';
import { hasModuleAccess } from '../../utils/modulePermissions';
import InstallPWA from '../PWA/InstallPWA';
import { brand } from '../../config/branding';

interface NavItem {
  path: string;
  icon: LucideIcon;
  label: string;
  description: string;
}

/**
 * A nav item before permission filtering. `perm` is the module the item belongs
 * to; omit it for items that carry their own gate (e.g. WhatsApp & AI, which is
 * admin-or-reception rather than a module).
 */
type GatedNavItem = NavItem & { perm?: string };

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

const EXPANDED_GROUPS_KEY = 'sidebar_expanded_groups';

const Navigation: React.FC = () => {
  const location = useLocation();
  const { user, signOut } = useAuth();

  const clinicTier = user?.clinic?.clinicTier ?? 'silver';
  const isBasic = clinicTier === 'basic';
  const ipdEnabled = user?.clinic?.ipdEnabled ?? false;

  // Mirrors AdminOrReceptionRoute in App.tsx, which guards /settings/whatsapp-ai.
  const isAdminOrReception = hasReceptionAccess(user);

  // Every tab is a module the role must hold — mirrors ModuleRoute in App.tsx so
  // a hidden tab is unreachable, not merely unlisted. Roles that predate module
  // permissions still see the whole OPD sidebar (see hasModuleAccess).
  const gatedGroups: Array<{ id: string; label: string; items: GatedNavItem[] }> = [
    {
      id: 'front-desk',
      label: 'Front Desk',
      items: [
        { path: '/', icon: CalendarDays, label: 'Appointments', description: 'Schedule & manage appointments', perm: 'opd_appointments' },
        { path: '/patients', icon: Users, label: 'Patients', description: 'Manage patient records', perm: 'opd_patients' },
      ],
    },
    {
      id: 'opd',
      label: 'OPD',
      items: [
        { path: '/visits', icon: Activity, label: 'Visits', description: 'View all patient visits', perm: 'opd_visits' },
        ...(!isBasic ? [{ path: '/follow-ups', icon: Calendar, label: 'Follow-ups', description: 'Track patient follow-ups', perm: 'opd_followups' }] : []),
      ],
    },
    // The IPD group additionally requires the clinic's ipd_enabled platform flag.
    ...(ipdEnabled
      ? [{
        id: 'ipd',
        label: 'IPD',
        items: [
          { path: '/ipd/census', icon: LayoutDashboard, label: 'Census', description: 'Ward census & occupancy', perm: 'ipd_census' },
          { path: '/ipd/bed-board', icon: BedDouble, label: 'Bed Board', description: 'Live bed status', perm: 'ipd_census' },
          { path: '/ipd/admissions/new', icon: UserPlus, label: 'New Admission', description: 'Admit a patient', perm: 'ipd_admissions' },
          { path: '/ipd/billing', icon: Receipt, label: 'IPD Billing', description: 'Deposits, interim & final bills', perm: 'ipd_billing' },
          { path: '/ipd/discharges', icon: LogOut, label: 'Discharges', description: 'Discharge worklist & clearance', perm: 'ipd_billing' },
          { path: '/ipd/tpa', icon: ShieldCheck, label: 'TPA / Insurance', description: 'Pre-auth & claim worklist', perm: 'ipd_billing' },
          { path: '/ipd/doctor-share', icon: Percent, label: 'Doctor Share', description: 'Share rules & settlements', perm: 'ipd_billing' },
          { path: '/ipd/stores', icon: Warehouse, label: 'Stores', description: 'Ward stores & indents', perm: 'ipd_stores' },
        ],
      }]
      : []),
    {
      id: 'billing',
      label: 'Billing',
      items: [
        { path: '/billing', icon: CreditCard, label: 'OPD Billing', description: 'Manage bills & payments', perm: 'opd_billing' },
        { path: '/billing/reconciliation', icon: TrendingUp, label: 'Daily Collection', description: 'Daily payment reconciliation', perm: 'opd_collections' },
        { path: '/billing/refunds', icon: RotateCcw, label: 'Refund Requests', description: 'Approve, reject & pay out refunds', perm: 'opd_billing' },
        { path: '/billing/income', icon: PieChart, label: 'Income Break-up', description: 'Income by head & doctor, OPD + IPD', perm: 'analytics' },
        { path: '/billing/services', icon: BookOpen, label: 'OPD Service Accounts', description: 'Service register, collections, tax & receivables', perm: 'analytics' },
      ],
    },
    {
      id: 'pharmacy',
      label: 'Pharmacy',
      items: [
        { path: '/pharmacy', icon: Pill, label: 'Pharmacy', description: 'Manage medicine inventory', perm: 'pharmacy' },
        { path: '/pharmacy?sale=1', icon: Receipt, label: 'Counter Sale', description: 'Over-the-counter sale with GST invoice', perm: 'pharmacy' },
        { path: '/pharmacy/medicines', icon: Pill, label: 'Medicine Master', description: 'Rack, HSN, GST rate, barcode, prices', perm: 'pharmacy' },
        { path: '/pharmacy/inward', icon: Truck,label: 'Purchase Entry', description: 'Supplier invoice with batch, MRP & GST', perm: 'pharmacy' },
        { path: '/pharmacy/invoice-upload', icon: FileText, label: 'Invoice Upload', description: 'AI-powered invoice processing', perm: 'pharmacy' },
        { path: '/pharmacy/purchases', icon: BookOpen, label: 'Purchase Register', description: 'Purchases, debit notes, input GST', perm: 'pharmacy' },
        { path: '/pharmacy/gst', icon: Percent, label: 'GST Reports', description: 'Output, input credit, net payable', perm: 'pharmacy' },
        { path: '/pharmacy/mis', icon: BarChart3, label: 'Pharmacy MIS', description: 'Sales, margin, valuation, dead & expired stock', perm: 'pharmacy' },
        { path: '/pharmacy/indents', icon: ClipboardList, label: 'Ward Indents', description: 'Stock ordered by IP Pharmacy & ward stores', perm: 'pharmacy' },
      ],
    },
    ...(!isBasic
      ? [{
        id: 'growth',
        label: 'Growth & AI',
        items: [
          { path: '/gmb-review-requests', icon: Star, label: 'GMB Review Requests', description: 'Send review requests to patients', perm: 'gmb_reviews' },
          ...(isAdminOrReception
            ? [{ path: '/settings/whatsapp-ai', icon: MessageCircle, label: 'WhatsApp & AI', description: 'Scan QR to link WhatsApp' }]
            : []),
        ],
      }]
      : []),
  ];

  // Drop items the role cannot open, then drop groups left empty.
  const groups: NavGroup[] = gatedGroups
    .map(({ id, label, items }) => ({
      id,
      label,
      items: items
        .filter(({ perm }) => !perm || hasModuleAccess(user, perm))
        .map(({ path, icon, label, description }) => ({ path, icon, label, description })),
    }))
    .filter((group) => group.items.length > 0);

  // Analytics & Settings stay pinned at the bottom of the list, outside groups.
  // Waiting Sequences, Doctor Availability, AI Master Data, User Management
  // and IPD Masters are reachable from the Settings page instead of crowding
  // the sidebar. WhatsApp & AI is surfaced under Growth & AI because linking
  // the WhatsApp QR is a routine task, not one-time configuration.
  // Settings is never gated — it hosts every user's own profile page.
  const bottomItems: NavItem[] = [
    ...(hasModuleAccess(user, 'analytics')
      ? [{ path: '/analytics', icon: BarChart3, label: 'Analytics', description: 'Reports & insights' }]
      : []),
    { path: '/settings', icon: Settings, label: 'Settings', description: 'System configuration' },
  ];

  const [expanded, setExpanded] = React.useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(EXPANDED_GROUPS_KEY) || '{}');
    } catch {
      return {};
    }
  });

  const isGroupExpanded = (group: NavGroup) =>
    expanded[group.id] ?? true; // default open

  const toggleGroup = (id: string) => {
    setExpanded((prev) => {
      const next = { ...prev, [id]: !(prev[id] ?? true) };
      try {
        localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify(next));
      } catch {
        // localStorage unavailable — keep in-memory state only
      }
      return next;
    });
  };

  // Always reveal the group that owns the current route.
  const groupOfPath = groups.find((g) => g.items.some(({ path }) => path === location.pathname));

  const handleSignOut = async () => {
    try {
      await signOut();
    } catch (error) {
      console.error('Error signing out:', error);
    }
  };

  const renderItem = ({ path, icon: Icon, label, description }: NavItem) => (
    <li key={path}>
      <Link
        to={path}
        title={description}
        className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-all duration-200 group ${location.pathname === path
          ? 'bg-blue-50 text-blue-600 border-r-2 border-blue-600 shadow-sm'
          : 'text-gray-600 hover:bg-gray-50 hover:text-gray-800'
          }`}
      >
        <Icon className={`w-5 h-5 transition-colors ${location.pathname === path ? 'text-blue-600' : 'text-gray-400 group-hover:text-gray-600'
          }`} />
        <span className="font-medium truncate">{label}</span>
      </Link>
    </li>
  );

  return (
    <nav className="bg-white border-r border-gray-200 h-screen w-64 fixed left-0 top-0 z-10 flex flex-col">
      <div className="flex-1 p-6 overflow-y-auto">
        {/* Logo & Title */}
        <div className="space-y-4 mb-6">
          {/* Clinic Branding */}
          {user?.clinic && (
            <div className="flex items-center gap-3 p-3 bg-blue-50 rounded-lg border border-blue-200">
              {user.clinic.logoUrl &&
                user.clinic.logoUrl.trim() &&
                !user.clinic.logoUrl.includes('example.com') ? (
                <img
                  src={user.clinic.logoUrl}
                  alt={user.clinic.clinicName}
                  className="w-10 h-10 object-contain rounded-lg bg-white p-1"
                  onError={(e) => {
                    console.warn('Failed to load clinic logo:', user.clinic?.logoUrl);
                    e.currentTarget.style.display = 'none';
                  }}
                />
              ) : null}
              <div className="flex-1 min-w-0">
                <h2 className="text-lg font-bold text-blue-800 truncate">
                  {user.clinic.clinicName}
                </h2>
              </div>
            </div>
          )}

          {/* Platform Branding */}
          <div className="flex items-center gap-2">
            <img
              src={brand.logoUrl}
              alt={`${brand.company} Logo`}
              className={brand.navLogoClass}
            />
            <div>
              <p className="text-xs text-gray-500">{brand.poweredBy}</p>
            </div>
          </div>
        </div>

        {/* User Info */}
        {user && (
          <div className="mb-4 p-3 bg-blue-50 rounded-lg">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center">
                <span className="text-white text-sm font-medium">
                  {user?.name?.charAt(0)?.toUpperCase() ?? 'U'}
                </span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-800 truncate">{user?.name ?? 'User'}</p>
                <p className="text-xs text-gray-600 truncate">{user.roleName || 'User'}</p>
              </div>
            </div>
          </div>
        )}

        {/* Grouped Navigation */}
        <div className="space-y-1">
          {groups.map((group) => {
            const open = isGroupExpanded(group) || group === groupOfPath;
            return (
              <div key={group.id}>
                <button
                  onClick={() => toggleGroup(group.id)}
                  className="w-full flex items-center justify-between px-4 pt-3 pb-1 text-xs font-semibold uppercase tracking-wider text-gray-400 hover:text-gray-600"
                >
                  <span>{group.label}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${open ? '' : '-rotate-90'}`}
                  />
                </button>
                {open && <ul className="space-y-0.5">{group.items.map(renderItem)}</ul>}
              </div>
            );
          })}

          {/* Bottom (ungrouped) */}
          <div className="pt-3 mt-2 border-t border-gray-100">
            <ul className="space-y-0.5">{bottomItems.map(renderItem)}</ul>
          </div>
        </div>
      </div>

      {/* Install PWA Button */}
      <div className="px-6 pb-2">
        <InstallPWA variant="sidebar" />
      </div>

      {/* Refresh & Sign Out Buttons */}
      <div className="p-6 pt-3 border-t border-gray-200 space-y-1">
        {/* Refresh Button - Useful for PWA */}
        <button
          onClick={() => {
            window.location.reload();
          }}
          className="w-full flex items-center gap-3 px-4 py-2.5 text-gray-600 hover:bg-blue-50 hover:text-blue-600 rounded-lg transition-colors"
          title="Refresh to get latest data"
        >
          <RefreshCw className="w-5 h-5" />
          <span className="font-medium">Refresh App</span>
        </button>

        {/* Sign Out */}
        <button
          onClick={handleSignOut}
          className="w-full flex items-center gap-3 px-4 py-2.5 text-gray-600 hover:bg-red-50 hover:text-red-600 rounded-lg transition-colors"
        >
          <LogOut className="w-5 h-5" />
          <span className="font-medium">Sign Out</span>
        </button>
      </div>
    </nav>
  );
};

export default Navigation;
