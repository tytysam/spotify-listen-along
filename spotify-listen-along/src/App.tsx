import { createContext, useContext, useEffect, useState } from "react";
import { createBrowserRouter, Outlet, RouterProvider } from "react-router";
import type { UserSummary } from "../shared/types";
import { Header } from "./components/Header";
import { GooFilters } from "./components/ui/GooFilters";
import { Visualizer } from "./components/Visualizer";
import { getMe } from "./lib/api";
import { Home } from "./routes/Home";
import { NotFound } from "./routes/NotFound";
import { Room } from "./routes/Room";

/** undefined = still loading, null = logged out. */
export const SessionContext = createContext<{ user: UserSummary | null | undefined }>({ user: undefined });
export const useSession = () => useContext(SessionContext);

function Shell() {
  const [user, setUser] = useState<UserSummary | null | undefined>(undefined);
  useEffect(() => {
    getMe()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  return (
    <SessionContext.Provider value={{ user }}>
      <GooFilters />
      <Visualizer />
      <Header />
      <main className="page">
        <Outlet />
      </main>
      <footer className="footer">
        made with <span aria-label="love">♥</span> by{" "}
        <a href="http://www.tylercsamuelson.com" target="_blank" rel="noreferrer">
          tyler samuelson
        </a>
      </footer>
    </SessionContext.Provider>
  );
}

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { path: "/", element: <Home /> },
      { path: "/r/:slug", element: <Room /> },
      // Dev-only style preview with fake data; the branch is dropped from production builds.
      ...(import.meta.env.DEV
        ? [{ path: "/dev/styles", lazy: async () => ({ Component: (await import("./dev/StylePreview")).StylePreview }) }]
        : []),
      { path: "*", element: <NotFound /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
