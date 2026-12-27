import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout.jsx';
import { Spinner } from './components/ui.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { mayOpen } from './lib/menu.js';
import { ActivityPage } from './pages/ActivityPage.jsx';
import { CompletedDocuments } from './pages/CompletedDocuments.jsx';
import { ConfigureFields } from './pages/ConfigureFields.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { DocumentDetails } from './pages/DocumentDetails.jsx';
import { Login } from './pages/Login.jsx';
import { MyDocuments } from './pages/MyDocuments.jsx';
import { People } from './pages/People.jsx';
import { PublicSigning } from './pages/PublicSigning.jsx';
import { ReviewSend } from './pages/ReviewSend.jsx';
import { Signatories } from './pages/Signatories.jsx';
import { SigningComplete } from './pages/SigningComplete.jsx';
import { UploadDocument } from './pages/UploadDocument.jsx';
import { ZohoSettings } from './pages/ZohoSettings.jsx';
import { AttendanceBoard } from './pages/hr/Attendance.jsx';
import { DocumentPage, Documents } from './pages/hr/Documents.jsx';
import { EmployeeForm, EmployeePage, Employees, Onboarding } from './pages/hr/Employees.jsx';
import { ExitPage, Exits, Extensions } from './pages/hr/Exits.jsx';
import { HrDashboard, TeamDashboard } from './pages/hr/Home.jsx';
import { LeaveBoard } from './pages/hr/Leave.jsx';
import { Masters } from './pages/hr/Masters.jsx';
import { Payroll, PayrollMonth } from './pages/hr/Payroll.jsx';
import { Reports } from './pages/hr/Reports.jsx';
import { Announcements, Approvals, Assets, ExpensesBoard, PerformanceBoard, Training } from './pages/hr/Talent.jsx';
import { Templates } from './pages/hr/Templates.jsx';
import { TimesheetsBoard } from './pages/hr/Timesheets.jsx';
import { Helpdesk, MyAssets, MyAttendance, MyCompensation, MyDashboard, MyExpenses, MyLeave, MyPayslips, MyPerformance, MyResignation, MyTraining, Notifications } from './pages/my/My.jsx';
import { MyProfile } from './pages/my/MyProfile.jsx';
import { MyTimesheets } from './pages/my/MyTimesheets.jsx';
import { AuditLog, CompanySettings, EmailSettings, Features, Workflows } from './pages/settings/Settings.jsx';

function Guard({ children }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.loading) return <Spinner label="Loading…" />;
  if (!auth.user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (!mayOpen(auth, location.pathname)) return <Navigate to="/" replace />;
  return children;
}

/** HR lands on the HR dashboard, staff on their own, and accounts that only send or sign documents on those. */
function Home() {
  const { can, isHr, user } = useAuth();
  if (isHr) return <HrDashboard />;
  if (user.employee) return <MyDashboard />;
  return can('documents:read') ? <Dashboard /> : <Navigate to="/my-documents" replace />;
}

function NotFound() {
  return (
    <div className="page">
      <h1>Page not found</h1>
      <Link to="/">Back to the dashboard</Link>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      {/* Public: for signers without an account, who arrive from the link in their email. */}
      <Route path="/sign" element={<PublicSigning />} />
      <Route path="/sign/complete" element={<SigningComplete />} />
      <Route element={<Guard><Layout /></Guard>}>
        <Route index element={<Home />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="helpdesk" element={<Helpdesk />} />
        <Route path="my-documents" element={<MyDocuments />} />
        <Route path="my">
          <Route path="profile" element={<MyProfile />} />
          <Route path="attendance" element={<MyAttendance />} />
          <Route path="timesheets" element={<MyTimesheets />} />
          <Route path="leave" element={<MyLeave />} />
          <Route path="compensation" element={<MyCompensation />} />
          <Route path="payslips" element={<MyPayslips />} />
          <Route path="expenses" element={<MyExpenses />} />
          <Route path="performance" element={<MyPerformance />} />
          <Route path="training" element={<MyTraining />} />
          <Route path="assets" element={<MyAssets />} />
          <Route path="resignation" element={<MyResignation />} />
        </Route>
        <Route path="team">
          <Route index element={<TeamDashboard />} />
          <Route path="people" element={<Employees team />} />
          <Route path="people/:id" element={<EmployeePage team />} />
          <Route path="attendance" element={<AttendanceBoard team />} />
          <Route path="timesheets" element={<TimesheetsBoard team />} />
          <Route path="leave" element={<LeaveBoard team />} />
          <Route path="performance" element={<PerformanceBoard team />} />
          <Route path="expenses" element={<ExpensesBoard team />} />
        </Route>
        <Route path="hr">
          <Route path="employees" element={<Employees />} />
          <Route path="employees/new" element={<EmployeeForm />} />
          <Route path="employees/:id" element={<EmployeePage />} />
          <Route path="onboarding" element={<Onboarding />} />
          <Route path="extensions" element={<Extensions />} />
          <Route path="exits" element={<Exits />} />
          <Route path="exits/:id" element={<ExitPage />} />
          <Route path="performance" element={<PerformanceBoard />} />
          <Route path="training" element={<Training />} />
          <Route path="assets" element={<Assets />} />
          <Route path="announcements" element={<Announcements />} />
          <Route path="attendance" element={<AttendanceBoard />} />
          <Route path="timesheets" element={<TimesheetsBoard />} />
          <Route path="leave" element={<LeaveBoard />} />
          <Route path="payroll" element={<Payroll />} />
          <Route path="payroll/:month" element={<PayrollMonth />} />
          <Route path="expenses" element={<ExpensesBoard />} />
          <Route path="reports" element={<Reports />} />
          <Route path="documents" element={<Documents />} />
          <Route path="documents/:id" element={<DocumentPage />} />
          <Route path="templates" element={<Templates />} />
          <Route path="masters" element={<Masters />} />
        </Route>
        <Route path="signing" element={<Dashboard />} />
        <Route path="documents/upload" element={<UploadDocument />} />
        <Route path="documents/:id" element={<DocumentDetails />} />
        <Route path="documents/:id/signers" element={<Signatories />} />
        <Route path="documents/:id/fields" element={<ConfigureFields />} />
        <Route path="documents/:id/review" element={<ReviewSend />} />
        <Route path="documents/:id/activity" element={<ActivityPage />} />
        <Route path="completed" element={<CompletedDocuments />} />
        <Route path="settings">
          <Route path="features" element={<Features />} />
          <Route path="workflows" element={<Workflows />} />
          <Route path="email" element={<EmailSettings />} />
          <Route path="company" element={<CompanySettings />} />
          <Route path="people" element={<People />} />
          <Route path="zoho" element={<ZohoSettings />} />
          <Route path="audit" element={<AuditLog />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
