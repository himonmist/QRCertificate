import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { parseJsonBody, unauthorized, notFound } from '@/lib/apiHelpers';
import { getAdminContext } from '@/lib/adminContext';
import { parseRowsFromFile, validateRows, partitionBulkImportRows } from '@/lib/bulkImport';
import { bulkDeleteParticipantsInputSchema } from '@/lib/validation';
import { logAudit } from '@/lib/audit';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  const program = await prisma.trainingProgram.findUnique({ where: { id: params.id } });
  if (!program) return notFound('Program not found');

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data with a "file" field' }, { status: 400 });
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing "file" field (.csv or .xlsx)' }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: 'File too large. Maximum size is 5MB.' }, { status: 400 });
  }

  let rawRows: Record<string, string>[];
  try {
    rawRows = await parseRowsFromFile(file);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }

  const report = validateRows(rawRows);
  const dryRun = request.nextUrl.searchParams.get('dryRun') === 'true';

  const existingParticipants = await prisma.participant.findMany({
    where: { programId: params.id },
    select: { email: true, fullName: true },
  });
  const { toInsert, skippedDuplicates } = partitionBulkImportRows(report.validRows, existingParticipants);

  if (dryRun) {
    return NextResponse.json({
      totalRows: report.totalRows,
      wouldImport: toInsert.length,
      wouldSkipDuplicates: skippedDuplicates,
      errors: report.errors,
    });
  }

  const created = await prisma.$transaction(
    toInsert.map((row) =>
      prisma.participant.create({
        data: {
          programId: params.id,
          fullName: row.fullName,
          designation: row.designation,
          organization: row.organization,
          email: row.email ?? null,
          phone: row.phone,
        },
      })
    )
  );

  await logAudit({
    adminId: admin.adminId,
    action: 'bulk_import_participants',
    entity: 'program',
    entityId: params.id,
    details: { imported: created.length, skippedDuplicates, errorCount: report.errors.length },
  });

  return NextResponse.json({
    totalRows: report.totalRows,
    imported: created.length,
    skippedDuplicates,
    errors: report.errors,
  });
}

/**
 * Bulk-deletes participants (e.g. duplicates left behind by a re-run bulk
 * import) in one request/transaction instead of one DELETE per row. Mirrors
 * the single-participant DELETE route's cascade: any certificates already
 * issued to these participants, and their scan history, are deleted too —
 * there's no certificate left to belong to once the participant is gone.
 * IDs that don't actually belong to this program are silently ignored
 * rather than erroring, so a stale client-side selection can't be used to
 * reach into another program.
 */
export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  const program = await prisma.trainingProgram.findUnique({ where: { id: params.id } });
  if (!program) return notFound('Program not found');

  const parsed = await parseJsonBody(request, bulkDeleteParticipantsInputSchema);
  if (!parsed.success) return parsed.response;

  const participants = await prisma.participant.findMany({
    where: { id: { in: parsed.data.participantIds }, programId: params.id },
    select: { id: true },
  });
  const participantIds = participants.map((p) => p.id);

  if (participantIds.length === 0) {
    return NextResponse.json({ deleted: 0, deletedCertificateCount: 0 });
  }

  const certificates = await prisma.certificate.findMany({
    where: { participantId: { in: participantIds } },
    select: { id: true },
  });
  const certificateIds = certificates.map((c) => c.id);

  await prisma.$transaction([
    prisma.verificationLog.deleteMany({ where: { certificateId: { in: certificateIds } } }),
    prisma.certificate.deleteMany({ where: { id: { in: certificateIds } } }),
    prisma.participant.deleteMany({ where: { id: { in: participantIds } } }),
  ]);

  await logAudit({
    adminId: admin.adminId,
    action: 'bulk_delete_participants',
    entity: 'program',
    entityId: params.id,
    details: { deleted: participantIds.length, deletedCertificateCount: certificateIds.length },
  });

  return NextResponse.json({ deleted: participantIds.length, deletedCertificateCount: certificateIds.length });
}
