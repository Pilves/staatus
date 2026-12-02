'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { TIPS_COOKIE } from './tips';

/** Turns off every tip in this browser; set the same way as the `locale` cookie. */
export async function hideTips() {
  (await cookies()).set(TIPS_COOKIE, 'off', { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' });
  revalidatePath('/', 'layout');
}
