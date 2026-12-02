export const moduleIds = ['scheduling', 'attendance', 'tasks'] as const;
export type ModuleId = typeof moduleIds[number];
/** What the public pages (landing pricing, its structured data, llms.txt) offer; a module joins at launch. */
export const listedModuleIds = ['scheduling', 'attendance'] as const satisfies readonly ModuleId[];
