import type { ComponentProps } from 'react';
import { pageRequest } from '@/lib/auth/page-request';
import { readSelfOption } from '@/lib/people/employees';
import { AddPersonPanelClient } from './add-person-form';

/**
 * "Add person" with its one server fact: whether the signed-in owner can still
 * add themself ("This is me"). A failed read only drops that option.
 */
export async function AddPersonPanel(props: Omit<ComponentProps<typeof AddPersonPanelClient>, 'self'>) {
  const self = await readSelfOption(await pageRequest()).catch(() => null);
  return <AddPersonPanelClient {...props} self={self} />;
}
