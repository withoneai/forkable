import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, type Me } from "./lib/api";
import { StoreProvider } from "./lib/store";
import { Shell } from "./components/Shell";
import { Spinner } from "./components/bits";
import { Landing } from "./landing/Landing";
import { Start } from "./screens/Start";
import { Setup } from "./screens/Setup";
import { Companies } from "./screens/Companies";
import { People } from "./screens/People";
import { Pipeline } from "./screens/Review";
import { Playbook } from "./screens/Playbook";
import { NewHunt } from "./screens/NewHunt";
import { Activity, Sources } from "./screens/Sources";
import { Agents } from "./screens/Agents";
import { Chats } from "./screens/Chats";
import { YourData } from "./screens/YourData";
import { GetReady, Home } from "./screens/GetReady";
import { PitchPage } from "./screens/Pitch";

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const loc = useLocation();
  useEffect(() => {
    const none: Me = { signedIn: false, user: null, connect: { configured: false }, claude: false };
    void Promise.all([api<Me>("/me").catch(() => none), api<Me["sample"]>("/sample").catch(() => undefined)]).then(([m, sample]) => setMe({ ...m, sample }));
  }, [loc.pathname]);
  if (!me) return <div className="empty" style={{ height: "100vh" }}><Spinner size={18} /></div>;
  return (
    <Routes>
      {/* npx Scout (and the keyless demo) runs on the person's own computer: no landing page, straight to the app. */}
      <Route path="/" element={me.packaged || me.sample?.demo ? <Navigate to="/app" replace /> : <Landing />} />
      <Route path="/start" element={me.signedIn ? <Navigate to="/app" replace /> : <Start me={me} />} />
      <Route path="/setup/connect" element={<Setup />} />
      <Route path="/app/*" element={me.signedIn ? <StoreProvider me={me}><AppRoutes /></StoreProvider> : <Navigate to="/start" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Home />} />
        <Route path="get-ready" element={<GetReady />} />
        <Route path="companies" element={<Companies />} />
        <Route path="people" element={<People />} />
        <Route path="pipeline" element={<Pipeline />} />
        <Route path="review" element={<KeepQuery to="/app/pipeline" />} />
        <Route path="hunts/new" element={<NewHunt />} />
        <Route path="sources" element={<Sources />} />
        <Route path="logs" element={<Activity />} />
        <Route path="activity" element={<KeepQuery to="/app/logs" />} />
        <Route path="playbook" element={<Playbook />} />
        <Route path="agents" element={<Agents />} />
        <Route path="chats" element={<Chats />} />
        <Route path="data" element={<YourData />} />
        <Route path="pitch" element={<PitchPage />} />
        <Route path="*" element={<Navigate to="companies" replace />} />
      </Route>
    </Routes>
  );
}

/** An old address (Review, Activity) that moved: go to the new one, keeping ?hunt=. */
function KeepQuery({ to }: { to: string }) {
  const loc = useLocation();
  return <Navigate to={`${to}${loc.search}`} replace />;
}
