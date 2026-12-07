import { useCallback, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import IssuesBoard from './pages/IssuesBoard';
import OrgChart from './pages/OrgChart';
import ApprovalsPage from './pages/ApprovalsPage';
import SettingsPage from './pages/SettingsPage';
import AuditLogPage from './pages/AuditLogPage';
import Dashboard from './pages/Dashboard';
import InboxPage from './pages/InboxPage';
import GoalsPage from './pages/GoalsPage';
import ProjectsPage from './pages/ProjectsPage';
import RoutinesPage from './pages/RoutinesPage';
import SkillsPage from './pages/SkillsPage';
import CostsPage from './pages/CostsPage';
import AuthPage from './pages/AuthPage';
import Layout, { type AppRoute } from './components/Layout';
import WorkspaceOnboarding from './components/WorkspaceOnboarding';
import { ToastProvider } from './components/ToastProvider';
import { apiGet } from './lib/api';
import type { Company } from './types/models';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

const VALID_ROUTES: AppRoute[] = [
  'dashboard',
  'inbox',
  'org-chart',
  'goals',
  'projects',
  'issues',
  'routines',
  'skills',
  'costs',
  'approvals',
  'audit',
  'settings',
];

function parseHashRoute(): AppRoute {
  const raw = window.location.hash.replace('#/', '').replace('#', '');
  return VALID_ROUTES.includes(raw as AppRoute)
    ? (raw as AppRoute)
    : 'issues';
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<{
    id?: string;
    name: string;
    email: string;
  } | null>(() => {
    try {
      const token = localStorage.getItem('token');
      const saved = localStorage.getItem('user');
      if (!token || !saved) {
        if (saved && !token) {
          localStorage.removeItem('user');
          localStorage.removeItem('activeCompanyId');
        }
        return null;
      }
      return JSON.parse(saved);
    } catch {
      return null;
    }
  });

  const [companies, setCompanies] = useState<Company[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState<boolean>(Boolean(currentUser));
  const [companiesError, setCompaniesError] = useState('');
  const [companiesReloadTick, setCompaniesReloadTick] = useState(0);
  const [activeCompanyId, setActiveCompanyId] = useState<string>(() => {
    return localStorage.getItem('activeCompanyId') || '';
  });
  const [route, setRoute] = useState<AppRoute>(parseHashRoute);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);
  const [inboxCount, setInboxCount] = useState(0);

  const handleSelectCompany = useCallback((companyId: string) => {
    if (companyId) {
      localStorage.setItem('activeCompanyId', companyId);
    } else {
      localStorage.removeItem('activeCompanyId');
    }
    setActiveCompanyId(companyId);
  }, []);

  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHashChange);
    const handleAuthLogout = () => {
      localStorage.removeItem('activeCompanyId');
      queryClient.clear();
      setCompanies([]);
      setCompaniesError('');
      setActiveCompanyId('');
      setPendingApprovalsCount(0);
      setInboxCount(0);
      setCurrentUser(null);
    };
    window.addEventListener('auth:logout', handleAuthLogout);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('auth:logout', handleAuthLogout);
    };
  }, []);

  // Load strictly the authenticated user's own companies whenever currentUser changes
  useEffect(() => {
    if (!currentUser) {
      setCompanies([]);
      setCompaniesError('');
      setCompaniesLoading(false);
      return;
    }

    let cancelled = false;
    setCompaniesLoading(true);
    setCompaniesError('');

    apiGet<Company[] | { companies: Company[] }>('/api/companies')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : res.companies || [];
        setCompanies(list);

        const savedId = localStorage.getItem('activeCompanyId') || '';
        if (savedId && list.some((c) => c._id === savedId)) {
          setActiveCompanyId(savedId);
        } else if (list.length > 0) {
          localStorage.setItem('activeCompanyId', list[0]._id);
          setActiveCompanyId(list[0]._id);
        } else {
          localStorage.removeItem('activeCompanyId');
          setActiveCompanyId('');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setCompaniesError(err instanceof Error ? err.message : 'Unable to load workspaces.');
      })
      .finally(() => {
        if (!cancelled) setCompaniesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser, companiesReloadTick]);

  useEffect(() => {
    if (!currentUser || !activeCompanyId) {
      setPendingApprovalsCount(0);
      setInboxCount(0);
      return;
    }

    let cancelled = false;
    const fetchPending = () => {
      apiGet<{ approvals?: Array<{ status: string }> }>(
        `/api/companies/${activeCompanyId}/approvals`,
      )
        .then((res) => {
          if (cancelled) return;
          const pending = (res.approvals || []).filter(
            (a) => a.status === 'pending',
          ).length;
          setPendingApprovalsCount(pending);
        })
        .catch(() => {
          if (!cancelled) setPendingApprovalsCount(0);
        });

      apiGet<{ summary?: { total?: number } }>(
        `/api/companies/${activeCompanyId}/inbox`,
      )
        .then((res) => {
          if (!cancelled) setInboxCount(res.summary?.total ?? 0);
        })
        .catch(() => {
          if (!cancelled) setInboxCount(0);
        });
    };

    fetchPending();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchPending();
      }
    }, 15_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentUser, activeCompanyId]);

  const navigate = (nextRoute: AppRoute) => {
    window.location.hash = `/${nextRoute}`;
  };

  const handleAuthSuccess = (user: { id?: string; name: string; email: string }) => {
    localStorage.removeItem('activeCompanyId');
    queryClient.clear();
    setCompanies([]);
    setCompaniesError('');
    setActiveCompanyId('');
    setPendingApprovalsCount(0);
    setInboxCount(0);
    setCompaniesLoading(true);
    setCurrentUser(user);
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('activeCompanyId');
    queryClient.clear();
    setCompanies([]);
    setCompaniesError('');
    setActiveCompanyId('');
    setPendingApprovalsCount(0);
    setInboxCount(0);
    setCurrentUser(null);
  };

  const handleCompanyCreated = (company: Company) => {
    setCompanies((prev) => [company, ...prev.filter((c) => c._id !== company._id)]);
    handleSelectCompany(company._id);
    queryClient.invalidateQueries();
  };

  const handleCompanyDeleted = (deletedCompanyId: string) => {
    const remaining = companies.filter((c) => c._id !== deletedCompanyId);
    setCompanies(remaining);
    queryClient.clear();
    handleSelectCompany(remaining[0]?._id || '');
  };

  // If user is not authenticated, render Login / Register view
  if (!currentUser) {
    return (
      <ToastProvider>
        <AuthPage onAuthSuccess={handleAuthSuccess} />
      </ToastProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Layout
          currentUser={currentUser}
          companies={companies}
          companiesLoading={companiesLoading}
          activeCompanyId={activeCompanyId}
          onSelectCompany={handleSelectCompany}
          onCompanyCreated={handleCompanyCreated}
          route={route}
          onNavigate={navigate}
          pendingApprovalsCount={pendingApprovalsCount}
          inboxCount={inboxCount}
          onLogout={handleLogout}
        >
          {companiesLoading && !activeCompanyId ? (
            <div className="flex h-full items-center justify-center bg-zinc-950 text-xs text-zinc-400">
              Loading your isolated workspaces…
            </div>
          ) : companiesError && !activeCompanyId ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-zinc-950 p-6 text-center">
              <p className="text-sm font-medium text-red-400">{companiesError}</p>
              <button
                type="button"
                onClick={() => setCompaniesReloadTick((t) => t + 1)}
                className="rounded-md bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500"
              >
                Retry Loading Workspaces
              </button>
            </div>
          ) : !activeCompanyId ? (
            <WorkspaceOnboarding
              userName={currentUser.name}
              onWorkspaceCreated={(company) => handleCompanyCreated(company)}
            />
          ) : (
            <div key={activeCompanyId} className="h-full">
              {route === 'dashboard' && <Dashboard companyId={activeCompanyId} />}
              {route === 'inbox' && <InboxPage companyId={activeCompanyId} />}
              {route === 'org-chart' && <OrgChart companyId={activeCompanyId} />}
              {route === 'goals' && <GoalsPage companyId={activeCompanyId} />}
              {route === 'projects' && <ProjectsPage companyId={activeCompanyId} />}
              {route === 'routines' && <RoutinesPage companyId={activeCompanyId} />}
              {route === 'skills' && <SkillsPage companyId={activeCompanyId} />}
              {route === 'costs' && <CostsPage companyId={activeCompanyId} />}
              {route === 'approvals' && <ApprovalsPage companyId={activeCompanyId} />}
              {route === 'settings' && (
                <SettingsPage
                  companyId={activeCompanyId}
                  onWorkspaceCreated={handleCompanyCreated}
                  onWorkspaceDeleted={handleCompanyDeleted}
                />
              )}
              {route === 'audit' && <AuditLogPage companyId={activeCompanyId} />}
              {route === 'issues' && <IssuesBoard companyId={activeCompanyId} />}
            </div>
          )}
        </Layout>
      </ToastProvider>
    </QueryClientProvider>
  );
}
