import bcrypt from 'bcrypt';

export function isValidPassword(password: string): boolean {
  return (
    typeof password === 'string' &&
    Buffer.byteLength(password, 'utf8') <= 72 &&
    Array.from(password).length >= 12
  );
}

export async function hashPassword(password: string): Promise<string> {
  if (!isValidPassword(password)) {
    throw new Error('Password must contain at least 12 characters and at most 72 UTF-8 bytes');
  }

  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (!isValidPassword(password) || typeof hash !== 'string') return false;

  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}
