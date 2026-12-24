export interface AsyncScopeSnapshot {
  clinicId: string;
  doctorId: string;
  epoch: number;
}

export interface AsyncRequestTicket extends AsyncScopeSnapshot {
  channel: string;
  seq: number;
}

export interface ScopedAsyncCoordinator {
  getScope: () => AsyncScopeSnapshot;
  setScope: (clinicId: string, doctorId: string) => AsyncScopeSnapshot;
  dispose: () => void;
  begin: (channel: string) => AsyncRequestTicket;
  isCurrent: (ticket: AsyncRequestTicket) => boolean;
  isScopeCurrent: (scope: AsyncScopeSnapshot) => boolean;
}

/**
 * Tracks active tenant/doctor scope and monotonic per-channel request sequences
 * so delayed or post-unmount responses never overwrite newer UI state.
 */
export function createScopedAsyncCoordinator(
  initialClinicId: string,
  initialDoctorId: string
): ScopedAsyncCoordinator {
  let clinicId = initialClinicId;
  let doctorId = initialDoctorId;
  let epoch = 0;
  let disposed = false;
  const channelSeqs = new Map<string, number>();

  const getScope = (): AsyncScopeSnapshot => ({
    clinicId,
    doctorId,
    epoch,
  });

  const setScope = (
    nextClinicId: string,
    nextDoctorId: string
  ): AsyncScopeSnapshot => {
    disposed = false;
    if (nextClinicId !== clinicId || nextDoctorId !== doctorId) {
      clinicId = nextClinicId;
      doctorId = nextDoctorId;
      epoch += 1;
    }
    return getScope();
  };

  const dispose = () => {
    disposed = true;
    epoch += 1;
  };

  const begin = (channel: string): AsyncRequestTicket => {
    const seq = (channelSeqs.get(channel) ?? 0) + 1;
    channelSeqs.set(channel, seq);
    return {
      clinicId,
      doctorId,
      epoch,
      channel,
      seq,
    };
  };

  const isScopeCurrent = (scope: AsyncScopeSnapshot): boolean =>
    !disposed &&
    scope.epoch === epoch &&
    scope.clinicId === clinicId &&
    scope.doctorId === doctorId;

  const isCurrent = (ticket: AsyncRequestTicket): boolean =>
    isScopeCurrent(ticket) && channelSeqs.get(ticket.channel) === ticket.seq;

  return {
    getScope,
    setScope,
    dispose,
    begin,
    isCurrent,
    isScopeCurrent,
  };
}
