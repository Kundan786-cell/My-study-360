import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  ExternalLink,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useStudy } from '../../context/StudyContext';
import {
  calculateLecturePlannedMinutes,
  findDuplicateLectures,
  formatMinutes,
} from '../../engine/calculations';
import { parseFiniteNumberInput } from '../../engine/numericValidation';
import type { Lecture, PriorityLevel } from '../../types/study';

export const LecturesView: React.FC = () => {
  const {
    state,
    activePlanner,
    todayStr,
    addLecture,
    bulkImportLectures,
    updateLecture,
    deleteLecture,
  } = useStudy();

  const plannerId = activePlanner.id;
  const subjects = state.subjects.filter((s) => s.plannerId === plannerId);
  const chapters = state.chapters.filter((c) => c.plannerId === plannerId);
  const lectures = state.lectures.filter((l) => l.plannerId === plannerId);

  const subjectsById = Object.fromEntries(subjects.map((s) => [s.id, s]));
  const chaptersById = Object.fromEntries(chapters.map((c) => [c.id, c]));

  const [showAdd, setShowAdd] = useState(false);
  const [showBulk, setShowBulk] = useState(false);

  // Add Lecture state
  const [title, setTitle] = useState('');
  const [subjectId, setSubjectId] = useState(subjects[0]?.id || '');
  const [chapterId, setChapterId] = useState(chapters[0]?.id || '');
  const [teacherName, setTeacherName] = useState('');
  const [url, setUrl] = useState('');
  const [durationInput, setDurationInput] = useState('120');
  const [speedInput, setSpeedInput] = useState('1.5');
  const [notesInput, setNotesInput] = useState('20');
  const [scheduledDate, setScheduledDate] = useState(todayStr);
  const [priority, setPriority] = useState<PriorityLevel>('high');
  const [err, setErr] = useState('');

  // Bulk import state
  const [bulkText, setBulkText] = useState('');
  const [bulkMsg, setBulkMsg] = useState('');
  const [bulkErr, setBulkErr] = useState('');

  // Inline resume minute editing state
  const [resumeDrafts, setResumeDrafts] = useState<Record<string, string>>({});
  const [resumeErrors, setResumeErrors] = useState<Record<string, string>>({});

  const parsedDurationPreview = parseFiniteNumberInput(durationInput, {
    label: 'Duration (min)',
    min: 1,
    max: 1440,
    integer: true,
  });
  const parsedSpeedPreview = parseFiniteNumberInput(speedInput, {
    label: 'Speed (x)',
    min: 0.5,
    max: 4,
  });
  const parsedNotesPreview = parseFiniteNumberInput(notesInput, {
    label: 'Notes (min)',
    min: 0,
    max: 600,
    integer: true,
  });

  const previewDurationVal = parsedDurationPreview.ok ? parsedDurationPreview.value : 0;
  const previewSpeedVal = parsedSpeedPreview.ok ? parsedSpeedPreview.value : 1;
  const previewNotesVal = parsedNotesPreview.ok ? parsedNotesPreview.value : 0;
  const plannedPreview = calculateLecturePlannedMinutes(
    previewDurationVal,
    previewSpeedVal,
    previewNotesVal
  );
  const duplicates = title.trim()
    ? findDuplicateLectures(lectures, { title, chapterId, url })
    : [];

  const handleAddLecture = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !subjectId || !chapterId) {
      setErr('Lecture title, subject, and chapter are required.');
      return;
    }
    const durRes = parseFiniteNumberInput(durationInput, {
      label: 'Duration (min)',
      min: 1,
      max: 1440,
      integer: true,
    });
    if (!durRes.ok) {
      setErr(durRes.error);
      return;
    }
    const speedRes = parseFiniteNumberInput(speedInput, {
      label: 'Speed (x)',
      min: 0.5,
      max: 4,
    });
    if (!speedRes.ok) {
      setErr(speedRes.error);
      return;
    }
    const notesRes = parseFiniteNumberInput(notesInput, {
      label: 'Notes (min)',
      min: 0,
      max: 600,
      integer: true,
    });
    if (!notesRes.ok) {
      setErr(notesRes.error);
      return;
    }

    setErr('');
    addLecture({
      plannerId,
      subjectId,
      chapterId,
      title: title.trim(),
      teacherName: teacherName.trim(),
      url: url.trim(),
      durationMinutes: durRes.value,
      playbackSpeed: speedRes.value,
      notesMinutes: notesRes.value,
      watchedMinutes: 0,
      resumePositionMinutes: 0,
      scheduledDate,
      priority,
      status: 'not_started',
    });
    setTitle('');
    setUrl('');
    setDurationInput('120');
    setSpeedInput('1.5');
    setNotesInput('20');
    setShowAdd(false);
  };

  const handleBulkImport = () => {
    const lines = bulkText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0 || !subjectId || !chapterId) return;

    const items: Array<Omit<Lecture, 'id' | 'userId' | 'createdAt' | 'updatedAt'>> = [];
    let skippedDupes = 0;

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const parts = line.split('|').map((p) => p.trim());
      const lecTitle = parts[0];
      if (!lecTitle) continue;
      if (findDuplicateLectures(lectures, { title: lecTitle, chapterId }).length > 0) {
        skippedDupes++;
        continue;
      }

      const durRes = parts[1]
        ? parseFiniteNumberInput(parts[1], {
            label: `Line ${idx + 1} VideoMin`,
            min: 1,
            max: 1440,
            integer: true,
          })
        : ({ ok: true, value: 90 } as const);
      if (!durRes.ok) {
        setBulkErr(durRes.error);
        setBulkMsg('');
        return;
      }

      const spdRes = parts[2]
        ? parseFiniteNumberInput(parts[2], {
            label: `Line ${idx + 1} Speed`,
            min: 0.5,
            max: 4,
          })
        : ({ ok: true, value: 1.5 } as const);
      if (!spdRes.ok) {
        setBulkErr(spdRes.error);
        setBulkMsg('');
        return;
      }

      const notesRes = parts[3]
        ? parseFiniteNumberInput(parts[3], {
            label: `Line ${idx + 1} NotesMin`,
            min: 0,
            max: 600,
            integer: true,
          })
        : ({ ok: true, value: 15 } as const);
      if (!notesRes.ok) {
        setBulkErr(notesRes.error);
        setBulkMsg('');
        return;
      }

      items.push({
        plannerId,
        subjectId,
        chapterId,
        title: lecTitle,
        teacherName: '',
        url: '',
        durationMinutes: durRes.value,
        playbackSpeed: spdRes.value,
        notesMinutes: notesRes.value,
        watchedMinutes: 0,
        resumePositionMinutes: 0,
        scheduledDate: todayStr,
        priority: 'medium',
        status: 'not_started',
      });
    }

    setBulkErr('');
    const addedCount = bulkImportLectures(items);
    setBulkMsg(`Imported ${addedCount} lectures (${skippedDupes} duplicate entries skipped).`);
    setBulkText('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
            Lectures &amp; Recorded Classes
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Actual planned duration is calculated automatically from video length, playback speed, and notes time.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowBulk((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-medium"
          >
            <Upload className="w-3.5 h-3.5" />
            Bulk Import
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Lecture
          </button>
        </div>
      </div>

      {/* Bulk Import Panel */}
      {showBulk && (
        <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Bulk Import Lectures (One per line: Title | VideoMin | Speed | NotesMin)
          </h3>
          <textarea
            rows={4}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'Rotational Motion L1 | 120 | 1.5 | 20\nRotational Motion L2 | 90 | 1.5 | 15'}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-xs font-mono"
          />
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-xs text-slate-500">
              Target Chapter: {chaptersById[chapterId]?.title || 'Select in Add Lecture form'}
            </span>
            <button
              type="button"
              onClick={handleBulkImport}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Import Lines
            </button>
          </div>
          {bulkErr && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{bulkErr}</p>}
          {bulkMsg && <p className="text-xs text-emerald-600 dark:text-emerald-400">{bulkMsg}</p>}
        </div>
      )}

      {/* Add Lecture Form */}
      {showAdd && (
        <form
          onSubmit={handleAddLecture}
          className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Add Lecture</h3>
            <span className="font-mono text-xs font-semibold text-blue-600 dark:text-blue-400">
              Actual Planned Time: {previewDurationVal}m / {previewSpeedVal}x + {previewNotesVal}m notes ={' '}
              {formatMinutes(plannedPreview)}
            </span>
          </div>

          {err && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{err}</p>}
          {duplicates.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>
                Possible duplicate detected: &ldquo;{duplicates[0].title}&rdquo; already exists in this chapter/URL.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="lec-title" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Lecture Title
              </label>
              <input
                id="lec-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Gauss Law Applications"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="lec-sub" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Subject
              </label>
              <select
                id="lec-sub"
                value={subjectId}
                onChange={(e) => {
                  const sid = e.target.value;
                  setSubjectId(sid);
                  const firstCh = chapters.find((c) => c.subjectId === sid);
                  if (firstCh) setChapterId(firstCh.id);
                }}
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
              <label htmlFor="lec-ch" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Chapter
              </label>
              <select
                id="lec-ch"
                value={chapterId}
                onChange={(e) => setChapterId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                {chapters
                  .filter((c) => c.subjectId === subjectId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div>
              <label htmlFor="lec-dur" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Duration (min)
              </label>
              <input
                id="lec-dur"
                type="number"
                min={1}
                max={1440}
                value={durationInput}
                onChange={(e) => setDurationInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="lec-speed" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Speed (x)
              </label>
              <input
                id="lec-speed"
                type="number"
                min={0.5}
                max={4}
                step={0.25}
                value={speedInput}
                onChange={(e) => setSpeedInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="lec-notes" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Notes (min)
              </label>
              <input
                id="lec-notes"
                type="number"
                min={0}
                max={600}
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="lec-teacher" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Teacher
              </label>
              <input
                id="lec-teacher"
                type="text"
                value={teacherName}
                onChange={(e) => setTeacherName(e.target.value)}
                placeholder="Prof. Name"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="lec-date" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Date
              </label>
              <input
                id="lec-date"
                type="date"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="lec-prio" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Priority
              </label>
              <select
                id="lec-prio"
                value={priority}
                onChange={(e) => setPriority(e.target.value as PriorityLevel)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <input
              type="url"
              aria-label="Lecture URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Optional lecture URL (https://...)"
              className="flex-1 min-w-[220px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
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
                Save Lecture
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Lectures List */}
      <section className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
        {lectures.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No lectures added for {activePlanner.name} yet.
          </div>
        ) : (
          lectures.map((lec) => {
            const sub = subjectsById[lec.subjectId];
            const ch = chaptersById[lec.chapterId];
            const plannedMin = calculateLecturePlannedMinutes(
              lec.durationMinutes,
              lec.playbackSpeed,
              lec.notesMinutes
            );
            const isDone = lec.status === 'completed';

            return (
              <div
                key={lec.id}
                className="p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3
                      className={`text-sm font-semibold truncate ${
                        isDone
                          ? 'line-through text-slate-400 dark:text-slate-500'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {lec.title}
                    </h3>
                    {lec.url && (
                      <a
                        href={lec.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open lecture link for ${lec.title}`}
                        className="text-blue-600 dark:text-blue-400 hover:underline shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {sub?.name || 'Subject'} · {ch?.title || 'Chapter'}
                    {lec.teacherName ? ` · ${lec.teacherName}` : ''} · {lec.scheduledDate} ·{' '}
                    {lec.status.replace('_', ' ')}
                  </p>
                </div>

                <div className="flex items-center gap-3 flex-wrap shrink-0">
                  <div className="text-right font-mono text-xs tabular-nums">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      {formatMinutes(plannedMin)} planned
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {lec.durationMinutes}m @ {lec.playbackSpeed}x + {lec.notesMinutes}m notes
                    </p>
                  </div>

                  <div className="flex flex-col items-end">
                    <div className="flex items-center gap-1.5">
                      <label className="sr-only" htmlFor={`resume-${lec.id}`}>
                        Resume minute
                      </label>
                      <input
                        id={`resume-${lec.id}`}
                        type="number"
                        min={0}
                        max={Math.min(1440, Math.max(0, lec.durationMinutes))}
                        value={
                          resumeDrafts[lec.id] !== undefined
                            ? resumeDrafts[lec.id]
                            : String(lec.resumePositionMinutes)
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          setResumeDrafts((prev) => ({ ...prev, [lec.id]: raw }));
                          const maxResume = Math.min(1440, Math.max(0, lec.durationMinutes));
                          const res = parseFiniteNumberInput(raw, {
                            label: 'Resume minute',
                            min: 0,
                            max: maxResume,
                            integer: true,
                          });
                          if (!res.ok) {
                            setResumeErrors((prev) => ({ ...prev, [lec.id]: res.error }));
                            return;
                          }
                          setResumeErrors((prev) => {
                            if (!(lec.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[lec.id];
                            return next;
                          });
                          updateLecture(lec.id, {
                            resumePositionMinutes: res.value,
                            watchedMinutes: res.value,
                            status:
                              res.value >= lec.durationMinutes
                                ? 'completed'
                                : res.value > 0
                                ? 'in_progress'
                                : 'not_started',
                          });
                        }}
                        onBlur={() => {
                          const draft = resumeDrafts[lec.id];
                          if (draft === undefined) return;
                          const maxResume = Math.min(1440, Math.max(0, lec.durationMinutes));
                          const res = parseFiniteNumberInput(draft, {
                            label: 'Resume minute',
                            min: 0,
                            max: maxResume,
                            integer: true,
                          });
                          setResumeDrafts((prev) => {
                            const next = { ...prev };
                            delete next[lec.id];
                            return next;
                          });
                          if (res.ok) {
                            setResumeErrors((prev) => {
                              if (!(lec.id in prev)) return prev;
                              const next = { ...prev };
                              delete next[lec.id];
                              return next;
                            });
                          }
                        }}
                        title="Resume position (minutes watched)"
                        className="w-16 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-[11px] text-slate-400 font-mono">min</span>
                    </div>
                    {resumeErrors[lec.id] && (
                      <span role="alert" className="text-[11px] text-red-600 dark:text-red-400 mt-0.5">
                        {resumeErrors[lec.id]}
                      </span>
                    )}
                  </div>

                  <input
                    type="date"
                    aria-label={`Move date for ${lec.title}`}
                    value={lec.scheduledDate}
                    onChange={(e) => updateLecture(lec.id, { scheduledDate: e.target.value })}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                  />

                  <button
                    type="button"
                    onClick={() =>
                      updateLecture(lec.id, {
                        status: isDone ? 'not_started' : 'completed',
                        watchedMinutes: isDone ? 0 : lec.durationMinutes,
                        resumePositionMinutes: isDone ? 0 : lec.durationMinutes,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                      isDone
                        ? 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        : 'bg-emerald-600 text-white hover:bg-emerald-700'
                    }`}
                  >
                    {isDone ? <RotateCcw className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                    {isDone ? 'Undo' : 'Complete'}
                  </button>

                  <button
                    type="button"
                    onClick={() => deleteLecture(lec.id)}
                    aria-label={`Delete ${lec.title}`}
                    className="p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
};
