import { Router } from 'express';
import { approvalsRouter } from './approvals.js';
import { assetsRouter } from './assets.js';
import { attendanceRouter } from './attendance.js';
import { dashboardRouter } from './dashboard.js';
import { hrDocumentsRouter } from './documents.routes.js';
import { employeesRouter } from './employees.routes.js';
import { exitsRouter } from './exits.js';
import { expensesRouter } from './expenses.js';
import { extensionsRouter } from './extensions.js';
import { filesRouter } from './files.js';
import { leaveRouter } from './leave.js';
import { mastersRouter } from './masters.routes.js';
import { payrollRouter } from './payroll.js';
import { performanceRouter } from './performance.js';
import { reportsRouter } from './reports.js';
import { settingsRouter } from './settings.routes.js';
import { timesheetsRouter } from './timesheets.js';
import { trainingRouter } from './training.js';

/** Everything under /api/hr. Each router checks who may use it. */
export const hrRouter = Router();
hrRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store'); // personal data
  next();
});
for (const [path, router] of Object.entries({
  approvals: approvalsRouter, assets: assetsRouter, attendance: attendanceRouter, dashboard: dashboardRouter, documents: hrDocumentsRouter, employees: employeesRouter, exits: exitsRouter, expenses: expensesRouter,
  extensions: extensionsRouter, files: filesRouter, leave: leaveRouter, masters: mastersRouter, payroll: payrollRouter, performance: performanceRouter, reports: reportsRouter, timesheets: timesheetsRouter, training: trainingRouter,
})) hrRouter.use(`/${path}`, router);
hrRouter.use(settingsRouter);
