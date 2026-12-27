import { Link } from 'react-router-dom';
import { Card, Loaded, Page, Stats, Table, day, label, useLoad } from '../../components/kit.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { timeAgo } from '../../lib/format.js';

export const attendanceStats = (s) => [['Total', s.total], ['Present', s.present, 'good'], ['Absent', s.absent, 'bad'], ['Half day', s.half_day, 'warn'], ['On leave', s.on_leave], ['Pending', s.pending, 'warn'], ['Not marked', s.not_marked, 'warn']];

function Dates({ title, rows }) {
  return <Card title={title}>{rows.length ? <ul className="plain-list">{rows.map((r) => <li key={r.id}><Link to={`/hr/employees/${r.id}`}>{r.full_name}</Link><span className="muted">{day(r.date)}</span></li>)}</ul> : <p className="muted">Nobody in the next 30 days</p>}</Card>;
}

export function HrDashboard() {
  const { user } = useAuth();
  const from = useLoad('/hr/dashboard/hr');
  return (
    <Page title={`Hello, ${user.name.split(' ')[0]}`} hint="Today at a glance" actions={<Link to="/hr/employees/new" className="btn btn-primary">Add employee</Link>}>
      <Loaded from={from}>
        {({ counts: c, attendance, joining, ending, probation, by_department: departments, activity }) => (
          <>
            <Stats items={[['Current people', c.people], ['Interns', c.interns], ['Onboarding', c.onboarding], ['Out for signature', c.signing], ['Open approvals', c.approvals], ['Open exits', c.exits], ['Helpdesk', c.tickets]]} />
            <Card title="Attendance today" actions={<Link to="/hr/attendance">Open attendance</Link>}><Stats items={attendanceStats(attendance)} /></Card>
            <div className="columns">
              <Dates title="Joining soon" rows={joining} />
              <Dates title="Engagements ending" rows={ending} />
              <Dates title="Probation ending" rows={probation} />
              <Card title="People by department"><ul className="plain-list">{departments.map((d) => <li key={d.name}><span>{d.name}</span><strong>{d.n}</strong></li>)}</ul></Card>
            </div>
            <Card title="Recent activity"><Table rows={activity} columns={[['action', 'What', (a) => label(a.action.replace('.', ' '))], ['employee_name', 'About'], ['user_name', 'By', (a) => a.user_name ?? 'System'], ['created_at', 'When', (a) => timeAgo(a.created_at)]]} /></Card>
          </>
        )}
      </Loaded>
    </Page>
  );
}

export function TeamDashboard() {
  const from = useLoad('/hr/dashboard/team');
  const { globalHas } = useAuth();
  return (
    <Page title="My team" actions={<Link to="/team/attendance" className="btn btn-primary">Mark attendance</Link>}>
      <Loaded from={from}>
        {({ attendance, counts: c, away }) => (
          <>
            <Card title="Attendance today"><Stats items={attendanceStats(attendance)} /></Card>
            <Card title="Waiting for you">
              <ul className="plain-list">
                {globalHas('timesheets') && <li><Link to="/team/timesheets">Timesheets to review</Link><strong>{c.timesheets}</strong></li>}
                {globalHas('leave') && <li><Link to="/approvals">Leave requests</Link><strong>{c.leave}</strong></li>}
                <li><Link to="/team/attendance">Attendance corrections</Link><strong>{c.corrections}</strong></li>
              </ul>
            </Card>
            <Card title="Away in the next two weeks"><Table empty="Nobody is away" rows={away} columns={[['full_name', 'Name'], ['start_date', 'From', (r) => day(r.start_date)], ['end_date', 'To', (r) => day(r.end_date)]]} /></Card>
          </>
        )}
      </Loaded>
    </Page>
  );
}
