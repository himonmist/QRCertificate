import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as createTrainer } from '@/app/api/trainers/route';
import { POST as createProgram } from '@/app/api/programs/route';
import { POST as assignTrainer } from '@/app/api/programs/[id]/trainers/route';
import {
  GET as listParticipants,
  POST as createParticipant,
} from '@/app/api/programs/[id]/participants/route';
import {
  POST as bulkImportParticipants,
  DELETE as bulkDeleteParticipants,
} from '@/app/api/programs/[id]/participants/bulk/route';
import { POST as generateCertificates } from '@/app/api/programs/[id]/certificates/generate/route';
import { GET as listCertificates, DELETE as bulkDeleteCertificates } from '@/app/api/certificates/route';
import { prisma } from '@/lib/db';
import { hashPassword } from '@/lib/auth';

let ADMIN_HEADERS: Record<string, string>;

beforeAll(async () => {
  const admin = await prisma.admin.create({
    data: {
      name: 'Bulk Mgmt Test Admin',
      email: `bulk-mgmt-admin-${Date.now()}@example.com`,
      passwordHash: await hashPassword('irrelevant-password-1'),
      role: 'admin',
    },
  });
  ADMIN_HEADERS = { 'x-admin-id': admin.id, 'x-admin-role': 'admin' };
});

afterAll(async () => {
  await prisma.$disconnect();
});

function jsonRequest(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json', ...ADMIN_HEADERS },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function setupProgram(title: string) {
  const trainerRes = await createTrainer(
    jsonRequest('http://localhost:3000/api/trainers', 'POST', {
      name: 'Dr. Bulk Mgmt',
      email: `bulk-mgmt-trainer-${Date.now()}-${Math.random()}@example.com`,
    })
  );
  const { trainer } = await trainerRes.json();

  const programRes = await createProgram(
    jsonRequest('http://localhost:3000/api/programs', 'POST', {
      title,
      category: 'workshop',
      organizedBy: 'MN Corporation',
      issuedBy: 'MN Corporation',
      startDate: '2026-06-01',
      endDate: '2026-06-02',
    })
  );
  const { program } = await programRes.json();

  await assignTrainer(
    jsonRequest(`http://localhost:3000/api/programs/${program.id}/trainers`, 'POST', {
      trainerId: trainer.id,
      role: 'chief_trainer',
    }),
    { params: { id: program.id } }
  );

  return program as { id: string; title: string };
}

async function uploadBulkCsv(programId: string, csv: string) {
  const file = new File([csv], 'participants.csv', { type: 'text/csv' });
  const form = new FormData();
  form.set('file', file);
  const request = new NextRequest(`http://localhost:3000/api/programs/${programId}/participants/bulk`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: form,
  });
  const res = await bulkImportParticipants(request, { params: { id: programId } });
  return { res, json: await res.json() };
}

describe('Bulk participant import — duplicate prevention', () => {
  it('re-uploading the exact same no-email file a second time imports nothing new (the production bug)', async () => {
    const program = await setupProgram('AI-Enabled Generic Pharmaceutical R&D Workshop Test');
    const csv = [
      'Full Name,Designation,Organization,Email,Phone',
      'John Smith,,,,',
      'Jane Roe,,,,',
      'Amit Hasan,,,,',
    ].join('\n');

    const first = await uploadBulkCsv(program.id, csv);
    expect(first.res.status).toBe(200);
    expect(first.json.imported).toBe(3);
    expect(first.json.skippedDuplicates).toBe(0);

    // Simulates a double-click on "Confirm import", or re-uploading the
    // same file again not realizing it already succeeded.
    const second = await uploadBulkCsv(program.id, csv);
    expect(second.res.status).toBe(200);
    expect(second.json.imported).toBe(0);
    expect(second.json.skippedDuplicates).toBe(3);

    const listRes = await listParticipants(
      new NextRequest(`http://localhost:3000/api/programs/${program.id}/participants`, { headers: ADMIN_HEADERS }),
      { params: { id: program.id } }
    );
    const { participants } = await listRes.json();
    expect(participants).toHaveLength(3);
  });

  it('still imports a genuinely new no-email row alongside skipped duplicates on a re-upload', async () => {
    const program = await setupProgram('Dedup Mixed Batch Test');
    const firstCsv = ['Full Name,Designation,Organization,Email,Phone', 'Existing Person,,,,'].join('\n');
    await uploadBulkCsv(program.id, firstCsv);

    const secondCsv = [
      'Full Name,Designation,Organization,Email,Phone',
      'Existing Person,,,,',
      'Brand New Person,,,,',
    ].join('\n');
    const { res, json } = await uploadBulkCsv(program.id, secondCsv);
    expect(res.status).toBe(200);
    expect(json.imported).toBe(1);
    expect(json.skippedDuplicates).toBe(1);
  });
});

