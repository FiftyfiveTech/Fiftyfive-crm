"use client";

import { askClaude } from "@/components/ClaudeChat";

/** Opens the Ask Claude panel and sends `prompt`, as if the user had typed it. */
export function AskClaudeButton({ prompt, className, children }: { prompt: string; className?: string; children: React.ReactNode }) {
  return (
    <button type="button" className={className} onClick={() => askClaude(prompt)}>
      {children}
    </button>
  );
}
