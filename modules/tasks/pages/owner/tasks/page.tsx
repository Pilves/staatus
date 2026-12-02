import styles from '@/modules/tasks/components/motion.module.css';
import { pageRequest } from '@/lib/auth/page-request';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { WarningCircle } from '@phosphor-icons/react/dist/ssr';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { icon } from '@/components/icon';
import { LoadError } from '@/components/kit/load-error';
import { requirePageAccess } from '@/lib/auth/page-access';
import { pageRead } from '@/lib/http/page-read';
import { listLocations } from '@/lib/people/locations';
import { NewProject } from '@/modules/tasks/components/new-project';
import { listProjects, type ProjectView } from '@/modules/tasks/server/projects';

export async function generateMetadata() {
  const t = await getTranslations('OwnerTasks');
  return { title: t('pageTitle') };
}

const linkClass = 'inline-flex min-h-11 touch-manipulation items-center rounded-md text-sm underline decoration-accent underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent';

/**
 * The projects a person plans (§3d.7): grouped by location, business-wide
 * first, each with its open and overdue counts and today's progress; archived
 * ones behind `?archived=1`; New project in a side panel (`?new=1`).
 */
export default async function OwnerTasksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const t = await getTranslations('OwnerTasks');
  const request = await pageRequest();
  const archived = (await searchParams).archived === '1';

  const [projectsRead, locationsRead, pageAccess] = await Promise.allSettled([
    listProjects(request, { includeArchived: archived }),
    listLocations(request),
    requirePageAccess(['owner', 'location_manager']),
  ]);
  const read = pageRead(projectsRead, { moduleId: 'tasks' });
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) {
    return (
      <main className={styles.surface}>
        <h1 className="text-3xl font-medium">{t('title')}</h1>
        <LoadError message={t('loadError')} reload={t('reload')} path="/owner/tasks" />
      </main>
    );
  }

  const { projects } = read.ok;
  // A manager without locations is refused the location list and creates nothing (§3d.3).
  const locations = locationsRead.status === 'fulfilled' && !('error' in locationsRead.value) ? locationsRead.value.locations : [];
  const owner = pageAccess.status === 'fulfilled' && pageAccess.value?.role === 'owner';
  const places = [
    ...(owner ? [{ id: '', name: t('businessWide') }] : []),
    ...locations.map((l) => ({ id: l.id, name: l.name })),
  ];

  const groups: { key: string; name: string; projects: ProjectView[] }[] = [];
  for (const project of projects) {
    const key = project.locationId ?? '';
    const group = groups.at(-1);
    if (group?.key === key) group.projects.push(project);
    else groups.push({ key, name: project.locationName ?? t('businessWide'), projects: [project] });
  }

  return (
    <main className={styles.surface}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-medium">{t('title')}</h1>
        {places.length > 0 && <NewProject places={places} />}
      </div>

      {projects.length === 0 && !archived ? (
        <section className="mt-12 max-w-prose">
          <p className="text-base leading-7 text-zinc-600 dark:text-zinc-400">{t(places.length > 0 ? 'emptyBody' : 'emptyBodyNoPlaces')}</p>
        </section>
      ) : (
        <div className="mt-8 space-y-10">
          {groups.length === 0 && <p className="text-base text-zinc-600 dark:text-zinc-400">{t('noArchived')}</p>}
          {groups.map((group) => (
            <section key={group.key || 'business'} aria-labelledby={`place-${group.key || 'business'}`}>
              <h2 id={`place-${group.key || 'business'}`} className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{group.name}</h2>
              <ul className="mt-2 divide-y divide-zinc-300 dark:divide-zinc-700">
                {group.projects.map((project) => (
                  <li key={project.id}>
                    <Link
                      href={`/owner/tasks/${project.id}`}
                      className="group flex min-h-14 flex-wrap items-center gap-x-6 gap-y-1 rounded-sm py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span className="min-w-0 flex-1 text-base font-medium [overflow-wrap:anywhere] group-hover:underline group-hover:decoration-accent group-hover:underline-offset-4">
                        {project.name}
                        {project.archivedAt && <span className="ml-2 text-sm font-normal text-zinc-600 dark:text-zinc-400">{t('archived')}</span>}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-4 text-xs text-zinc-600 tabular-nums dark:text-zinc-400">
                        <span>{t('openCount', { count: project.openCount })}</span>
                        {project.overdueCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-300">
                            <WarningCircle size={14} {...icon} />{t('overdueCount', { count: project.overdueCount })}
                          </span>
                        )}
                        {project.todayTotal > 0 && <span>{t('todayProgress', { done: project.todayDone, total: project.todayTotal })}</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <p className="mt-8">
        <Link href={archived ? '/owner/tasks' : '/owner/tasks?archived=1'} className={linkClass}>
          {t(archived ? 'hideArchived' : 'showArchived')}
        </Link>
      </p>
    </main>
  );
}
