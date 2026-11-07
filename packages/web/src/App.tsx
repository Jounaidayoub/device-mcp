import { Link, Outlet, createBrowserRouter, RouterProvider } from "react-router";
import { Consent } from "@/pages/Consent.js";
import { Dashboard } from "@/pages/Dashboard.js";
import { Pair } from "@/pages/Pair.js";
import { Settings } from "@/pages/Settings.js";
import { SignIn } from "@/pages/SignIn.js";

function Layout() {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <div className="metal-strip">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-4">
          <Link to="/" className="flex items-center gap-3">
            <span className="usbc-shell flex h-7 w-11 items-center justify-center rounded-md border border-slate-300"><span className="usbc-tongue h-2 w-6 rounded-full" /></span>
            <span className="text-base font-semibold tracking-tight">device-mcp</span>
            <span className="hidden text-xs text-muted-foreground sm:inline">temporary label · dashboard</span>
          </Link>
          <nav className="flex items-center gap-4 text-sm">
            <Link to="/" className="hover:underline">Devices</Link>
            <Link to="/sign-in" className="hover:underline">Sign in</Link>
            <Link to="/consent" className="hover:underline">Consent</Link>
            <Link to="/settings" className="hover:underline">Settings</Link>
          </nav>
        </div>
      </div>
      <main className="mx-auto max-w-6xl px-6 py-8">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <Dashboard /> },
      { path: "/sign-in", element: <SignIn /> },
      { path: "/consent", element: <Consent /> },
      { path: "/settings", element: <Settings /> },
      { path: "/pair", element: <Pair /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}

export default App;
