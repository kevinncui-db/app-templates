import { createBrowserRouter, NavLink, Outlet, RouterProvider } from 'react-router';
import { Factory } from 'lucide-react';
import { BoardPage } from './pages/BoardPage';
import { LearningPage } from './pages/LearningPage';
import { NewRequestPage } from './pages/NewRequestPage';
import { RunPage } from './pages/RunPage';

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
    isActive ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

function Layout() {
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b bg-card px-4 md:px-6 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2">
            <Factory className="size-5 text-primary" />
            <span className="text-base font-semibold tracking-tight">Software Factory</span>
          </div>
          <nav className="flex gap-1">
            <NavLink to="/" end className={navLinkClass}>
              Board
            </NavLink>
            <NavLink to="/learning" className={navLinkClass}>
              Learning
            </NavLink>
            <NavLink to="/new" className={navLinkClass}>
              Feature request
            </NavLink>
          </nav>
        </div>
        <span className="hidden text-xs text-muted-foreground md:inline">
          Omnigent · Databricks Sandbox · Unity Gateway
        </span>
      </header>
      <main className="flex-1 px-4 md:px-6 py-6">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <BoardPage /> },
      { path: '/runs/:runId', element: <RunPage /> },
      { path: '/learning', element: <LearningPage /> },
      { path: '/new', element: <NewRequestPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
