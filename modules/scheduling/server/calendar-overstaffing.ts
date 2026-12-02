import type { Tx } from '@/db/tx';
import { staffingSlots } from './calendar-demand';

export type CalendarOverstaffing = {
  date: string;
  roleId: string;
  roleName: string;
  positions: number;
  needed: number;
  surplus: number;
};
type Position = Pick<CalendarOverstaffing, 'date' | 'roleId' | 'roleName'> & { staffingDemand?: boolean };
type Need = Pick<Position, 'date' | 'roleId'> & { headcount: number };

/** Count real positions once, regardless of assignment or their hours within the local day. */
export function overstaffingForPositions(positions: Position[], needs: Need[]): CalendarOverstaffing[] {
  const key = (row: Pick<Position, 'date' | 'roleId'>) => `${row.date}:${row.roleId}`;
  const required = new Map<string, number>();
  for (const need of needs) required.set(key(need), (required.get(key(need)) ?? 0) + need.headcount);
  const days = new Map<string, CalendarOverstaffing>();
  for (const position of positions) {
    if (position.staffingDemand) continue;
    const id = key(position);
    const needed = required.get(id);
    // No staffing target means no need was set, so there is nothing to exceed.
    if (needed === undefined) continue;
    const day = days.get(id) ?? { date: position.date, roleId: position.roleId, roleName: position.roleName, positions: 0, needed, surplus: 0 };
    day.positions++;
    day.surplus = day.positions - day.needed;
    days.set(id, day);
  }
  return [...days.values()].filter(day => day.surplus > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.roleName.localeCompare(b.roleName) || a.roleId.localeCompare(b.roleId));
}

export async function calendarOverstaffing(tx: Tx, businessId: string, venue: string, positions: Position[]) {
  if (!positions.length) return [];
  const dates = positions.map(position => position.date).sort();
  return overstaffingForPositions(positions, await staffingSlots(tx, businessId, venue, dates[0], dates[dates.length - 1], true));
}
