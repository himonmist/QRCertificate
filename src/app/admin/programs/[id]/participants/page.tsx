'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';

interface Participant {
  id: string;
  fullName: string;
  designation: string | null;
  organization: string | null;
  email: string | null;
  status: 'registered' | 'certificate_generated';
  certificates: { certificateUid: string; status: string }[];
}

interface Trainer {
  id: string;
  name: string;
  status: string;
}

interface Template {
  id: string;
  name: string;
}

interface ProgramDetail {
  id: string;
  title: string;
  category: string;
  organizedBy: string;
  issuedBy: string;
  startDate: string;
  endDate: string;
  location: string | null;
  templateId: string | null;
  logoUrl: string | null;
  organizerLogoUrl: string | null;
  trainers: { role: string; trainer: Trainer }[];
}

const CATEGORIES = ['workshop', 'course', 'seminar', 'certification'];

interface ProgramForm {
  title: string;
  category: string;
  organizedBy: string;
  issuedBy: string;
  startDate: string;
  endDate: string;
  location: string;
}

function toProgramForm(program: ProgramDetail): ProgramForm {
  return {
    title: program.title,
    category: program.category,
    organizedBy: program.organizedBy,
    issuedBy: program.issuedBy,
    startDate: program.startDate.slice(0, 10),
    endDate: program.endDate.slice(0, 10),
    location: program.location ?? '',
  };
}

