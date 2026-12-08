export function hasPaperclipAssignment() {
  return Boolean(process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID);
}
