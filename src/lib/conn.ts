// Connection state helper for smooth Online <-> Reconnecting <-> Offline/Held transitions.

export type ConnState = "online" | "reconnecting" | "offline" | "held";

export interface ConnInput {
  browserOnline: boolean;
  statusFailed: boolean;
  reconnecting?: boolean;
  staleCount?: number;
  hasHeld?: boolean;
}

export function deriveConnState(input: ConnInput): ConnState {
  if (!input.browserOnline) return "offline";
  if (input.reconnecting) return "reconnecting";
  if (input.statusFailed) return "offline";
  if ((input.staleCount ?? 0) > 0 || input.hasHeld) return "held";
  return "online";
}

export function connLabel(state: ConnState, recovered = false): string {
  if (state === "online" && recovered) return "Συνδέθηκε ξανά";
  switch (state) {
    case "online": return "Ζωντανά";
    case "reconnecting": return "Επανασύνδεση…";
    case "offline": return "Χωρίς σύνδεση";
    case "held": return "Τελευταία δεδομένα";
  }
}

export function shouldShowConn(state: ConnState, recovered = false): boolean {
  return state !== "online" || recovered;
}
