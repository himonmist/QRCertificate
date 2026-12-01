import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { parseJsonBody, unauthorized } from '@/lib/apiHelpers';
import { getAdminContext } from '@/lib/adminContext';
import { CERTIFICATE_STATUSES } from '@/lib/constants';
import { deleteCertificates } from '@/lib/certificateService';
import { bulkDeleteCertificatesInputSchema } from '@/lib/validation';
import { logAudit } from '@/lib/audit';

export async function GET(request: NextRequest) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  const { searchParams } = request.nextUrl;
  const programId = searchParams.get('program_id') ?? undefined;
  const statusParam = searchParams.get('status') ?? undefined;
  const q = searchParams.get('q')?.trim();

  const status = statusParam && (CERTIFICATE_STATUSES as readonly string[]).includes(statusParam)
    ? statusParam
    : undefined;

  const certificates = await prisma.certificate.findMany({
    where: {
      ...(programId ? { programId } : {}),
      ...(status ? { status } : {}),
      ...(q
        ? {
            OR: [
              { certificateUid: { contains: q } },
              { participant: { fullName: { contains: q } } },
            ],
          }
        : {}),
    },
    include: { participant: true, program: { select: { id: true, title: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  return NextResponse.json({ certificates });
}

/** Bulk-deletes certificates selected via checkboxes in the admin UI. */
export async function DELETE(request: NextRequest) {
  const admin = getAdminContext(request);
  if (!admin) return unauthorized();

  const parsed = await parseJsonBody(request, bulkDeleteCertificatesInputSchema);
  if (!parsed.success) return parsed.response;

  const { deleted, failed } = await deleteCertificates(parsed.data.certificateUids);

  await logAudit({
    adminId: admin.adminId,
    action: 'bulk_delete_certificates',
    entity: 'certificate',
    details: { deleted: deleted.length, failed: failed.length, certificateUids: deleted },
  });

  return NextResponse.json({ deleted, failed });
}
