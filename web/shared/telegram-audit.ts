export type TelegramAuditEntry = {
  at: number;
  direction: "incoming" | "outgoing";
  result: "admitted" | "ignored" | "sent";
  chat: string | null;
  sender: string | null;
  preview?: string;
  reason?: string;
};
