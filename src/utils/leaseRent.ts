export interface LeaseRenewalLike {
  status?: string | null;
  proposedRent?: any;
  effectiveDate?: Date | string | null;
}

export interface LeaseWithRenewalsLike {
  rentAmount?: any;
  renewals?: LeaseRenewalLike[] | null;
}

/**
 * Returns the effective monthly rent for a lease as of `asOfDate`.
 * Base `lease.rentAmount` stays active until an ACCEPTED renewal's `effectiveDate` is reached.
 */
export function getEffectiveLeaseRent(
  lease: LeaseWithRenewalsLike | null | undefined,
  asOfDate: Date = new Date()
): number {
  if (!lease) return 0;
  let effectiveRent = Number(lease.rentAmount || 0);

  if (Array.isArray(lease.renewals) && lease.renewals.length > 0) {
    const asOfMs = asOfDate.getTime();
    const applicable = lease.renewals
      .filter((r) => r.status === 'ACCEPTED' && r.effectiveDate != null)
      .map((r) => ({
        effectiveMs: new Date(r.effectiveDate as Date | string).getTime(),
        rent: Number(r.proposedRent || 0),
      }))
      .filter((r) => !Number.isNaN(r.effectiveMs) && r.effectiveMs <= asOfMs)
      .sort((a, b) => a.effectiveMs - b.effectiveMs);

    if (applicable.length > 0) {
      effectiveRent = applicable[applicable.length - 1].rent;
    }
  }

  return effectiveRent;
}

/**
 * Returns the next upcoming ACCEPTED renewal whose `effectiveDate` is still in the future.
 */
export function getUpcomingLeaseRenewal(
  lease: LeaseWithRenewalsLike | null | undefined,
  asOfDate: Date = new Date()
): { proposedRent: number; effectiveDate: string } | null {
  if (!lease || !Array.isArray(lease.renewals) || lease.renewals.length === 0) {
    return null;
  }
  const asOfMs = asOfDate.getTime();
  const upcoming = lease.renewals
    .filter((r) => r.status === 'ACCEPTED' && r.effectiveDate != null)
    .map((r) => ({
      effectiveDateObj: new Date(r.effectiveDate as Date | string),
      rent: Number(r.proposedRent || 0),
    }))
    .filter((r) => !Number.isNaN(r.effectiveDateObj.getTime()) && r.effectiveDateObj.getTime() > asOfMs)
    .sort((a, b) => a.effectiveDateObj.getTime() - b.effectiveDateObj.getTime());

  if (upcoming.length === 0) return null;
  return {
    proposedRent: upcoming[0].rent,
    effectiveDate: upcoming[0].effectiveDateObj.toISOString(),
  };
}