export default function ProgramParticipantsPage() {
  const params = useParams<{ id: string }>();
  const programId = params.id;

  const [program, setProgram] = useState<ProgramDetail | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showBulkForm, setShowBulkForm] = useState(false);

  const [singleForm, setSingleForm] = useState({ fullName: '', designation: '', email: '' });
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkPreview, setBulkPreview] = useState<{ wouldImport: number; wouldSkipDuplicates: number; errors: { row: number; message: string }[] } | null>(null);
  const [bulkResult, setBulkResult] = useState<{ imported: number; skippedDuplicates: number; errors: { row: number; message: string }[] } | null>(null);
  const [selectedTrainerId, setSelectedTrainerId] = useState('');
  const [trainerRole, setTrainerRole] = useState<'chief_trainer' | 'trainer'>('trainer');
  const [prefix, setPrefix] = useState('MNC');
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [organizerLogoUploading, setOrganizerLogoUploading] = useState(false);
  const [organizerLogoError, setOrganizerLogoError] = useState<string | null>(null);
  const [editingProgram, setEditingProgram] = useState(false);
  const [programForm, setProgramForm] = useState<ProgramForm | null>(null);
  const [programError, setProgramError] = useState<string | null>(null);
  const [savingProgram, setSavingProgram] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Participant | null>(null);
  const [deletingParticipant, setDeletingParticipant] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<Set<string>>(new Set());
  const [bulkDeleteConfirming, setBulkDeleteConfirming] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  async function loadAll() {
    const [programRes, participantsRes, trainersRes, templatesRes] = await Promise.all([
      fetch(`/api/programs/${programId}`),
      fetch(`/api/programs/${programId}/participants`),
      fetch('/api/trainers'),
      fetch('/api/templates'),
    ]);
    if (programRes.ok) setProgram((await programRes.json()).program);
    if (participantsRes.ok) setParticipants((await participantsRes.json()).participants);
    if (trainersRes.ok) setTrainers((await trainersRes.json()).trainers);
    if (templatesRes.ok) setTemplates((await templatesRes.json()).templates);
  }

  useEffect(() => {
    if (programId) loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);

  async function handleAddParticipant(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const res = await fetch(`/api/programs/${programId}/participants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(singleForm),
    });
    if (!res.ok) {
      setError((await res.json()).error);
      return;
    }
    setSingleForm({ fullName: '', designation: '', email: '' });
    setShowAddForm(false);
    loadAll();
  }

  async function handleDeleteParticipant() {
    if (!deleteTarget) return;
    setError(null);
    setDeletingParticipant(true);
    try {
      const res = await fetch(`/api/participants/${deleteTarget.id}`, { method: 'DELETE' });
      if (!res.ok) {
        setError((await res.json()).error);
        return;
      }
      setDeleteTarget(null);
      loadAll();
    } finally {
      setDeletingParticipant(false);
    }
  }

  async function handleRegenerateCertificate(p: Participant) {
    const current = p.certificates.find((c) => c.status !== 'superseded');
    if (!current) return;
    setError(null);
    setNotice(null);
    setRegeneratingId(p.id);
    try {
      const res = await fetch(`/api/certificates/${current.certificateUid}/reissue`, { method: 'POST' });
      if (!res.ok) {
        setError((await res.json()).error);
        return;
      }
      const { certificate } = await res.json();
      setNotice(`Regenerated ${p.fullName}'s certificate as ${certificate.certificateUid}.`);
      loadAll();
    } finally {
      setRegeneratingId(null);
    }
  }

  async function handleBulkPreview() {
    // Guards against the exact bug that caused duplicate participants in
    // production: a slow request plus an impatient second click used to
    // fire two concurrent imports. Both Preview and Confirm now share one
    // in-flight flag and disable themselves while a request is running.
    if (!bulkFile || bulkSubmitting) return;
    setBulkSubmitting(true);
    try {
      const form = new FormData();
      form.set('file', bulkFile);
      const res = await fetch(`/api/programs/${programId}/participants/bulk?dryRun=true`, { method: 'POST', body: form });
      if (res.ok) setBulkPreview(await res.json());
    } finally {
      setBulkSubmitting(false);
    }
  }

  async function handleBulkConfirm() {
    if (!bulkFile || bulkSubmitting) return;
    setBulkSubmitting(true);
    try {
      const form = new FormData();
      form.set('file', bulkFile);
      const res = await fetch(`/api/programs/${programId}/participants/bulk`, { method: 'POST', body: form });
      if (res.ok) {
        const json = await res.json();
        setBulkResult({ imported: json.imported, skippedDuplicates: json.skippedDuplicates, errors: json.errors });
        setNotice(`Imported ${json.imported}, skipped ${json.skippedDuplicates} duplicates, ${json.errors.length} errors.`);
        setBulkFile(null);
        setBulkPreview(null);
        loadAll();
      }
    } finally {
      setBulkSubmitting(false);
    }
  }

  function toggleParticipantSelected(id: string) {
    setSelectedParticipantIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllParticipants() {
    setSelectedParticipantIds((prev) =>
      prev.size === participants.length ? new Set() : new Set(participants.map((p) => p.id))
    );
  }

  async function handleBulkDeleteParticipants() {
    if (selectedParticipantIds.size === 0) return;
    setError(null);
    setBulkDeleting(true);
    try {
      const res = await fetch(`/api/programs/${programId}/participants/bulk`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ participantIds: Array.from(selectedParticipantIds) }),
      });
      if (!res.ok) {
        setError((await res.json()).error);
        return;
      }
      const json = await res.json();
      setNotice(
        `Deleted ${json.deleted} participant(s)` +
          (json.deletedCertificateCount > 0 ? ` and ${json.deletedCertificateCount} certificate(s) issued to them.` : '.')
      );
      setSelectedParticipantIds(new Set());
      setBulkDeleteConfirming(false);
      loadAll();
    } finally {
      setBulkDeleting(false);
    }
  }

  async function handleExportExcel() {
    // Loaded on demand rather than imported at the top of the file — xlsx
    // is a large library, and every other admin page here loads it for
    // nothing if it's bundled into this page's initial JS.
    const XLSX = await import('xlsx');
    const header = ['Full Name', 'Designation', 'Organization', 'Email', 'Status'];
    const rows = participants.map((p) => [
      p.fullName,
      p.designation ?? '',
      p.organization ?? '',
      p.email ?? '',
      p.status === 'certificate_generated' ? 'Certificate issued' : 'Registered',
    ]);
    const worksheet = XLSX.utils.aoa_to_sheet([header, ...rows]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Participants');
    const filenamePart = (program?.title ?? 'participants').replace(/[\\/:*?"<>|]/g, '').trim();
    XLSX.writeFile(workbook, `${filenamePart}-participants.xlsx`);
  }

  async function handleAssignTrainer(event: FormEvent) {
    event.preventDefault();
    if (!selectedTrainerId) return;
    const res = await fetch(`/api/programs/${programId}/trainers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trainerId: selectedTrainerId, role: trainerRole }),
    });
    if (!res.ok) {
      setError((await res.json()).error);
      return;
    }
    loadAll();
  }

  async function handleTemplateChange(templateId: string) {
    await fetch(`/api/programs/${programId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId }),
    });
    loadAll();
  }

  function startEditProgram() {
    if (!program) return;
    setProgramForm(toProgramForm(program));
    setProgramError(null);
    setEditingProgram(true);
  }

  async function handleSaveProgram(event: FormEvent) {
    event.preventDefault();
    if (!programForm) return;
    setProgramError(null);
    setSavingProgram(true);
    try {
      const res = await fetch(`/api/programs/${programId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(programForm),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setProgramError(body.error ?? JSON.stringify(body.details ?? 'Failed to save changes'));
        return;
      }
      setEditingProgram(false);
      await loadAll();
    } finally {
      setSavingProgram(false);
    }
  }

  async function handleLogoUpload(file: File) {
    setLogoError(null);
    setLogoUploading(true);
    try {
      const form = new FormData();
      form.set('file', file);
      const uploadRes = await fetch('/api/uploads/logos', { method: 'POST', body: form });
      if (!uploadRes.ok) {
        setLogoError((await uploadRes.json().catch(() => ({}))).error ?? 'Upload failed');
        return;
      }
      const { url } = await uploadRes.json();
      const putRes = await fetch(`/api/programs/${programId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ logoUrl: url }),
      });
      if (!putRes.ok) {
        setLogoError((await putRes.json().catch(() => ({}))).error ?? 'Failed to save logo');
        return;
      }
      loadAll();
    } finally {
      setLogoUploading(false);
    }
  }

  async function handleLogoRemove() {
    setLogoError(null);
    await fetch(`/api/programs/${programId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ logoUrl: null }),
    });
    loadAll();
  }

  async function handleOrganizerLogoUpload(file: File) {
    setOrganizerLogoError(null);
    setOrganizerLogoUploading(true);
    try {
      const form = new FormData();
      form.set('file', file);
      const uploadRes = await fetch('/api/uploads/logos', { method: 'POST', body: form });
      if (!uploadRes.ok) {
        setOrganizerLogoError((await uploadRes.json().catch(() => ({}))).error ?? 'Upload failed');
        return;
      }
      const { url } = await uploadRes.json();
      const putRes = await fetch(`/api/programs/${programId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ organizerLogoUrl: url }),
      });
      if (!putRes.ok) {
        setOrganizerLogoError((await putRes.json().catch(() => ({}))).error ?? 'Failed to save logo');
        return;
      }
      loadAll();
    } finally {
      setOrganizerLogoUploading(false);
    }
  }

  async function handleOrganizerLogoRemove() {
    setOrganizerLogoError(null);
    await fetch(`/api/programs/${programId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ organizerLogoUrl: null }),
    });
    loadAll();
  }

  async function handleGenerate() {
    setError(null);
    setNotice(null);
    setGenerating(true);
    try {
      const res = await fetch(`/api/programs/${programId}/certificates/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefix }),
      });
      if (!res.ok) {
        setError((await res.json()).error);
        return;
      }
      const json = await res.json();
      setNotice(`Generated ${json.generated} certificate(s), skipped ${json.skipped} already-issued.`);
      loadAll();
    } finally {
      setGenerating(false);
    }
  }

  if (!program) return <p className="text-muted">Loading…</p>;

  const pendingCount = participants.filter((p) => p.certificates.length === 0).length;
  const hasAnyIssued = participants.some((p) => p.certificates.length > 0);
  const generateLabel = generating
    ? 'Generating…'
    : hasAnyIssued && pendingCount === 0
      ? 'Regenerate'
      : `Generate ${pendingCount} certificate${pendingCount === 1 ? '' : 's'}`;

  return (
    <div>
      <Link href="/admin/programs" className="btn btn-ghost" style={{ paddingInline: 0, marginBottom: 'var(--space-2)' }}>
        ← All programs
      </Link>

      {editingProgram && programForm ? (
        <form onSubmit={handleSaveProgram} className="card elev-sm mb-6">
          <div className="field">
            <label>Program title</label>
            <input
              value={programForm.title}
              onChange={(e) => setProgramForm({ ...programForm, title: e.target.value })}
              required
              className="input"
            />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="field">
              <label>Category</label>
              <select
                value={programForm.category}
                onChange={(e) => setProgramForm({ ...programForm, category: e.target.value })}
                className="input"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Organized by</label>
              <input
                value={programForm.organizedBy}
                onChange={(e) => setProgramForm({ ...programForm, organizedBy: e.target.value })}
                required
                className="input"
              />
            </div>
            <div className="field">
              <label>Issued by</label>
              <input
                value={programForm.issuedBy}
                onChange={(e) => setProgramForm({ ...programForm, issuedBy: e.target.value })}
                required
                className="input"
              />
            </div>
            <div className="field">
              <label>Start date</label>
              <input
                type="date"
                value={programForm.startDate}
                onChange={(e) => setProgramForm({ ...programForm, startDate: e.target.value })}
                required
                className="input"
              />
            </div>
            <div className="field">
              <label>End date</label>
              <input
                type="date"
                value={programForm.endDate}
                onChange={(e) => setProgramForm({ ...programForm, endDate: e.target.value })}
                required
                className="input"
              />
            </div>
            <div className="field">
              <label>Location</label>
              <input
                value={programForm.location}
                onChange={(e) => setProgramForm({ ...programForm, location: e.target.value })}
                className="input"
              />
            </div>
          </div>
          {programError && <p style={{ color: 'var(--color-accent-700)', fontSize: 13 }}>{programError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setEditingProgram(false)} disabled={savingProgram}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingProgram}>
              {savingProgram ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      ) : (
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h1 style={{ marginBottom: 2 }}>{program.title}</h1>
            <p className="text-muted" style={{ fontSize: 13 }}>
              Organized by {program.organizedBy} · {program.startDate.slice(0, 10)} → {program.endDate.slice(0, 10)}
              {program.location ? ` · ${program.location}` : ''}
            </p>
          </div>
          <button className="btn btn-secondary" onClick={startEditProgram} style={{ flexShrink: 0 }}>
            Edit
          </button>
        </div>
      )}

      {error && <p className="mb-4" style={{ color: 'var(--color-accent-700)', fontSize: 13 }}>{error}</p>}
      {notice && <p className="mb-4" style={{ color: 'var(--color-accent-800)', fontSize: 13 }}>{notice}</p>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_280px]">
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h5 style={{ margin: 0 }}>Participants</h5>
            <div className="flex gap-2">
              {selectedParticipantIds.size > 0 && (
                <button
                  className="btn btn-ghost"
                  style={{ color: 'var(--color-accent-700)' }}
                  onClick={() => setBulkDeleteConfirming(true)}
                >
                  Delete selected ({selectedParticipantIds.size})
                </button>
              )}
              <button className="btn btn-ghost" onClick={handleExportExcel} disabled={participants.length === 0}>
                Export Excel
              </button>
              <button className="btn btn-secondary" onClick={() => setShowAddForm((v) => !v)}>
                {showAddForm ? 'Cancel' : '+ Add participant'}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setShowBulkForm((v) => !v);
                  setBulkFile(null);
                  setBulkPreview(null);
                  setBulkResult(null);
                }}
              >
                {showBulkForm ? 'Cancel' : 'Bulk upload'}
              </button>
            </div>
          </div>

          {showAddForm && (
            <form onSubmit={handleAddParticipant} className="card elev-sm mb-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="field">
                  <label>Full name</label>
                  <input
                    value={singleForm.fullName}
                    onChange={(e) => setSingleForm({ ...singleForm, fullName: e.target.value })}
                    required
                    className="input"
                  />
                </div>
                <div className="field">
                  <label>Designation</label>
                  <input
                    value={singleForm.designation}
                    onChange={(e) => setSingleForm({ ...singleForm, designation: e.target.value })}
                    className="input"
                  />
                </div>
                <div className="field">
                  <label>Email</label>
                  <input
                    type="email"
                    value={singleForm.email}
                    onChange={(e) => setSingleForm({ ...singleForm, email: e.target.value })}
                    className="input"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-secondary" onClick={() => setShowAddForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Add participant
                </button>
              </div>
            </form>
          )}

          {showBulkForm && (
            <div className="card elev-sm mb-4">
              <p style={{ fontSize: 13, marginBottom: 4 }}>
                Columns (first row, exact spelling): <strong>Full Name, Designation, Organization, Email, Phone</strong>
              </p>
              <ul className="text-muted" style={{ fontSize: 12, marginTop: 0, paddingLeft: 18 }}>
                <li>Full Name is required; everything else is optional.</li>
                <li>
                  Leave Email blank if a participant doesn&rsquo;t have one &mdash; don&rsquo;t reuse the same email
                  for multiple people, since each email must be unique within a program.
                </li>
              </ul>
              <div className="flex gap-2 mb-3">
                <a href="/samples/participants-sample.csv" download className="btn btn-ghost">
                  Download sample CSV
                </a>
                <a href="/samples/participants-sample.xlsx" download className="btn btn-ghost">
                  Download sample Excel
                </a>
              </div>
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={(e) => {
                  setBulkFile(e.target.files?.[0] ?? null);
                  setBulkPreview(null);
                  setBulkResult(null);
                }}
              />
              <div className="flex gap-2">
                <button onClick={handleBulkPreview} disabled={!bulkFile || bulkSubmitting} className="btn btn-secondary">
                  {bulkSubmitting ? 'Working…' : 'Preview'}
                </button>
                <button onClick={handleBulkConfirm} disabled={!bulkFile || bulkSubmitting} className="btn btn-primary">
                  {bulkSubmitting ? 'Importing…' : 'Confirm import'}
                </button>
              </div>
              {bulkPreview && (
                <div style={{ fontSize: 13 }}>
                  <p className="text-muted">
                    Would import {bulkPreview.wouldImport}, skip {bulkPreview.wouldSkipDuplicates} duplicates,{' '}
                    {bulkPreview.errors.length} row error(s).
                  </p>
                  <BulkRowErrors errors={bulkPreview.errors} />
                </div>
              )}
              {bulkResult && (
                <div style={{ fontSize: 13 }}>
                  <p className="text-muted">
                    Imported {bulkResult.imported}, skipped {bulkResult.skippedDuplicates} duplicates,{' '}
                    {bulkResult.errors.length} row error(s).
                  </p>
                  <BulkRowErrors errors={bulkResult.errors} />
                </div>
              )}
            </div>
          )}

          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 28 }}>
                  <input
                    type="checkbox"
                    checked={participants.length > 0 && selectedParticipantIds.size === participants.length}
                    onChange={toggleSelectAllParticipants}
                    aria-label="Select all participants"
                  />
                </th>
                <th>Name</th>
                <th>Designation</th>
                <th>Organization</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {participants.map((p) => (
                <tr key={p.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedParticipantIds.has(p.id)}
                      onChange={() => toggleParticipantSelected(p.id)}
                      aria-label={`Select ${p.fullName}`}
                    />
                  </td>
                  <td style={{ fontWeight: 600 }}>{p.fullName}</td>
                  <td>{p.designation ?? '—'}</td>
                  <td>{p.organization ?? '—'}</td>
                  <td>
                    <span className={`tag ${p.certificates.length > 0 ? 'tag-accent' : 'tag-neutral'}`}>
                      {p.status === 'certificate_generated' ? 'Certificate issued' : 'Registered'}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button
                      onClick={() => setDeleteTarget(p)}
                      className="btn btn-ghost"
                      style={{ color: 'var(--color-accent-700)' }}
                    >
                      Delete
                    </button>
                    {p.certificates.some((c) => c.status !== 'superseded') && (
                      <button
                        onClick={() => handleRegenerateCertificate(p)}
                        disabled={regeneratingId === p.id}
                        className="btn btn-ghost"
                      >
                        {regeneratingId === p.id ? 'Regenerating…' : 'Regenerate'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {participants.length === 0 && (
                <tr>
                  <td colSpan={6} className="text-muted">
                    No participants yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col gap-4">
          <div className="card elev-sm">
            <div className="card-title">Trainers</div>
            <div className="flex flex-wrap gap-2">
              {program.trainers.map((pt) => (
                <span key={pt.trainer.id} className="tag tag-neutral">
                  {pt.trainer.name} ({pt.role === 'chief_trainer' ? 'Chief' : 'Trainer'})
                </span>
              ))}
              {program.trainers.length === 0 && <span className="text-muted" style={{ fontSize: 12 }}>None assigned yet.</span>}
            </div>
            <form onSubmit={handleAssignTrainer} className="flex flex-col gap-2">
              <select value={selectedTrainerId} onChange={(e) => setSelectedTrainerId(e.target.value)} className="input">
                <option value="">Select trainer…</option>
                {trainers.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.status !== 'active'}>
                    {t.name} {t.status !== 'active' ? '(inactive)' : ''}
                  </option>
                ))}
              </select>
              <select value={trainerRole} onChange={(e) => setTrainerRole(e.target.value as 'chief_trainer' | 'trainer')} className="input">
                <option value="trainer">Trainer</option>
                <option value="chief_trainer">Chief Trainer</option>
              </select>
              <button type="submit" className="btn btn-secondary btn-block" style={{ justifyContent: 'center' }}>
                Assign
              </button>
            </form>
          </div>

          <div className="card elev-sm">
            <div className="card-title">Template</div>
            <select
              value={program.templateId ?? ''}
              onChange={(e) => handleTemplateChange(e.target.value)}
              className="input"
            >
              <option value="">Default layout</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <Link href="/admin/templates" className="btn btn-ghost" style={{ paddingInline: 0 }}>
              Change template →
            </Link>
          </div>

          <div className="card elev-sm">
            <div className="card-title">Certificate logo</div>
            <p className="card-body" style={{ fontSize: 12 }}>
              Optional. Shown next to &ldquo;Issued by&rdquo; on the certificate. Left off the
              certificate entirely if none is uploaded.
            </p>
            {program.logoUrl && (
              <div className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={program.logoUrl} alt="Certificate logo" style={{ height: 28 }} />
                <button className="btn btn-ghost" onClick={handleLogoRemove}>
                  Remove
                </button>
              </div>
            )}
            <label className="btn btn-secondary" style={{ cursor: 'pointer', alignSelf: 'flex-start' }}>
              {logoUploading ? 'Uploading…' : program.logoUrl ? 'Replace logo' : 'Upload logo'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                disabled={logoUploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleLogoUpload(file);
                  e.target.value = '';
                }}
              />
            </label>
            {logoError && <p style={{ color: 'var(--color-accent-700)', fontSize: 12 }}>{logoError}</p>}
          </div>

          <div className="card elev-sm">
            <div className="card-title">Organizer logo</div>
            <p className="card-body" style={{ fontSize: 12 }}>
              Optional, independent of the certificate logo above. Only shown in the bottom-left
              corner on templates using the &ldquo;Logo bottom-left, signature centered&rdquo;
              design — no effect on any other template.
            </p>
            {program.organizerLogoUrl && (
              <div className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={program.organizerLogoUrl} alt="Organizer logo" style={{ height: 28 }} />
                <button className="btn btn-ghost" onClick={handleOrganizerLogoRemove}>
                  Remove
                </button>
              </div>
            )}
            <label className="btn btn-secondary" style={{ cursor: 'pointer', alignSelf: 'flex-start' }}>
              {organizerLogoUploading ? 'Uploading…' : program.organizerLogoUrl ? 'Replace logo' : 'Upload logo'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                disabled={organizerLogoUploading}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleOrganizerLogoUpload(file);
                  e.target.value = '';
                }}
              />
            </label>
            {organizerLogoError && (
              <p style={{ color: 'var(--color-accent-700)', fontSize: 12 }}>{organizerLogoError}</p>
            )}
          </div>

          <div className="card elev-md">
            <div className="card-title">Generate certificates</div>
            <p className="card-body">
              {pendingCount} participant{pendingCount === 1 ? '' : 's'} without a certificate.
            </p>
            <div className="field">
              <label>Certificate ID prefix</label>
              <input value={prefix} onChange={(e) => setPrefix(e.target.value)} className="input" />
            </div>
            <button
              onClick={handleGenerate}
              disabled={generating || participants.length === 0}
              className="btn btn-primary btn-block"
              style={{ justifyContent: 'center' }}
            >
              {generateLabel}
            </button>
          </div>
        </div>
      </div>

      {deleteTarget && (
        <div className="dialog-backdrop" onClick={() => setDeleteTarget(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-title">Delete participant</div>
            <p className="dialog-body">
              This removes <strong>{deleteTarget.fullName}</strong> from this program. This cannot
              be undone.{' '}
              {deleteTarget.certificates.length > 0
                ? 'This also permanently deletes their issued certificate(s) and scan history — their verify page(s) will show "not found" afterward.'
                : 'No certificate has been issued to them yet, so nothing else is affected.'}
            </p>
            <div className="dialog-actions">
              <button
                className="btn btn-secondary"
                onClick={() => setDeleteTarget(null)}
                disabled={deletingParticipant}
              >
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleDeleteParticipant} disabled={deletingParticipant}>
                {deletingParticipant ? 'Deleting…' : 'Delete participant'}
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkDeleteConfirming && (
        <div className="dialog-backdrop" onClick={() => !bulkDeleting && setBulkDeleteConfirming(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-title">Delete {selectedParticipantIds.size} participant(s)</div>
            <p className="dialog-body">
              This removes the selected participant(s) from this program. This cannot be undone.
              Any certificates already issued to them (and their scan history) are permanently
              deleted too — their verify page(s) will show &ldquo;not found&rdquo; afterward.
            </p>
            <div className="dialog-actions">
              <button
                className="btn btn-secondary"
                onClick={() => setBulkDeleteConfirming(false)}
                disabled={bulkDeleting}
              >
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleBulkDeleteParticipants} disabled={bulkDeleting}>
                {bulkDeleting ? 'Deleting…' : 'Delete selected'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BulkRowErrors({ errors }: { errors: { row: number; message: string }[] }) {
  if (errors.length === 0) return null;
  return (
    <ul
      style={{
        margin: '4px 0 0',
        paddingLeft: 18,
        maxHeight: 160,
        overflowY: 'auto',
        color: 'var(--color-accent-700)',
      }}
    >
      {errors.map((e, i) => (
        <li key={i}>
          Row {e.row}: {e.message}
        </li>
      ))}
    </ul>
  );
}
