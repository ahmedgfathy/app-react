import { useCallback, useEffect, useState } from "react";
import Auth from "./Auth.jsx";
import Admin from "./Admin.jsx";
import Chat from "./Chat.jsx";

export default function App() {
  // undefined = we do not know yet, null = no session.
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setUser(json?.user || null))
      .catch(() => setUser(null));
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    setUser(null);
  }, []);

  if (user === undefined) return <div className="boot">جارٍ التحميل…</div>;
  if (!user) return <Auth onLogin={setUser} />;
  if (user.role === "super_admin") return <Admin user={user} onLogout={logout} />;
  return <Chat user={user} onLogout={logout} />;
}
