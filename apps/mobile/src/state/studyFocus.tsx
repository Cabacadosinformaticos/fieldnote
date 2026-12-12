// React context tracking which study is selected on the Today tab, plus a non-React bridge
// so notification tap handlers can switch focus before Today mounts.

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';

type StudyFocusValue = {
  focusedStudyId: string | null;
  focusStudy: (studyId: string) => void;
};

const StudyFocusContext = createContext<StudyFocusValue | null>(null);

// Module-level reference to the mounted provider's setter for non-React callers.
let applyStudyFocus: ((studyId: string) => void) | null = null;

/** For code outside React: a notification makes the study it belongs to the current one. */
export function focusStudyOutsideReact(studyId: string): void {
  applyStudyFocus?.(studyId);
}

/**
 * Which study the Today tab shows. It lives above the tabs so that pushing Today from the
 * studies tab keeps the chosen study even when the tabs layout mounts again.
 */
export function StudyFocusProvider({ children }: PropsWithChildren) {
  const [focusedStudyId, setFocusedStudyId] = useState<string | null>(null);
  // Keep focusStudy stable so the layout effect registers once and consumers don't re-render.
  const focusStudy = useCallback((studyId: string) => {
    setFocusedStudyId(studyId);
  }, []);
  // A layout effect runs before the effect in Today that lets a pending notification open.
  useLayoutEffect(() => {
    applyStudyFocus = focusStudy;
    return () => {
      // Clear on unmount so stale setters aren't invoked if the root tree tears down.
      applyStudyFocus = null;
    };
  }, [focusStudy]);
  const value = useMemo(
    () => ({ focusedStudyId, focusStudy }),
    [focusStudy, focusedStudyId],
  );

  return (
    <StudyFocusContext.Provider value={value}>
      {children}
    </StudyFocusContext.Provider>
  );
}

// Reads the focused study context; fails loudly if used outside <StudyFocusProvider>.
export function useStudyFocus(): StudyFocusValue {
  const value = useContext(StudyFocusContext);
  if (!value) {
    throw new Error('useStudyFocus must be used inside a StudyFocusProvider');
  }
  return value;
}
