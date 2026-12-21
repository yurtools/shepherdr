// Shepherdr's Mini App wire. IDs are view handles, never shell arguments or file paths.
export type MiniSpace = { id: string; name: string; following: boolean; since: number | null; screenshots: boolean };
export type MiniFeature = { id: string; space: string; name: string; kind: "assistant" | "feature"; state: string; chat?: string; openTasks: number; lastOutput?: number };
export type MiniTask = { id: string; space: string; feature?: string; ref: string; name: string; state: string; progress?: number; planning?: string; ready: boolean; reason?: string; at?: number; canResume?: boolean; canDone?: boolean };
export type MiniQuestion = {
  id: string; space: string; chat: string; title: string; choices: string[]; from?: string;
  parts?: { title: string; choices: string[]; multi?: boolean }[];
  multi?: boolean; other?: boolean; plan?: string; noteRequiredFor?: number;
};
export type MiniPost = { id: string; at: number; space: string; chat: string; from: string; text?: string; file?: { name: string }; who?: "you" | "agent" };
export type MiniSnapshot = {
  online: boolean; spaces: MiniSpace[]; features: MiniFeature[]; tasks: MiniTask[];
  questions: MiniQuestion[]; posts: MiniPost[];
};
export type MiniAnswer = { choice?: number; choices?: number[]; answers?: string[]; other?: string; note?: string };
export type MiniReview = { task: string; receipt: string; text: string; label: string };
export type MiniAction =
  | { kind: "follow"; space: string; on: boolean }
  | { kind: "send"; space: string; chat: string; text: string }
  | { kind: "answer"; space: string; question: string; answer: MiniAnswer }
  | { kind: "review"; space: string; task: string }
  | { kind: "accept"; space: string; task: string; receipt: string }
  | { kind: "resume" | "done"; space: string; task: string };
