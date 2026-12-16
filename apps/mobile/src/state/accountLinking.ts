// Pure account credential-linking helpers. Kept free of React Native/Expo imports for unit tests.

export type LocalLinkingState = {
  localStudyIdsWithToken: readonly string[];
  hasLocalPoolCredential: boolean;
};

export type AccountLinkingSummary = {
  linkedStudyIds: readonly string[];
  poolLinked: boolean;
};

/**
 * True when this device holds at least one participation token or volunteer pool credential
 * that is not yet attached to `account`.
 */
export function hasUnlinkedLocalCredentials(
  local: LocalLinkingState,
  account: AccountLinkingSummary,
): boolean {
  const linkedStudyIds = new Set(account.linkedStudyIds);
  if (local.localStudyIdsWithToken.some((studyId) => !linkedStudyIds.has(studyId))) {
    return true;
  }
  return local.hasLocalPoolCredential && !account.poolLinked;
}