describe('Bulk participant delete', () => {
  it('deletes selected participants and cascades their certificates', async () => {
    const program = await setupProgram('Bulk Delete Participants Test');
    const p1 = await (
      await createParticipant(
        jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Delete Me One' }),
        { params: { id: program.id } }
      )
    ).json();
    const p2 = await (
      await createParticipant(
        jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Delete Me Two' }),
        { params: { id: program.id } }
      )
    ).json();
    const keep = await (
      await createParticipant(
        jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Keep Me' }),
        { params: { id: program.id } }
      )
    ).json();

    await generateCertificates(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/generate`, 'POST', { prefix: 'MNC' }),
      { params: { id: program.id } }
    );

    const res = await bulkDeleteParticipants(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants/bulk`, 'DELETE', {
        participantIds: [p1.participant.id, p2.participant.id],
      }),
      { params: { id: program.id } }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toBe(2);
    expect(json.deletedCertificateCount).toBe(2);

    const listRes = await listParticipants(
      new NextRequest(`http://localhost:3000/api/programs/${program.id}/participants`, { headers: ADMIN_HEADERS }),
      { params: { id: program.id } }
    );
    const { participants } = await listRes.json();
    expect(participants).toHaveLength(1);
    expect(participants[0].id).toBe(keep.participant.id);
  });

  it('ignores participant IDs that belong to a different program', async () => {
    const programA = await setupProgram('Bulk Delete Scope Test A');
    const programB = await setupProgram('Bulk Delete Scope Test B');
    const otherProgramParticipant = await (
      await createParticipant(
        jsonRequest(`http://localhost:3000/api/programs/${programB.id}/participants`, 'POST', { fullName: 'In Program B' }),
        { params: { id: programB.id } }
      )
    ).json();

    const res = await bulkDeleteParticipants(
      jsonRequest(`http://localhost:3000/api/programs/${programA.id}/participants/bulk`, 'DELETE', {
        participantIds: [otherProgramParticipant.participant.id],
      }),
      { params: { id: programA.id } }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toBe(0);

    const stillThere = await prisma.participant.findUnique({ where: { id: otherProgramParticipant.participant.id } });
    expect(stillThere).not.toBeNull();
  });

  it('rejects an empty selection', async () => {
    const program = await setupProgram('Bulk Delete Empty Test');
    const res = await bulkDeleteParticipants(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants/bulk`, 'DELETE', { participantIds: [] }),
      { params: { id: program.id } }
    );
    expect(res.status).toBe(400);
  });
});

describe('Bulk certificate delete', () => {
  it('deletes multiple selected certificates in one request', async () => {
    const program = await setupProgram('Bulk Delete Certificates Test');
    await createParticipant(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Cert One' }),
      { params: { id: program.id } }
    );
    await createParticipant(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Cert Two' }),
      { params: { id: program.id } }
    );
    const genRes = await generateCertificates(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/generate`, 'POST', { prefix: 'MNC' }),
      { params: { id: program.id } }
    );
    const { results } = await genRes.json();
    const uids = results.map((r: { certificateUid: string }) => r.certificateUid);

    const res = await bulkDeleteCertificates(
      jsonRequest('http://localhost:3000/api/certificates', 'DELETE', { certificateUids: uids })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toEqual(expect.arrayContaining(uids));
    expect(json.failed).toHaveLength(0);

    const listRes = await listCertificates(
      new NextRequest(`http://localhost:3000/api/certificates?program_id=${program.id}`, { headers: ADMIN_HEADERS })
    );
    const { certificates } = await listRes.json();
    expect(certificates).toHaveLength(0);
  });

  it('reports a not-found certificate uid as failed without blocking the others', async () => {
    const program = await setupProgram('Bulk Delete Certificates Partial Test');
    await createParticipant(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/participants`, 'POST', { fullName: 'Cert Only' }),
      { params: { id: program.id } }
    );
    const genRes = await generateCertificates(
      jsonRequest(`http://localhost:3000/api/programs/${program.id}/certificates/generate`, 'POST', { prefix: 'MNC' }),
      { params: { id: program.id } }
    );
    const { results } = await genRes.json();
    const realUid = results[0].certificateUid;

    const res = await bulkDeleteCertificates(
      jsonRequest('http://localhost:3000/api/certificates', 'DELETE', {
        certificateUids: [realUid, 'MNC-2026-NOPE-999999'],
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deleted).toEqual([realUid]);
    expect(json.failed).toHaveLength(1);
    expect(json.failed[0].certificateUid).toBe('MNC-2026-NOPE-999999');
  });

  it('requires admin auth', async () => {
    const res = await bulkDeleteCertificates(
      new NextRequest('http://localhost:3000/api/certificates', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ certificateUids: ['whatever'] }),
      })
    );
    expect(res.status).toBe(401);
  });
});
