import { createContext, useContext, useEffect, useState } from "react";
import { createBrowserRouter, Outlet, RouterProvider } from "react-router";
import type { UserSummary } from "../shared/types";
import { Header } from "./components/Header";
import { getMe } from "./lib/api";
import { Home } from "./routes/Home";
import { NotFound } from "./routes/NotFound";
import { Room } from "./routes/Room";

/** undefined = still loading, null = logged out. */
const SessionContext = createContext<{ user: UserSummary | null | undefined }>({ user: undefined });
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
      { path: "*", element: <NotFound /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
