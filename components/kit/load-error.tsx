const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

export function LoadError({ message, reload, path }: { message: string; reload: string; path: string }) {
  return (
    <div className="mt-4 space-y-3">
      <p role="alert" className="text-sm leading-6 text-zinc-600 dark:text-zinc-400">{message}</p>
      <a href={path} className={linkClass}>{reload}</a>
    </div>
  );
}
