"use client";

import { useTransition } from "react";
import { completeTask, snoozeTask } from "@/lib/actions";

export function FollowUpRowActions({ taskId }: { taskId: string }) {
  const [pending, start] = useTransition();
  return (
    <div className={`flex gap-1 ${pending ? "opacity-50" : ""}`}>
      <button className="btn-secondary px-2 py-1 text-xs" onClick={() => start(() => snoozeTask(taskId, 1))}>+1 day</button>
      <button className="btn-secondary px-2 py-1 text-xs" onClick={() => start(() => snoozeTask(taskId, 7))}>+1 week</button>
      <button className="btn-primary px-2 py-1 text-xs" onClick={() => start(() => completeTask(taskId))}>Done</button>
    </div>
  );
}
