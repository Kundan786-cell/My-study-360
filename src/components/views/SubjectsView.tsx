import React, { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import { calculateChapterCompletion } from '../../engine/calculations';
import { parseFiniteNumberInput, VIEW_NUMERIC_BOUNDS } from '../../engine/numericValidation';
import type { PriorityLevel, Subject } from '../../types/study';

const SUBJECT_COLORS = ['#2563EB', '#0D9488', '#D97706', '#4F46E5', '#16A34A', '#DC2626', '#0284C7'];

export const SubjectsView: React.FC = () => {
  const { state, activePlanner, addSubject, updateSubject, deleteSubject } = useStudy();
  const plannerId = activePlanner.id;

  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const exams = state.examProfiles.filter((e) => e.plannerId === plannerId);

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Subject | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Science');
  const [priority, setPriority] = useState<PriorityLevel>('high');
  const [targetDate, setTargetDate] = useState('');
  const [estimatedHoursInput, setEstimatedHoursInput] = useState('40');
  const [color, setColor] = useState('#2563EB');
  const [notes, setNotes] = useState('');
  const [selectedExams, setSelectedExams] = useState<string[]>([]);
  const [err, setErr] = useState('');

  const openNew = () => {
    setEditing(null);
    setName('');
    setCategory('Science');
    setPriority('high');
    setTargetDate('');
    setEstimatedHoursInput('40');
    setColor(SUBJECT_COLORS[subjects.length % SUBJECT_COLORS.length]);
    setNotes('');
    setSelectedExams(exams[0] ? [exams[0].id] : []);
    setErr('');
    setShowForm(true);
  };

  const openEdit = (sub: Subject) => {
    setEditing(sub);
    setName(sub.name);
    setCategory(sub.category);
    setPriority(sub.priority);
    setTargetDate(sub.targetCompletionDate);
    setEstimatedHoursInput(String(sub.estimatedHours));
    setColor(sub.color);
    setNotes(sub.notes);
    setSelectedExams(sub.examProfileIds);
    setErr('');
    setShowForm(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErr('Subject name is required.');
      return;
    }
    const hoursRes = parseFiniteNumberInput(
      estimatedHoursInput,
      VIEW_NUMERIC_BOUNDS.subjectEstimatedHours
    );
    if (!hoursRes.ok) {
      setErr(hoursRes.error);
      return;
    }
    setErr('');
    if (editing) {
      updateSubject(editing.id, {
        name: name.trim(),
        category: category.trim() || 'Custom',
        priority,
        targetCompletionDate: targetDate,
        estimatedHours: hoursRes.value,
        color,
        notes: notes.trim(),
        examProfileIds: selectedExams,
      });
    } else {
      addSubject({
        plannerId,
        name: name.trim(),
        category: category.trim() || 'Custom',
        examProfileIds: selectedExams,
        priority,
        targetCompletionDate: targetDate,
        estimatedHours: hoursRes.value,
        color,
        notes: notes.trim(),
      });
    }
    setShowForm(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Subjects — {activePlanner.name}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Configure standard or custom subjects, priorities, target completion dates, and notes.
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Subject
        </button>
      </div>

      {showForm && (
        <form
          noValidate
          onSubmit={handleSave}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            {editing ? `Edit ${editing.name}` : 'Add Subject'}
          </h3>
          {err && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{err}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label htmlFor="sub-name" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject Name
              </label>
              <input
                id="sub-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Organic Chemistry"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="sub-cat" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Category
              </label>
              <input
                id="sub-cat"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Science / Language / Custom"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="sub-prio" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Priority
              </label>
              <select
                id="sub-prio"
                value={priority}
                onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
            <div>
              <label htmlFor="sub-date" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Target Completion Date
              </label>
              <input
                id="sub-date"
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="sub-hours" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Estimated Hours
              </label>
              <input
                id="sub-hours"
                type="number"
                min={VIEW_NUMERIC_BOUNDS.subjectEstimatedHours.min}
                max={VIEW_NUMERIC_BOUNDS.subjectEstimatedHours.max}
                step="any"
                value={estimatedHoursInput}
                onChange={(e) => {
                  setEstimatedHoursInput(e.target.value);
                  if (err) setErr('');
                }}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div>
              <label htmlFor="sub-notes" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject Notes
              </label>
              <input
                id="sub-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Key resources, textbooks, or weak topics"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Link Exam Profiles &amp; Color
              </span>
              <div className="flex items-center gap-3 flex-wrap">
                {exams.map((ex) => (
                  <label key={ex.id} className="inline-flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedExams.includes(ex.id)}
                      onChange={(e) =>
                        setSelectedExams((prev) =>
                          e.target.checked ? [...prev, ex.id] : prev.filter((id) => id !== ex.id)
                        )
                      }
                    />
                    {ex.name}
                  </label>
                ))}
                <div className="flex items-center gap-1.5 ml-auto">
                  {SUBJECT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Select color ${c}`}
                      onClick={() => setColor(c)}
                      className={`w-5 h-5 rounded-full border-2 ${
                        color === c ? 'border-slate-900 dark:border-white' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              {editing ? 'Update Subject' : 'Create Subject'}
            </button>
          </div>
        </form>
      )}

      {subjects.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
          No subjects in this planner yet. Add a subject or import a syllabus in Chapters.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {subjects.map((sub) => {
            const subChapters = state.chapters.filter((c) => c.subjectId === sub.id);
            const pct =
              subChapters.length > 0
                ? Math.round(
                    subChapters.reduce(
                      (s, c) => s + calculateChapterCompletion(c, state.profile.chapterWeights),
                      0
                    ) / subChapters.length
                  )
                : 0;
            const linkedExamNames = exams
              .filter((ex) => sub.examProfileIds.includes(ex.id))
              .map((ex) => ex.name)
              .join(', ');

            return (
              <div
                key={sub.id}
                className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-3 h-3 rounded-sm shrink-0"
                        style={{ backgroundColor: sub.color || '#2563EB' }}
                      />
                      <h3 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                        {sub.name}
                      </h3>
                    </div>
                    <span className="font-mono text-xs tabular-nums font-semibold text-slate-700 dark:text-slate-300">
                      {pct}%
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {sub.category} · {sub.priority} priority · {sub.estimatedHours}h est.
                    {sub.targetCompletionDate ? ` · Due ${sub.targetCompletionDate}` : ''}
                  </p>
                  {linkedExamNames && (
                    <p className="text-xs text-blue-600 dark:text-blue-400 truncate">
                      Linked: {linkedExamNames}
                    </p>
                  )}
                  {sub.notes && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">{sub.notes}</p>
                  )}
                </div>

                <div className="space-y-3 pt-2">
                  <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${pct}%`, backgroundColor: sub.color || '#2563EB' }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-mono tabular-nums">{subChapters.length} {subChapters.length === 1 ? 'chapter' : 'chapters'}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(sub)}
                        aria-label={`Edit ${sub.name}`}
                        className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSubject(sub.id)}
                        aria-label={`Delete ${sub.name}`}
                        className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/30 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
