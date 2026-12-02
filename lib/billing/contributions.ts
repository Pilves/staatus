export const contributionEuros = [5, 10, 25] as const;
// "Other amount" accepts whole euros in this range. The floor keeps Stripe fees
// a small share and offers no cheap card-testing charge; the cap catches typos.
export const customEuros = { min: 5, max: 1000 } as const;
