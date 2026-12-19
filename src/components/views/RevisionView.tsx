import React, { useState } from 'react';
import { Check, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';

export const RevisionView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    addRevisionRecord,
    completeRevisionRecord,
    generateChapterRevisions,
    deleteRevisionRecord,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const revisions = state.revisionRecords
    .filter((r) => r.plannerId === plannerId)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));
  const chaptersById = Object.fromEntries(chapters.map((c) => [c.id, c]));

  const [selectedChapterForAuto, setSelectedChapterForAuto] = useState(chapters[0]?.id || '');
  const [autoMsg, setAutoMsg] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [topicTitle, setTopicTitle] = useState('');
  const [subjectId, setSubjectId] = useState(subjects[0]?.id || '');
  const [chapterId, setChapterId] = useState(chapters[0]?.id || '');
  const [dueDate, setDueDate] = useState(todayStr);

  const pendingList = revisions.filter((r) => r.status !== 'completed');
  const completedList = revisions.filter((r) => r.status === 'completed');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Revision Manager
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Configured spaced intervals: {state.profile.revisionIntervals.join('d, ')}d after completion. Customize intervals in Settings.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Revision Task
        </button>
      </div>

      {/* Auto-generate 5-cycle spaced repetition for a chapter */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex-1">
          <label htmlFor="auto-rev-ch" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
            Generate Recommended Revision Cycles for Chapter
          </label>
          <select
            id="auto-rev-ch"
            value={selectedChapterForAuto}
            onChange={(e) => setSelectedChapterForAuto(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
          >
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {subjectsById[c.subjectId]?.name} · {c.title}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col items-end gap-1 pt-4 sm:pt-0">
          <button
            type="button"
            onClick={() => {
              if (!selectedChapterForAuto || !chaptersById[selectedChapterForAuto]) return;
              const count = generateChapterRevisions(selectedChapterForAuto, todayStr, plannerId);
              setAutoMsg(
                count > 0
                  ? `Scheduled ${count} spaced revision cycles.`
                  : 'Revision cycles already exist for this chapter.'
              );
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Schedule Cycles
          </button>
          {autoMsg && <span className="text-xs text-emerald-600 dark:text-emerald-400">{autoMsg}</span>}
        </div>
      </div>

      {showAdd && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <div className="lg:col-span-2">
            <label htmlFor="rev-topic" className="block text-xs font-medium mb-1">
              Topic / Revision Focus
            </label>
            <input
              id="rev-topic"
              type="text"
              value={topicTitle}
              onChange={(e) => setTopicTitle(e.target.value)}
              placeholder="e.g., Kirchhoff Rules Formula Sheet"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="rev-ch" className="block text-xs font-medium mb-1">
              Chapter
            </label>
            <select
              id="rev-ch"
              value={chapterId}
              onChange={(e) => {
                setChapterId(e.target.value);
                const ch = chaptersById[e.target.value];
                if (ch) setSubjectId(ch.subjectId);
              }}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rev-date" className="block text-xs font-medium mb-1">
              Due Date
            </label>
            <input
              id="rev-date"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              if (!topicTitle.trim() || !chapterId) return;
              addRevisionRecord({
                plannerId,
                subjectId: chaptersById[chapterId]?.subjectId || subjectId,
                chapterId,
                topicTitle: topicTitle.trim(),
                cycleNumber: 1,
                intervalDays: 1,
                dueDate,
                status: dueDate < todayStr ? 'overdue' : 'pending',
              });
              setTopicTitle('');
              setShowAdd(false);
            }}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            Save Revision
          </button>
        </div>
      )}

      {/* Pending & Completed Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Pending Revisions ({pendingList.length})
          </h3>
          {pendingList.length === 0 ? (
            <p className="text-sm text-slate-500">All revisions are up to date.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {pendingList.map((rev) => {
                const isOverdue = rev.dueDate < todayStr;
                return (
                  <div key={rev.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {rev.topicTitle || chaptersById[rev.chapterId]?.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {subjectsById[rev.subjectId]?.name} · Cycle {rev.cycleNumber} ({rev.intervalDays}d) ·{' '}
                        <span className={isOverdue ? 'text-red-600 dark:text-red-400 font-medium' : ''}>
                          Due {rev.dueDate}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => completeRevisionRecord(rev.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Done
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteRevisionRecord(rev.id)}
                        aria-label={`Delete revision ${rev.topicTitle}`}
                        className="p-1.5 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Completed Revision History ({completedList.length})
          </h3>
          {completedList.length === 0 ? (
            <p className="text-sm text-slate-500">No completed revisions logged yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {completedList.map((rev) => (
                <div key={rev.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate">
                      {rev.topicTitle || chaptersById[rev.chapterId]?.title}
                    </p>
                    <p className="text-xs text-slate-500">
                      {subjectsById[rev.subjectId]?.name} · Cycle {rev.cycleNumber} · Completed {rev.completedDate}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => completeRevisionRecord(rev.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Undo
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
