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
 * True when this device holds at least one study participation token not yet attached to
 * `account`. The pool credential is deliberately not counted: the "Ligar os estudos deste
 * telemóvel" action only exists to attach studies, and an unlinked pool profile must not show
 * it once every study is already linked.
 */
export function hasUnlinkedLocalCredentials(
  local: LocalLinkingState,
  account: AccountLinkingSummary,
): boolean {
  const linkedStudyIds = new Set(account.linkedStudyIds);
  return local.localStudyIdsWithToken.some(
    (studyId) => !linkedStudyIds.has(studyId),
  );
}
