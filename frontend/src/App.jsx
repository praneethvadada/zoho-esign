import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout.jsx';
import { Spinner } from './components/ui.jsx';
import { useAuth } from './context/AuthContext.jsx';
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

function RequireAuth({ children, permission }) {
  const { user, loading, can } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner label="Loading…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (permission && !can(permission)) return <Navigate to="/" replace />;
  return children;
}

/** Staff land on the dashboard; people who can only sign land on My documents. */
function Home() {
  const { can } = useAuth();
  return can('documents:read') ? <Dashboard /> : <Navigate to="/my-documents" replace />;
}

function NotFound() {
  return (
    <div className="page">
      <h1>Page not found</h1>
      <Link to="/">Back to documents</Link>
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
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Home />} />
        <Route path="my-documents" element={<MyDocuments />} />
        <Route path="documents/upload" element={<RequireAuth permission="documents:create"><UploadDocument /></RequireAuth>} />
        <Route path="documents/:id" element={<DocumentDetails />} />
        <Route path="documents/:id/signers" element={<Signatories />} />
        <Route path="documents/:id/fields" element={<ConfigureFields />} />
        <Route path="documents/:id/review" element={<ReviewSend />} />
        <Route path="documents/:id/activity" element={<ActivityPage />} />
        <Route path="completed" element={<RequireAuth permission="documents:read"><CompletedDocuments /></RequireAuth>} />
        <Route path="settings/people" element={<RequireAuth permission="users:manage"><People /></RequireAuth>} />
        <Route path="settings/zoho" element={<RequireAuth permission="zoho:manage"><ZohoSettings /></RequireAuth>} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
