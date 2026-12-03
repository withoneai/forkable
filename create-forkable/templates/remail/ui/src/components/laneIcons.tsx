import { Crown, Inbox, MessageSquareReply, Target, UserPlus } from "lucide-react";
import type { Lane } from "@remail/core/types";

/** One icon per lane, shared by the sidebar, the phone's lane sheet and the palette. */
export const LANE_ICON: Record<Lane, React.ReactNode> = {
  vip: <Crown />, goals: <Target />, reply: <MessageSquareReply />, other: <Inbox />, screener: <UserPlus />,
};
