import React, { useState } from 'react';
import { BookPlus, CheckSquare, Plus, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { PREDEFINED_SYLLABI } from '../../data/seedData';
import { calculateChapterCompletion } from '../../engine/calculations';
import { parseFiniteNumberInput, VIEW_NUMERIC_BOUNDS } from '../../engine/numericValidation';
import type { ChapterStatus, DifficultyLevel, PriorityLevel } from '../../types/study';

export const ChaptersView: React.FC = () => {
  const {
    state,
    activePlanner,
    addChapter,
    updateChapter,
    deleteChapter,
    importSyllabusTemplate,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));

  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [selectedTpl, setSelectedTpl] = useState(PREDEFINED_SYLLABI[0].id);
  const [importFeedback, setImportFeedback] = useState('');

  // Add Chapter State
  const [chTitle, setChTitle] = useState('');
  const [chSubjectId, setChSubjectId] = useState(subjects[0]?.id || '');
  const [chDifficulty, setChDifficulty] = useState<DifficultyLevel>('medium');
  const [chPriority, setChPriority] = useState<PriorityLevel>('high');
  const [chHoursInput, setChHoursInput] = useState('10');
  const [chPrereq, setChPrereq] = useState('');
  const [chSubtopicsRaw, setChSubtopicsRaw] = useState('');
  const [chErr, setChErr] = useState('');

  const visibleChapters = chapters.filter(
    (c) => subjectFilter === 'all' || c.subjectId === subjectFilter
  );

  const handleAddChapter = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chTitle.trim() || !chSubjectId) {
      setChErr('Chapter title and subject are required.');
      return;
    }
    const hoursRes = parseFiniteNumberInput(chHoursInput, VIEW_NUMERIC_BOUNDS.chapterEstimatedHours);
    if (!hoursRes.ok) {
      setChErr(hoursRes.error);
      return;
    }
    setChErr('');
    const subtopics = chSubtopicsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((t, idx) => ({ id: `st_${Date.now()}_${idx}`, title: t, completed: false }));

    addChapter({
      plannerId,
      subjectId: chSubjectId,
      title: chTitle.trim(),
      status: 'not_started',
      difficulty: chDifficulty,
      priority: chPriority,
      estimatedHours: hoursRes.value,
      prerequisiteIds: chPrereq ? [chPrereq] : [],
      subtopics,
      progress: { lectures: 0, notes: 0, practice: 0, pyq: 0, revision: 0 },
      applicableComponents: { lectures: true, notes: true, practice: true, pyq: true, revision: true },
    });
    setChTitle('');
    setChHoursInput('10');
    setChSubtopicsRaw('');
    setShowAdd(false);
  };

  const w = state.profile.chapterWeights;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Chapters &amp; Syllabus Tracker
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Weighted completion (Lectures {w.lectures}% · Notes {w.notes}% · Practice {w.practice}% · PYQ {w.pyq}% · Revision {w.revision}%). Non-applicable activities are excluded automatically.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowImport((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium"
          >
            <BookPlus className="w-3.5 h-3.5" />
            Import Syllabus
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Chapter
          </button>
        </div>
      </div>

      {/* Import Predefined Syllabus Panel */}
      {showImport && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Import Predefined Syllabus Template
          </h3>
          <div className="flex flex-col sm:flex-row gap-3">
            <select
              aria-label="Select syllabus template"
              value={selectedTpl}
              onChange={(e) => setSelectedTpl(e.target.value)}
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            >
              {PREDEFINED_SYLLABI.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                const res = importSyllabusTemplate(selectedTpl, plannerId);
                setImportFeedback(
                  `Imported ${res.subjectsAdded} new subject(s) and ${res.chaptersAdded} chapter(s).`
                );
              }}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Import into {activePlanner.name}
            </button>
          </div>
          {importFeedback && (
            <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{importFeedback}</p>
          )}
        </div>
      )}

      {/* Add Chapter Form */}
      {showAdd && (
        <form
          noValidate
          onSubmit={handleAddChapter}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Add New Chapter</h3>
          {chErr && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{chErr}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2">
              <label htmlFor="ch-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Chapter Title
              </label>
              <input
                id="ch-title"
                type="text"
                value={chTitle}
                onChange={(e) => setChTitle(e.target.value)}
                placeholder="e.g., Rotational Dynamics"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="ch-sub" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject
              </label>
              <select
                id="ch-sub"
                value={chSubjectId}
                onChange={(e) => setChSubjectId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ch-diff" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Difficulty
              </label>
              <select
                id="ch-diff"
                value={chDifficulty}
                onChange={(e) => setChDifficulty(e.target.value as DifficultyLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </div>
            <div>
              <label htmlFor="ch-hours" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Est. Hours
              </label>
              <input
                id="ch-hours"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.chapterEstimatedHours.min}
                max={VIEW_NUMERIC_BOUNDS.chapterEstimatedHours.max}
                step="any"
                value={chHoursInput}
                onChange={(e) => {
                  setChHoursInput(e.target.value);
                  if (chErr) setChErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label htmlFor="ch-prio" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Priority
              </label>
              <select
                id="ch-prio"
                value={chPriority}
                onChange={(e) => setChPriority(e.target.value as PriorityLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
            <div>
              <label htmlFor="ch-prereq" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Prerequisite Chapter
              </label>
              <select
                id="ch-prereq"
                value={chPrereq}
                onChange={(e) => setChPrereq(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="">None</option>
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ch-subtopics" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subtopics (comma-separated)
              </label>
              <input
                id="ch-subtopics"
                type="text"
                value={chSubtopicsRaw}
                onChange={(e) => setChSubtopicsRaw(e.target.value)}
                placeholder="Torque, Moment of Inertia, Rolling"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Save Chapter
            </button>
          </div>
        </form>
      )}

      {/* Subject Filter Tabs */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          onClick={() => setSubjectFilter('all')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
            subjectFilter === 'all'
              ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
              : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          All ({chapters.length})
        </button>
        {subjects.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSubjectFilter(s.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              subjectFilter === s.id
                ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
          >
            {s.name}
          </button>
        ))}
      </div>

      {/* Chapters List */}
      <div className="space-y-4">
        {visibleChapters.map((ch) => {
          const sub = subjectsById[ch.subjectId];
          const overallPct = calculateChapterCompletion(ch, w);
          const compKeys: Array<{ key: keyof typeof ch.progress; label: string }> = [
            { key: 'lectures', label: 'Lectures' },
            { key: 'notes', label: 'Notes' },
            { key: 'practice', label: 'Practice/DPP' },
            { key: 'pyq', label: 'PYQs' },
            { key: 'revision', label: 'Revision' },
          ];

          return (
            <div
              key={ch.id}
              className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {ch.title}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {sub?.name || 'Subject'} · {ch.difficulty} · {ch.priority} priority · {ch.estimatedHours}h est.
                  </p>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <span className="font-mono text-sm font-bold tabular-nums text-blue-600 dark:text-blue-400">
                    {overallPct}% complete
                  </span>
                  <select
                    aria-label={`Status for ${ch.title}`}
                    value={ch.status}
                    onChange={(e) => updateChapter(ch.id, { status: e.target.value as ChapterStatus })}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium"
                  >
                    <option value="not_started">Not Started</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                    <option value="needs_revision">Needs Revision</option>
                    <option value="on_hold">On Hold</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => deleteChapter(ch.id)}
                    aria-label={`Delete ${ch.title}`}
                    className="p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* 5 Component Sliders with Applicable Checkboxes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                {compKeys.map(({ key, label }) => {
                  const applicable = ch.applicableComponents[key] !== false;
                  const val = ch.progress[key] ?? 0;
                  return (
                    <div key={key} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={applicable}
                            onChange={(e) =>
                              updateChapter(ch.id, {
                                applicableComponents: {
                                  ...ch.applicableComponents,
                                  [key]: e.target.checked,
                                },
                              })
                            }
                          />
                          {label}
                        </label>
                        <span className="font-mono tabular-nums text-slate-500">
                          {applicable ? `${val}%` : 'N/A'}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={`${label} progress for ${ch.title}`}
                        min={0}
                        max={100}
                        step={5}
                        disabled={!applicable}
                        value={val}
                        onChange={(e) =>
                          updateChapter(ch.id, {
                            progress: { ...ch.progress, [key]: Number(e.target.value) },
                          })
                        }
                        className="w-full accent-blue-600 disabled:opacity-40"
                      />
                    </div>
                  );
                })}
              </div>

              {/* Subtopics */}
              {ch.subtopics.length > 0 && (
                <div className="flex flex-wrap gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {ch.subtopics.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() =>
                        updateChapter(ch.id, {
                          subtopics: ch.subtopics.map((item) =>
                            item.id === st.id ? { ...item, completed: !item.completed } : item
                          ),
                        })
                      }
                      className={`inline-flex items-center gap-1.5 text-xs ${
                        st.completed
                          ? 'line-through text-slate-400 dark:text-slate-500'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <CheckSquare
                        className={`w-3.5 h-3.5 ${
                          st.completed ? 'text-emerald-600' : 'text-slate-400'
                        }`}
                      />
                      {st.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
