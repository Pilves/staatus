/**
 * The closed scope list and the expiry choices, in a module with
 * no server imports so the Settings form can render the checkboxes from the
 * same source the database check and the catalog use.
 */
export const apiTokenScopes = [
  'schedule:read', 'schedule:write', 'schedule:publish', 'people:read', 'people:write', 'attendance:read', 'requests:write',
  'tasks:read', 'tasks:write',
] as const;

export type ApiScope = (typeof apiTokenScopes)[number];

/** The lifetimes Settings offers, in days; `null` is "never". */
export const apiTokenLifetimes = [30, 90, 365] as const;
