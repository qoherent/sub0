// Re-exported from shared parent module so existing pi-parent callers remain unchanged.
export {
  ACTIVITY_WINDOW_MS,
  decideHeartbeat,
  secondsToMs,
  taskStateOf,
  type AwaitedTaskState,
  type HeartbeatDecision,
} from '../parent/heartbeat.js';
