import { useCallback, useEffect, useRef, useState } from "react";
import { deleteCaptureDraft, getCaptureDraft, putCaptureDraft, type CaptureDraft } from "./db";
import type { EditSettings } from "./imaging";

interface DraftSnapshot {
  id: string;
  files: File[];
  settings: Map<File, EditSettings>;
  approvals: Set<File>;
}

function sameSnapshot(a: DraftSnapshot | null, b: DraftSnapshot) {
  return (
    a?.id === b.id &&
    a.files === b.files &&
    a.settings === b.settings &&
    a.approvals === b.approvals
  );
}

export function useCaptureDraft(id: string) {
  const [captured, setCaptured] = useState<File[]>([]);
  const [approved, setApproved] = useState<Set<File>>(new Set());
  const [reviewSettings, setReviewSettings] = useState<Map<File, EditSettings>>(new Map());
  const [ready, setReady] = useState(false);
  const [reload, setReload] = useState(0);
  const [writing, setWriting] = useState(false);
  const [stored, setStored] = useState<DraftSnapshot | null>(null);
  const [error, setError] = useState(false);
  const queue = useRef(Promise.resolve());
  const generation = useRef(0);
  const scheduled = useRef<DraftSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    setReady(false);
    void getCaptureDraft(id)
      .then((draft) => {
        if (!active) return;
        const items = draft?.items ?? [];
        const files = items.map(
          (item, i) =>
            new File([item.file], item.name ?? item.file.name ?? `capture-${i}.jpg`, {
              type: item.file.type,
              lastModified: item.lastModified ?? item.file.lastModified,
            }),
        );
        const approvals = new Set(files.filter((_, i) => items[i].approved));
        const settings = new Map(files.map((file, i) => [file, items[i].settings]));
        const snapshot = { id, files, settings, approvals };
        scheduled.current = snapshot;
        setCaptured(files);
        setApproved(approvals);
        setReviewSettings(settings);
        setStored(snapshot);
        setError(false);
        setReady(true);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [id, reload]);

  const persist = useCallback((snapshot: DraftSnapshot, draft: CaptureDraft) => {
    const version = ++generation.current;
    scheduled.current = snapshot;
    setWriting(true);
    const pending = queue.current
      .catch(() => {})
      .then(() => (draft.items.length ? putCaptureDraft(draft) : deleteCaptureDraft(draft.id)));
    queue.current = pending;
    void pending.then(
      () => {
        if (version === generation.current) {
          setStored(snapshot);
          setError(false);
          setWriting(false);
        }
      },
      () => {
        if (version === generation.current) {
          setError(true);
          setWriting(false);
        }
      },
    );
    return pending;
  }, []);
  const save = useCallback(
    (files: File[], settings: Map<File, EditSettings>, approvals: Set<File>) => {
      return persist(
        { id, files, settings, approvals },
        {
          id,
          updatedAt: Date.now(),
          items: files.map((file) => ({
            file,
            name: file.name,
            lastModified: file.lastModified,
            settings: settings.get(file)!,
            approved: approvals.has(file),
          })),
        },
      );
    },
    [id, persist],
  );
  useEffect(() => {
    if (
      ready &&
      !sameSnapshot(scheduled.current, {
        id,
        files: captured,
        settings: reviewSettings,
        approvals: approved,
      })
    ) {
      void save(captured, reviewSettings, approved).catch(() => {});
    }
  }, [id, ready, captured, reviewSettings, approved, save]);

  async function replace(files: File[], settings = reviewSettings, approvals = approved) {
    const nextSettings = new Map(files.map((file) => [file, settings.get(file)!]));
    const nextApproved = new Set(files.filter((file) => approvals.has(file)));
    await save(files, nextSettings, nextApproved);
    setCaptured(files);
    setReviewSettings(nextSettings);
    setApproved(nextApproved);
  }
  return {
    captured,
    setCaptured,
    approved,
    setApproved,
    reviewSettings,
    setReviewSettings,
    ready,
    // Render unsaved changes as pending even before the persistence effect starts.
    saving:
      writing ||
      !sameSnapshot(stored, {
        id,
        files: captured,
        settings: reviewSettings,
        approvals: approved,
      }),
    error,
    flush: () => queue.current,
    retry: () => {
      if (ready) return save(captured, reviewSettings, approved);
      setReload((old) => old + 1);
      return Promise.resolve();
    },
    replace,
  };
}
