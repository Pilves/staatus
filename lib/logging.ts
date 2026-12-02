import 'next/dist/compiled/server-only';

// Worker-safe logic lives in logging-core.ts (no Next.js imports).
// This file re-exports everything and adds the RSC guard so the module
// cannot be bundled into a client component or loaded in a plain Node
// subprocess (the worker imports logging-core directly).
export { logAdminFailure, logApiCall, logAssistant, logTaskDelete } from './logging-core';
