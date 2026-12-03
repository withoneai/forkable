import { Navigate, Route, Routes } from "react-router-dom";
import { MailboxProvider, useMailbox } from "./lib/mailbox";
import { Toaster } from "./components/ui/Toast";
import { Shell } from "./components/Shell";
import { pendingSetup, Start } from "./screens/Start";
import { Inbox } from "./screens/Inbox";
import { Next } from "./screens/Next";
import { Brief } from "./screens/Brief";
import { Filed } from "./screens/Filed";
import { WithRemail } from "./screens/WithRemail";
import { FilingSettings } from "./screens/settings/FilingSettings";
import { Calendar } from "./screens/Calendar";
import { Access } from "./screens/Access";
import { SettingsLayout } from "./screens/settings/SettingsLayout";
import { GoalsSettings } from "./screens/settings/GoalsSettings";
import { VipsSettings } from "./screens/settings/VipsSettings";
import { CalendarSettings } from "./screens/settings/CalendarSettings";
import { EngineSettings } from "./screens/settings/EngineSettings";
import { AdvancedSettings } from "./screens/settings/AdvancedSettings";
import { AccuracySettings } from "./screens/settings/AccuracySettings";
import { Check } from "./screens/Check";
import { GeneralSettings } from "./screens/settings/GeneralSettings";
import { Splash } from "./components/Splash";
import { ConnectSetup } from "./screens/ConnectSetup";

function Root() {
  const { loading, mailbox, mailboxes, me } = useMailbox();
  if (loading) return <Splash />;
  if (!mailbox || pendingSetup(mailboxes)) return <Navigate to="/start" replace />;
  // Until the first card is answered, home is Next, where the first tips are (docs/ONBOARDING.md).
  const learned = me?.onboarding?.learned ?? [];
  return <Navigate to={learned.includes("pick") ? "/inbox/vip" : "/next"} replace />;
}

export function App() {
  return (
    <MailboxProvider>
      <Routes>
        <Route path="/" element={<Root />} />
        <Route path="/start" element={<Start />} />
        <Route path="/setup/connect" element={<ConnectSetup />} />
        <Route path="/check" element={<Check />} />
        <Route element={<Shell />}>
          <Route path="/inbox/:lane?" element={<Inbox />} />
          <Route path="/thread/:threadId" element={<Inbox />} />
          <Route path="/all/thread/:threadId" element={<Inbox all />} />
          <Route path="/next" element={<Next />} />
          <Route path="/all/next" element={<Next all />} />
          <Route path="/all/:lane?" element={<Inbox all />} />
          <Route path="/brief" element={<Brief />} />
          <Route path="/filed/:tab?" element={<Filed />} />
          <Route path="/with-remail" element={<WithRemail />} />
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/access" element={<Access />} />
          <Route path="/settings" element={<SettingsLayout />}>
            <Route index element={<Navigate to="general" replace />} />
            <Route path="goals" element={<GoalsSettings />} />
            <Route path="vips" element={<VipsSettings />} />
            <Route path="filing" element={<FilingSettings />} />
            <Route path="calendar" element={<CalendarSettings />} />
            <Route path="writing" element={<EngineSettings />} />
            <Route path="accuracy" element={<AccuracySettings />} />
            <Route path="advanced" element={<AdvancedSettings />} />
            {/* The old tab names still open the right place. */}
            <Route path="calendars" element={<Navigate to="../calendar" replace />} />
            <Route path="engine" element={<Navigate to="../writing" replace />} />
            <Route path="database" element={<Navigate to="../advanced" replace />} />
            <Route path="general" element={<GeneralSettings />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster />
    </MailboxProvider>
  );
}
