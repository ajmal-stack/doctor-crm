"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Modal } from "antd";
import {
  getPrimaryUnsavedPrompt,
  removeUnsavedGuard,
  shouldInterceptPrimaryLinkClick,
  type UnsavedGuardEntry,
  upsertUnsavedGuard,
} from "@/lib/navigation/unsaved-guard";

interface PendingNavigationRequest {
  title: string;
  message: string;
  proceed: () => void;
}

interface UnsavedNavigationContextValue {
  hasUnsavedChanges: boolean;
  registerGuard: (entry: UnsavedGuardEntry) => void;
  unregisterGuard: (id: string) => void;
  requestNavigation: (
    proceed: () => void,
    options?: { title?: string; message?: string }
  ) => void;
}

const UnsavedNavigationContext =
  createContext<UnsavedNavigationContextValue | null>(null);

const NOOP_CONTEXT: UnsavedNavigationContextValue = {
  hasUnsavedChanges: false,
  registerGuard: () => {},
  unregisterGuard: () => {},
  requestNavigation: (proceed) => proceed(),
};

/**
 * Provides unified dashboard unsaved-changes prompts for App Router soft links,
 * selectors, clinic switches, and browser unload events without patching Next/history globals.
 */
export function UnsavedNavigationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [guards, setGuards] = useState<Map<string, UnsavedGuardEntry>>(
    () => new Map()
  );
  const guardsRef = useRef(guards);
  const [pendingRequest, setPendingRequest] =
    useState<PendingNavigationRequest | null>(null);
  const pendingRef = useRef<PendingNavigationRequest | null>(null);

  const registerGuard = useCallback((entry: UnsavedGuardEntry) => {
    const existing = guardsRef.current.get(entry.id);
    if (
      existing &&
      existing.title === entry.title &&
      existing.message === entry.message &&
      existing.onDiscard === entry.onDiscard
    ) {
      return;
    }
    const next = upsertUnsavedGuard(guardsRef.current, entry);
    guardsRef.current = next;
    setGuards(next);
  }, []);

  const unregisterGuard = useCallback((id: string) => {
    if (!guardsRef.current.has(id)) {
      return;
    }
    const next = removeUnsavedGuard(guardsRef.current, id);
    guardsRef.current = next;
    setGuards(next);
  }, []);

  const hasUnsavedChanges = guards.size > 0;

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedChanges]);

  const requestNavigation = useCallback(
    (
      proceed: () => void,
      options?: { title?: string; message?: string }
    ) => {
      if (guardsRef.current.size === 0) {
        proceed();
        return;
      }
      if (pendingRef.current !== null) {
        return;
      }
      const prompt = getPrimaryUnsavedPrompt(
        guardsRef.current,
        options?.message,
        options?.title
      );
      const nextPending: PendingNavigationRequest = {
        title: prompt.title,
        message: prompt.message,
        proceed,
      };
      pendingRef.current = nextPending;
      setPendingRequest(nextPending);
    },
    []
  );

  const handleStayHere = useCallback(() => {
    pendingRef.current = null;
    setPendingRequest(null);
  }, []);

  const handleDiscardAndContinue = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setPendingRequest(null);

    const activeGuards = Array.from(guardsRef.current.values());
    guardsRef.current = new Map();
    setGuards(new Map());

    for (const guard of activeGuards) {
      try {
        guard.onDiscard?.();
      } catch {
        // Ensure navigation still proceeds after best-effort local state reset.
      }
    }

    pending?.proceed();
  }, []);

  const value = useMemo<UnsavedNavigationContextValue>(
    () => ({
      hasUnsavedChanges,
      registerGuard,
      unregisterGuard,
      requestNavigation,
    }),
    [hasUnsavedChanges, registerGuard, unregisterGuard, requestNavigation]
  );

  return (
    <UnsavedNavigationContext.Provider value={value}>
      {children}
      <Modal
        open={pendingRequest !== null}
        zIndex={1100}
        title={pendingRequest?.title ?? "Unsaved Changes"}
        okText="Discard and Continue"
        cancelText="Stay Here"
        okButtonProps={{ danger: true }}
        onOk={handleDiscardAndContinue}
        onCancel={handleStayHere}
      >
        <p className="text-sm text-slate-700">{pendingRequest?.message}</p>
      </Modal>
    </UnsavedNavigationContext.Provider>
  );
}

export function useUnsavedNavigation(): UnsavedNavigationContextValue {
  return useContext(UnsavedNavigationContext) ?? NOOP_CONTEXT;
}

/**
 * Registers or cleans up a dirty-form guard for the enclosing workspace provider.
 */
export function useUnsavedChangesGuard({
  id,
  isDirty,
  title,
  message,
  onDiscard,
}: {
  id: string;
  isDirty: boolean;
  title?: string;
  message: string;
  onDiscard?: () => void;
}) {
  const { registerGuard, unregisterGuard } = useUnsavedNavigation();
  const onDiscardRef = useRef(onDiscard);

  useEffect(() => {
    onDiscardRef.current = onDiscard;
  }, [onDiscard]);

  const stableOnDiscard = useCallback(() => {
    onDiscardRef.current?.();
  }, []);

  useEffect(() => {
    if (isDirty) {
      registerGuard({
        id,
        title,
        message,
        onDiscard: stableOnDiscard,
      });
    } else {
      unregisterGuard(id);
    }
  }, [id, isDirty, title, message, registerGuard, unregisterGuard, stableOnDiscard]);

  useEffect(() => {
    return () => {
      unregisterGuard(id);
    };
  }, [id, unregisterGuard]);
}

function resolveHrefString(href: React.ComponentProps<typeof Link>["href"]): string {
  if (typeof href === "string") {
    return href;
  }
  const pathname = href.pathname ?? "";
  const searchParams = new URLSearchParams();
  if (href.query && typeof href.query === "object") {
    for (const [key, val] of Object.entries(href.query)) {
      if (val !== undefined && val !== null) {
        searchParams.set(key, String(val));
      }
    }
  }
  const qs = searchParams.toString();
  const hash = href.hash ? (href.hash.startsWith("#") ? href.hash : `#${href.hash}`) : "";
  return `${pathname}${qs ? `?${qs}` : ""}${hash}`;
}

/**
 * Drop-in Next.js Link wrapper that prompts via UnsavedNavigationProvider when dirty.
 */
export function GuardedLink({
  href,
  target,
  onClick,
  onNavigationAttempt,
  replace,
  ...rest
}: React.ComponentProps<typeof Link> & {
  onNavigationAttempt?: () => void;
}) {
  const router = useRouter();
  const { hasUnsavedChanges, requestNavigation } = useUnsavedNavigation();

  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (
      target === "_blank" ||
      !hasUnsavedChanges ||
      !shouldInterceptPrimaryLinkClick(event.nativeEvent)
    ) {
      onClick?.(event);
      return;
    }

    event.preventDefault();
    onNavigationAttempt?.();
    const targetUrl = resolveHrefString(href);
    requestNavigation(() => {
      onClick?.(event);
      if (replace) {
        router.replace(targetUrl);
      } else {
        router.push(targetUrl);
      }
    });
  };

  return (
    <Link
      href={href}
      target={target}
      replace={replace}
      onClick={handleClick}
      {...rest}
    />
  );
}
