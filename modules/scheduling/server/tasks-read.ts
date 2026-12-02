// The only door the Tasks module (schema `tasks`) has into scheduling data
// (tasks.md §3d.1): the function attendance already reads, read-only, on the
// caller's tenant transaction. Without Scheduling access it returns no shifts,
// so every shift-aware element of Tasks disappears rather than failing.
// `tests/guards/module-boundaries.test.ts` keeps Tasks to this file.
export { listPublishedShifts, type ScheduledShift } from './attendance-read';
