/**
 * The menu, and who may open each page. One list drives both, so a feature
 * that is switched off disappears from the menu and its address stops working.
 * The API enforces the same rules; this only decides what is shown.
 */
const hr = (a) => a.isHr;
const staff = (a) => Boolean(a.user.employee);
const team = (a) => a.user.is_supervisor;
const all = (...tests) => (a) => tests.every((t) => t(a));
const on = (key) => (a) => a.globalHas(key);
const mine = (key) => (a) => a.ownHas(key);

export const MENU = [
  { group: 'My work', items: [
    { to: '/', label: 'Dashboard', end: true, show: () => true },
    { to: '/my/profile', label: 'My profile', show: staff },
    { to: '/my/attendance', label: 'Attendance', show: staff },
    { to: '/my/timesheets', label: 'Timesheets', show: all(staff, mine('timesheets')) },
    { to: '/my/leave', label: 'Leave', show: all(staff, mine('leave')) },
    { to: '/my-documents', label: 'My documents', pending: true, show: (a) => !staff(a) || a.user.role !== 'employee' || a.ownHas('employee_documents') },
    { to: '/my/compensation', label: 'Compensation', show: staff },
    { to: '/my/payslips', label: 'Payslips', show: all(staff, mine('payroll')) },
    { to: '/my/expenses', label: 'Reimbursements', show: all(staff, mine('reimbursements')) },
    { to: '/my/performance', label: 'Performance', show: all(staff, mine('performance')) },
    { to: '/my/training', label: 'Training', show: all(staff, mine('training')) },
    { to: '/my/assets', label: 'Assets', show: all(staff, mine('assets')) },
    { to: '/my/resignation', label: 'Resignation', show: all(staff, mine('resignation_requests'), mine('exit_management')) },
    { to: '/helpdesk', label: 'HR helpdesk', show: (a) => a.isHr ? a.globalHas('self_service') : staff(a) && a.ownHas('self_service') },
    { to: '/notifications', label: 'Notifications', show: () => true },
    { to: '/approvals', label: 'Approvals', show: (a) => a.isHr || team(a) },
  ] },
  { group: 'My team', items: [
    { to: '/team', label: 'Team dashboard', end: true, show: team },
    { to: '/team/people', label: 'Team members', show: team },
    { to: '/team/attendance', label: 'Team attendance', show: team },
    { to: '/team/timesheets', label: 'Team timesheets', show: all(team, on('timesheets')) },
    { to: '/team/leave', label: 'Team leave', show: all(team, on('leave')) },
    { to: '/team/performance', label: 'Team performance', show: all(team, on('performance')) },
    { to: '/team/expenses', label: 'Team expenses', show: all(team, on('reimbursements')) },
  ] },
  { group: 'People', items: [
    { to: '/hr/employees', label: 'Employees', show: hr },
    { to: '/hr/onboarding', label: 'Onboarding', show: hr },
    { to: '/hr/extensions', label: 'Extensions', show: hr },
    { to: '/hr/exits', label: 'Exits', show: all(hr, on('exit_management')) },
    { to: '/hr/performance', label: 'Performance', show: all(hr, on('performance')) },
    { to: '/hr/training', label: 'Training', show: all(hr, on('training')) },
    { to: '/hr/assets', label: 'Assets', show: all(hr, on('assets')) },
    { to: '/hr/announcements', label: 'Announcements', show: hr },
  ] },
  { group: 'Time and pay', items: [
    { to: '/hr/attendance', label: 'Attendance', show: hr },
    { to: '/hr/timesheets', label: 'Timesheets', show: all(hr, on('timesheets')) },
    { to: '/hr/leave', label: 'Leave', show: all(hr, on('leave')) },
    { to: '/hr/payroll', label: 'Payroll', show: all(hr, on('payroll')) },
    { to: '/hr/expenses', label: 'Reimbursements', show: all(hr, on('reimbursements')) },
    { to: '/hr/reports', label: 'Reports', show: hr },
  ] },
  { group: 'Documents', items: [
    { to: '/hr/documents', label: 'Employee documents', show: hr },
    { to: '/hr/templates', label: 'Templates and clauses', show: hr },
    { to: '/signing', label: 'Signing requests', show: (a) => a.can('documents:read') },
    { to: '/documents/upload', label: 'Upload and send', show: (a) => a.can('documents:create') },
    { to: '/completed', label: 'Signed documents', show: (a) => a.can('documents:read') },
  ] },
  { group: 'Settings', items: [
    { to: '/hr/masters', label: 'Organisation lists', show: hr },
    { to: '/settings/features', label: 'Features', show: hr },
    { to: '/settings/workflows', label: 'Approvals and reminders', show: hr },
    { to: '/settings/email', label: 'Email', show: hr },
    { to: '/settings/company', label: 'Company', show: (a) => a.can('system:manage') },
    { to: '/settings/people', label: 'User accounts', show: (a) => a.can('users:manage') },
    { to: '/settings/zoho', label: 'Zoho Sign', show: (a) => a.can('zoho:manage') },
    { to: '/settings/audit', label: 'Audit log', show: (a) => a.can('audit:read') },
  ] },
];

/** Whether this person may open an address (the most specific menu entry decides). */
export function mayOpen(auth, pathname) {
  const items = MENU.flatMap((g) => g.items).filter((i) => i.to !== '/' && (pathname === i.to || pathname.startsWith(`${i.to}/`)));
  const best = items.sort((a, b) => b.to.length - a.to.length)[0];
  return !best || best.show(auth);
}
