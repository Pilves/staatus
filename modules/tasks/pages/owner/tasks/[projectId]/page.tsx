import { pageRequest } from '@/lib/auth/page-request';
import { getTranslations } from 'next-intl/server';
import { AccessDenied } from '@/components/auth/workspace-entry';
import { LoadError } from '@/components/kit/load-error';
import { assistantEnabled } from '@/lib/assistant/config';
import { pageRead } from '@/lib/http/page-read';
import { ProjectWorkspace } from '@/modules/tasks/components/project-workspace';
import { listAssignees } from '@/modules/tasks/server/assignees';
import { getProjectBoard } from '@/modules/tasks/server/projects';
import { isDay } from '@/modules/tasks/components/week-state';

export async function generateMetadata() {
  const t = await getTranslations('OwnerTasks');
  return { title: t('projectPageTitle') };
}

/**
 * One project (§3d.7): Week, Board and List over its sections, and the Ask dock.
 * The board is read once here; from then on the client keeps it, reconciling
 * with each write's response (`ProjectWorkspace`). "Show completed" is a server
 * read, so the workspace starts afresh when it changes (`key`). The Week plan,
 * a location project's default, also reads its week's shifts (`?week=`, any
 * date of it, business-local; this week without one).
 */
export default async function OwnerTaskProjectPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations('OwnerTasks');
  const request = await pageRequest();
  const { projectId } = await params;
  const query = await searchParams;
  const showCompleted = query.done === '1';

  const [boardRead, peopleRead] = await Promise.allSettled([
    getProjectBoard(request, projectId, { showCompleted }),
    listAssignees(request, projectId),
  ]);
  const read = pageRead(boardRead, { moduleId: 'tasks' });
  if ('denied' in read) return <AccessDenied />;
  if (!('ok' in read)) {
    return (
      <main>
        <h1 className="text-3xl font-medium">{t('title')}</h1>
        <LoadError message={t('loadError')} reload={t('reload')} path={`/owner/tasks/${projectId}`} />
      </main>
    );
  }
  const board = read.ok;
  const view = query.view === 'week' || query.view === 'board' || query.view === 'list' ? query.view
    : board.project.locationId !== null ? 'week' : 'board';
  const week = isDay(query.week) ? query.week : board.today;
  // Who works there each day; a business-wide project has no shifts, and other views read them when Week opens.
  const weekRead = board.project.locationId === null || view !== 'week' ? null
    : await getProjectBoard(request, projectId, { week }).catch(() => ({ error: 'service_unavailable' as const }));
  const shifts = board.project.locationId === null ? [] : weekRead === null ? null : 'error' in weekRead ? [] : weekRead.shifts;
  // Without the people list the dock still adds tasks; `@` simply finds no one.
  const assignees = peopleRead.status === 'fulfilled' && !('error' in peopleRead.value) ? peopleRead.value.assignees : [];

  return (
    <main data-tasks-project className="flex min-h-0 flex-1 flex-col">
      <ProjectWorkspace
        key={showCompleted ? 'done' : 'open'}
        project={board.project}
        sections={board.sections.map(({ id, name, position }) => ({ id, name, position }))}
        tasks={board.sections.flatMap((section) => section.tasks)}
        assignees={assignees}
        today={board.today}
        timeZone={board.timeZone}
        view={view}
        week={week}
        shifts={shifts}
        showCompleted={showCompleted}
        assistantEnabled={assistantEnabled()}
      />
    </main>
  );
}
