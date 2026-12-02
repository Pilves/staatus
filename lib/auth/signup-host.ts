/** Only the configured public site or its www alias may start or complete registration. */
export function signupRootDomain() {
  const root = process.env.APP_ROOT_DOMAIN?.trim().toLowerCase();
  if (!root || root.length > 253 || !root.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new Error('invalid_signup_domain');
  }
  return root;
}

/** Email links use operator configuration. The request's Host never supplies their destination. */
export function signupOrigin() {
  const root = signupRootDomain();
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.hostname === root && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash &&
        (url.protocol === 'https:' || (root === 'localhost' && url.protocol === 'http:'))) return url.origin;
    } catch { /* Use the configured root's canonical origin below. */ }
  }
  return root === 'localhost' ? 'http://localhost:3000' : `https://${root}`;
}

export function isSignupHost(host: string | null) {
  if (!host || !process.env.APP_ROOT_DOMAIN) return false;
  const root = signupRootDomain();
  const hostname = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  return hostname === root || hostname === `www.${root}`;
}
