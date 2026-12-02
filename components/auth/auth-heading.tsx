/** The auth page heading. Its own module so the client auth form can swap it for an invalid link's. */
export function AuthHeading({ title, description }: { title: string; description?: string }) {
  return (
    <>
      <h1 className="text-3xl font-medium text-balance">{title}</h1>
      {description && <p className="mt-3 mb-8 text-base leading-6 text-zinc-600 dark:text-zinc-400">{description}</p>}
    </>
  );
}
