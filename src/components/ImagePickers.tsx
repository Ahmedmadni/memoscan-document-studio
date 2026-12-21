import {
  Camera,
  Check,
  Grid3X3,
  ImagePlus,
  Trash2,
  X,
  SwitchCamera,
  Zap,
  ZapOff,
  Loader2,
  Images,
  SlidersHorizontal,
} from "lucide-react";
import {
  detectDocument,
  FULL_CORNERS,
  loadImageCanvas,
  processPage,
  warpPerspective,
  scaleCanvas,
  defaultSettings,
  type EditSettings,
  type Corners,
} from "@/lib/imaging";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { assessScanQuality, type ScanQuality } from "@/lib/scan-quality";
import { fingerprintScan, possiblySameScan, type ScanFingerprint } from "@/lib/scan-duplicate";
import { advanceScanStability, type ScanStability } from "@/lib/scan-stability";
import { advanceScanRearm, type ScanRearm } from "@/lib/scan-rearm";
import { Button } from "@/components/ui/button";
import { PageEditor } from "@/components/PageEditor";
import { useI18n } from "@/lib/i18n";
import { useCaptureDraft } from "@/lib/use-capture-draft";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import {
  batchApproved,
  cameraControls,
  portraitCamera,
  portraitFrame,
  releaseCameraOrientation,
  setCameraControl,
} from "@/lib/camera";

function canvasGray(canvas: HTMLCanvasElement): Uint8Array | null {
  const rgba = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!rgba) return null;
  const gray = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
  }
  return gray;
}

function documentFingerprint(canvas: HTMLCanvasElement, corners: Corners) {
  const bounded = scaleCanvas(canvas, 320);
  const cropped = warpPerspective(bounded, corners, 256);
  const gray = canvasGray(cropped);
  return gray ? fingerprintScan(gray, cropped.width, cropped.height) : null;
}

const liveWarnings = {
  dark: "scanLiveDark",
  "low-detail": "scanLiveDetail",
  "possible-glare": "scanLiveGlare",
  clear: null,
  uncertain: null,
} as const;
const reviewWarnings = {
  dark: "scanQualityDark",
  "low-detail": "scanQualityDetail",
  "possible-glare": "scanQualityGlare",
  clear: null,
  uncertain: null,
} as const;

/** In-app camera capture with a review queue for multi-page scanning. */
export function ImagePickers({
  onFiles,
  disabled,
  size = "lg",
  draftKey = "scan",
}: {
  onFiles: (
    files: File[],
    edits?: ReadonlyMap<File, EditSettings>,
    sourceDraft?: string,
  ) => void | Promise<File[] | void>;
  disabled?: boolean;
  size?: "default" | "lg";
  draftKey?: string;
}) {
  const { t } = useI18n();
  const system = useRef<HTMLInputElement>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [controls, setControls] = useState<ReturnType<typeof cameraControls>>({
    torch: false,
    zoom: null,
  });
  const [torch, setTorch] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [showGrid, setShowGrid] = useState(true);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState("");
  const draft = useCaptureDraft(draftKey);
  const { captured, setCaptured, approved, setApproved, reviewSettings, setReviewSettings } = draft;
  const [importing, setImporting] = useState(false);
  const [failedImports, setFailedImports] = useState<File[]>([]);
  const [importPending, setImportPending] = useState(false);
  const lib = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const selectedReviewButton = useRef<HTMLButtonElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const captureRevision = useRef(0);
  const [capturing, setCapturing] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [cameraIssue, setCameraIssue] = useState<
    "cameraPermissionDenied" | "cameraUnavailable" | "cameraBusy" | "cameraInterrupted" | null
  >(null);
  const [cameraError, setCameraError] = useState("");
  const [captureMode, setCaptureMode] = useState<"single" | "multi">("multi");
  const [liveCorners, setLiveCorners] = useState<Corners | null>(null);
  const [liveQuality, setLiveQuality] = useState<ScanQuality>("uncertain");
  const stability = useRef<ScanStability>({ anchor: null, samples: 0 });
  const [stable, setStable] = useState(false);
  const [autoCapture, setAutoCapture] = useState(false);
  const autoCaptured = useRef(false);
  const [, setAutoRevision] = useState(0);
  const autoMode = useRef(false);
  const lastCaptureFingerprint = useRef<ScanFingerprint | null>(null);
  const rearm = useRef<ScanRearm>({ anchor: null, samples: 0 });
  const missingSamples = useRef(0);
  const [reviewFile, setReviewFile] = useState<File | null>(null);
  const [editingReview, setEditingReview] = useState(false);
  const [reviewPreview, setReviewPreview] = useState<{
    file: File;
    settings: EditSettings;
    url: string;
    quality: ScanQuality;
  } | null>(null);
  const fingerprints = useRef(
    new WeakMap<File, { corners: Corners; value: ScanFingerprint | null }>(),
  );
  const [duplicateMatch, setDuplicateMatch] = useState<{
    file: File;
    settings: EditSettings;
    earlier: File;
  } | null>(null);
  const selectedSettings = reviewFile ? reviewSettings.get(reviewFile) : undefined;
  const selectedPreview =
    reviewPreview?.file === reviewFile && reviewPreview.settings === selectedSettings
      ? reviewPreview.url
      : null;
  const duplicatePage =
    duplicateMatch?.file === reviewFile && duplicateMatch.settings === selectedSettings
      ? captured.indexOf(duplicateMatch.earlier) + 1
      : 0;
  const liveWarning = liveWarnings[liveQuality];
  const reviewWarning = reviewWarnings[reviewPreview?.quality ?? "uncertain"];
  useEffect(() => {
    if (reviewFile)
      selectedReviewButton.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [reviewFile]);
  useEffect(() => {
    if (!reviewFile || !selectedSettings) return;
    let active = true;
    void loadImageCanvas(reviewFile, 1000)
      .then((source) => {
        if (!active) return;
        const preview = processPage(source, selectedSettings, 1000);
        let quality: ScanQuality = "uncertain";
        try {
          const gray = canvasGray(preview);
          if (gray) quality = assessScanQuality(gray, preview.width, preview.height, false);
          // Use unprocessed pixels for glare; whitening filters can clip normal paper.
          const original = canvasGray(source);
          if (
            original &&
            assessScanQuality(original, source.width, source.height) === "possible-glare"
          ) {
            quality = "possible-glare";
          }
        } catch {
          // Quality assessment must never prevent review or approval.
        }
        const url = preview.toDataURL("image/jpeg", 0.9);
        setReviewPreview({ file: reviewFile, settings: selectedSettings, url, quality });
      })
      .catch(() => {
        if (active) setCameraError(t("captureFailed"));
      });
    return () => {
      active = false;
    };
  }, [reviewFile, selectedSettings, t]);
  useEffect(() => {
    setDuplicateMatch(null);
    if (!reviewFile || !selectedSettings) return;
    const index = captured.indexOf(reviewFile);
    if (index <= 0) return;
    let active = true;
    const read = async (file: File, settings: EditSettings) => {
      const cached = fingerprints.current.get(file);
      if (cached?.corners === settings.corners) return cached.value;
      try {
        const raw = await loadImageCanvas(file, 320);
        const value = documentFingerprint(raw, settings.corners);
        fingerprints.current.set(file, { corners: settings.corners, value });
        return value;
      } catch {
        // A duplicate hint should never block preview or approval.
        return null;
      }
    };
    void (async () => {
      const candidate = await read(reviewFile, selectedSettings);
      if (!active || !candidate) return;
      for (const earlier of captured.slice(0, index).reverse()) {
        const settings = reviewSettings.get(earlier);
        if (!settings) continue;
        const previous = await read(earlier, settings);
        if (!active) return;
        if (previous && possiblySameScan(candidate, previous)) {
          setDuplicateMatch({ file: reviewFile, settings: selectedSettings, earlier });
          return;
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [captured, reviewFile, reviewSettings, selectedSettings]);
  useEffect(() => {
    if (!cameraOpen) {
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
      setCameraReady(false);
      setLiveCorners(null);
      setLiveQuality("uncertain");
      autoCaptured.current = false;
      lastCaptureFingerprint.current = null;
      missingSamples.current = 0;
      rearm.current = { anchor: null, samples: 0 };
      stability.current = { anchor: null, samples: 0 };
      setStable(false);
      void releaseCameraOrientation().catch(() => {});
      return;
    }
    let active = true;
    let media: MediaStream | undefined;
    let attachedVideo: HTMLVideoElement | null = null;
    let track: MediaStreamTrack | undefined;
    let detectTimer: ReturnType<typeof setInterval> | undefined;
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    const dispose = () => {
      active = false;
      clearTimeout(startupTimer);
      clearInterval(detectTimer);
      attachedVideo?.removeEventListener("loadeddata", markReady);
      attachedVideo?.removeEventListener("canplay", markReady);
      track?.removeEventListener("ended", onInterrupted);
      if (media && stream.current === media) stream.current = null;
      if (attachedVideo && attachedVideo.srcObject === media) attachedVideo.srcObject = null;
      media?.getTracks().forEach((item) => item.stop());
      media = undefined;
    };
    const fail = (issue: NonNullable<typeof cameraIssue>) => {
      if (!active) return;
      dispose();
      captureRevision.current += 1;
      setCapturing(false);
      setCameraReady(false);
      setLiveCorners(null);
      setLiveQuality("uncertain");
      stability.current = { anchor: null, samples: 0 };
      setStable(false);
      setControlBusy(false);
      setControlError("");
      setCameraIssue(issue);
      void releaseCameraOrientation().catch(() => {});
    };
    const onInterrupted = () => fail("cameraInterrupted");
    function markReady() {
      if (
        !active ||
        !attachedVideo ||
        attachedVideo.srcObject !== media ||
        attachedVideo.readyState < 2 ||
        !attachedVideo.videoWidth ||
        !attachedVideo.videoHeight
      )
        return;
      clearTimeout(startupTimer);
      setCameraReady(true);
    }
    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("CAMERA_UNAVAILABLE");
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 2560 },
            aspectRatio: { ideal: 3 / 4 },
          },
        });
        if (!active) {
          acquired.getTracks().forEach((item) => item.stop());
          return;
        }
        media = acquired;
        stream.current = media;
        void portraitCamera().catch(() => {});
        track = media.getVideoTracks?.()[0];
        track?.addEventListener("ended", onInterrupted);
        if (track?.readyState === "ended") {
          onInterrupted();
          return;
        }
        setControls(track ? cameraControls(track) : { torch: false, zoom: null });
        setTorch(false);
        setZoom(
          (track?.getSettings?.() as (MediaTrackSettings & { zoom?: number }) | undefined)?.zoom ??
            1,
        );
        attachedVideo = video.current;
        if (attachedVideo) {
          attachedVideo.addEventListener("loadeddata", markReady);
          attachedVideo.addEventListener("canplay", markReady);
          attachedVideo.srcObject = media;
          // Permission may take time; only bound startup after a stream is granted.
          startupTimer = setTimeout(onInterrupted, 10_000);
          await attachedVideo.play();
          if (!active) return;
          markReady();
          detectTimer = setInterval(async () => {
            const source = video.current;
            if (!source || source.readyState < 2 || !source.videoWidth) return;
            try {
              const sample = document.createElement("canvas");
              sample.width = 240;
              sample.height = 320;
              const context = sample.getContext("2d");
              if (!context) return;
              const frame = portraitFrame(source.videoWidth, source.videoHeight);
              context.drawImage(
                source,
                frame.x,
                frame.y,
                frame.width,
                frame.height,
                0,
                0,
                sample.width,
                sample.height,
              );
              const rgba = context.getImageData(0, 0, sample.width, sample.height).data;
              const gray = new Uint8Array(rgba.length / 4);
              for (let i = 0; i < gray.length; i++) {
                gray[i] = Math.round(
                  0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2],
                );
              }
              const quality = assessScanQuality(gray, sample.width, sample.height);
              setLiveQuality(quality);
              const result = detectDocument(sample);
              const corners = result.detected ? result.corners : null;
              setLiveCorners(corners);
              stability.current = advanceScanStability(stability.current, corners, quality);
              const sufficientlyStable = stability.current.samples >= 3;
              setStable(sufficientlyStable);
              if (autoMode.current && autoCaptured.current) {
                if (!corners) {
                  missingSamples.current++;
                  rearm.current = { anchor: null, samples: 0 };
                  if (missingSamples.current >= 2) {
                    autoCaptured.current = false;
                    lastCaptureFingerprint.current = null;
                  }
                } else {
                  missingSamples.current = 0;
                  let candidate: ScanFingerprint | null = null;
                  if (sufficientlyStable && quality === "clear") {
                    try {
                      candidate = documentFingerprint(sample, corners);
                    } catch {
                      // Fingerprint failures must not interrupt camera quality assessment.
                    }
                  }
                  rearm.current = advanceScanRearm(
                    rearm.current,
                    lastCaptureFingerprint.current,
                    candidate,
                    sufficientlyStable,
                  );
                  if (rearm.current.samples >= 3) {
                    autoCaptured.current = false;
                    rearm.current = { anchor: null, samples: 0 };
                    setAutoRevision((value) => value + 1);
                  }
                }
              }
            } catch {
              setLiveQuality("uncertain");
              missingSamples.current = 0;
              rearm.current = { anchor: null, samples: 0 };
              stability.current = { anchor: null, samples: 0 };
              setStable(false);
              setLiveCorners(null);
            }
          }, 800);
        }
      } catch (error) {
        const name = error && typeof error === "object" && "name" in error ? error.name : "";
        if (name === "NotAllowedError" || name === "SecurityError") {
          fail("cameraPermissionDenied");
        } else if (name === "NotReadableError" || name === "AbortError") {
          fail("cameraBusy");
        } else {
          fail("cameraUnavailable");
        }
      }
    };
    setCameraIssue(null);
    setCameraError("");
    void startCamera();
    return () => {
      dispose();
      captureRevision.current += 1;
      setCameraReady(false);
      setLiveCorners(null);
      setLiveQuality("uncertain");
      stability.current = { anchor: null, samples: 0 };
      setStable(false);
      void releaseCameraOrientation().catch(() => {});
    };
  }, [cameraOpen, facing, cameraAttempt]);

  const changeControl = async (key: "torch" | "zoom", value: boolean | number) => {
    const track = stream.current?.getVideoTracks?.()[0];
    if (!track || controlBusy) return;
    setControlBusy(true);
    setControlError("");
    try {
      await setCameraControl(track, key, value);
      if (track !== stream.current?.getVideoTracks?.()[0]) return;
      if (key === "torch") setTorch(Boolean(value));
      else setZoom(Number(value));
    } catch {
      setControlError(t("cameraControlFailed"));
    } finally {
      setControlBusy(false);
    }
  };

  const beginReview = (file: File) => {
    setReviewFile(file);
    setCameraError("");
  };

  const importFiles = async (files: File[]) => {
    if (!files.length || disabled || importPending) return;
    setImportPending(true);
    setFailedImports([]);
    try {
      const remaining = (await onFiles(files)) ?? [];
      setFailedImports(remaining);
      if (!remaining.length) toast.success(t("imageImportComplete"));
    } catch {
      setFailedImports(files);
    } finally {
      setImportPending(false);
    }
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    void importFiles(files);
  };

  const closeCamera = () => {
    captureRevision.current += 1;
    setCapturing(false);
    setCameraOpen(false);
    setAutoCapture(false);
    autoMode.current = false;
    autoCaptured.current = false;
    lastCaptureFingerprint.current = null;
    rearm.current = { anchor: null, samples: 0 };
    missingSamples.current = 0;
    setControlError("");
    setCameraError("");
    setCameraIssue(null);
    setReviewFile(null);
    setEditingReview(false);
    setReviewPreview(null);
  };

  const capture = () => {
    if (importing || capturing || reviewFile || !cameraReady) return;
    const element = video.current;
    if (!element || !element.videoWidth || !element.videoHeight) return;
    autoCaptured.current = true;
    rearm.current = { anchor: null, samples: 0 };
    missingSamples.current = 0;
    const revision = ++captureRevision.current;
    setCapturing(true);
    const canvas = document.createElement("canvas");
    const frame = portraitFrame(element.videoWidth, element.videoHeight);
    const scale = Math.min(1, 2400 / frame.height);
    canvas.width = Math.round(frame.width * scale);
    canvas.height = Math.round(frame.height * scale);
    const context = canvas.getContext("2d");
    if (!context) {
      setCapturing(false);
      setCameraError(t("captureFailed"));
      return;
    }
    context.drawImage(
      element,
      frame.x,
      frame.y,
      frame.width,
      frame.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    let corners = liveCorners ?? FULL_CORNERS;
    try {
      const result = detectDocument(canvas);
      if (result.detected) corners = result.corners;
    } catch {
      // Keep the latest live outline when still-frame detection is unavailable.
    }
    lastCaptureFingerprint.current = null;
    if (autoMode.current) {
      try {
        lastCaptureFingerprint.current = documentFingerprint(canvas, corners);
      } catch {
        // A missing fingerprint retains the ordinary remove-page rearm behavior.
      }
    }
    canvas.toBlob(
      (blob) => {
        if (revision !== captureRevision.current) return;
        setCapturing(false);
        if (!blob) {
          setCameraError(t("captureFailed"));
          return;
        }
        const file = new File([blob], `memoscan-${Date.now()}-${captured.length + 1}.jpg`, {
          type: "image/jpeg",
          lastModified: Date.now(),
        });
        setCaptured((current) => [...current, file]);
        setReviewSettings((old) =>
          new Map(old).set(file, { ...defaultSettings(corners), filter: "original", sharpen: 0 }),
        );
        if (captureMode === "single") beginReview(file);
      },
      "image/jpeg",
      0.94,
    );
  };

  useEffect(() => {
    if (!autoCapture || !cameraOpen || !cameraReady || reviewFile || importing || capturing) return;
    if (cameraIssue || cameraError || controlError) return;
    if (liveCorners && stable && liveQuality === "clear" && !autoCaptured.current) capture();
  });

  const acceptReview = () => {
    if (!reviewFile) return;
    const nextApproved = new Set(approved).add(reviewFile);
    setApproved(nextApproved);
    const next = captured.find((file) => !nextApproved.has(file));
    if (next) beginReview(next);
  };

  const acceptCaptured = async () => {
    if (importing || !batchApproved(captured, approved)) return;
    const files = [...captured];
    setImporting(true);
    try {
      await draft.flush();
      const remaining = (await onFiles(files, reviewSettings, draftKey)) ?? [];
      await draft.replace(remaining);
      setReviewFile(remaining[0] ?? null);
      setReviewPreview(null);
      setCameraError(remaining.length ? t("captureImportRemaining") : "");
      if (!remaining.length) {
        closeCamera();
        toast.success(t("imageImportComplete"));
      }
    } catch {
      setCameraError(t("draftSaveFailed"));
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <div className="image-source-buttons flex flex-wrap gap-2">
        <Button
          size={size}
          className="min-h-14 gap-3 px-7 shadow-paper"
          disabled={disabled || importPending || !draft.ready}
          onClick={() => setCameraOpen(true)}
        >
          <Camera /> {t("scanCamera")}
        </Button>
        <Button
          size={size}
          variant="outline"
          disabled={disabled || importPending}
          onClick={() => lib.current?.click()}
        >
          <ImagePlus /> {t("importImages")}
        </Button>
        <input
          ref={system}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={handleImport}
        />
        <input ref={lib} type="file" accept="image/*" multiple hidden onChange={handleImport} />
      </div>

      {failedImports.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 p-3">
          <p role="alert" className="min-w-0 flex-1 basis-48 text-sm text-destructive">
            {t("imageImportFailed")}
          </p>
          <Button
            variant="outline"
            disabled={disabled || importPending}
            onClick={() => void importFiles(failedImports)}
          >
            {t("retry")}
          </Button>
        </div>
      )}

      {!cameraOpen && captured.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm">
          <span>
            {t("captureDraft")} · {captured.length} {t("pages")}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled || !draft.ready}
              onClick={() => {
                setCameraOpen(true);
                beginReview(captured.find((file) => !approved.has(file)) ?? captured[0]);
              }}
            >
              {t("resumeDraft")}
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="ghost">
                  {t("discardDraft")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("discardDraft")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("discardDraftHint")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      void draft.replace([]).catch(() => setCameraError(t("draftSaveFailed")));
                    }}
                  >
                    {t("delete")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      )}
      {draft.error && !cameraOpen && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t("draftSaveFailed")}{" "}
          <button
            className="underline"
            onClick={() => {
              void draft.retry().catch(() => {});
            }}
          >
            {t("retry")}
          </button>
        </p>
      )}

      {cameraOpen && (
        <div
          className="camera-workspace fixed inset-0 z-[70] flex flex-col overflow-hidden bg-stage text-stage-foreground"
          role="dialog"
          aria-modal="true"
          aria-label={t(reviewFile ? "cameraReview" : "scanCamera")}
        >
          <header className="flex items-center justify-between gap-3 border-b border-stage-foreground/15 px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div>
              <p className="flex items-center gap-2 font-semibold">
                <img src="/memoscan-logo.svg" width={24} height={24} alt="" />
                {t(reviewFile ? "cameraReview" : "scanCamera")}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="text-stage-foreground hover:bg-stage-foreground/15 hover:text-stage-foreground"
              onClick={closeCamera}
              disabled={importing}
              aria-label={t("cancel")}
            >
              <X />
            </Button>
          </header>

          {!reviewFile && (
            <div className="camera-controls flex shrink-0 flex-wrap items-center justify-center gap-1 px-2 py-1.5">
              <Button
                size="icon"
                variant="ghost"
                className="camera-tool size-11"
                disabled={!cameraReady || !controls.torch || controlBusy}
                title={t(controls.torch ? (torch ? "torchOff" : "torchOn") : "torchUnavailable")}
                aria-label={t(
                  controls.torch ? (torch ? "torchOff" : "torchOn") : "torchUnavailable",
                )}
                aria-pressed={torch}
                onClick={() => void changeControl("torch", !torch)}
              >
                {torch ? <Zap /> : <ZapOff />}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="camera-tool size-11"
                disabled={!cameraReady || capturing || controlBusy}
                title={t("switchCamera")}
                aria-label={t("switchCamera")}
                onClick={() => {
                  setCameraReady(false);
                  setControlError("");
                  setFacing((old) => (old === "environment" ? "user" : "environment"));
                }}
              >
                <SwitchCamera />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="camera-tool size-11"
                title={t("cameraGrid")}
                aria-label={t("cameraGrid")}
                aria-pressed={showGrid}
                onClick={() => setShowGrid((g) => !g)}
              >
                <Grid3X3 />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="camera-tool"
                aria-pressed={autoCapture}
                onClick={() => {
                  autoMode.current = !autoCapture;
                  autoCaptured.current = false;
                  lastCaptureFingerprint.current = null;
                  rearm.current = { anchor: null, samples: 0 };
                  missingSamples.current = 0;
                  stability.current = { anchor: null, samples: 0 };
                  setStable(false);
                  setAutoCapture(!autoCapture);
                }}
              >
                {t(autoCapture ? "autoCaptureOn" : "autoCaptureOff")}
              </Button>
              {controls.zoom && (
                <label className="flex min-w-28 max-w-48 flex-1 items-center gap-1.5 px-1 text-xs">
                  {t("cameraZoom")}
                  <input
                    type="range"
                    aria-label={t("cameraZoom")}
                    min={controls.zoom.min}
                    max={controls.zoom.max}
                    step={controls.zoom.step || 0.1}
                    value={zoom}
                    disabled={controlBusy}
                    onChange={(e) => void changeControl("zoom", Number(e.target.value))}
                    className="min-w-12 flex-1 accent-handle"
                  />
                  <span className="shrink-0 tabular-nums" dir="ltr">
                    {zoom.toFixed(1)}×
                  </span>
                </label>
              )}
            </div>
          )}
          <div
            className="camera-portrait-stage relative min-h-0 flex-1 overflow-hidden"
            hidden={!!reviewFile}
          >
            <div className="camera-portrait-frame">
              <video ref={video} autoPlay muted playsInline className="size-full object-cover" />
              {showGrid && (
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-25">
                  {Array.from({ length: 9 }, (_, i) => (
                    <div
                      key={i}
                      className={`${i % 3 !== 2 ? "border-e" : ""} ${i < 6 ? "border-b" : ""} border-stage-foreground`}
                    />
                  ))}
                </div>
              )}
              {liveCorners && (
                <svg
                  className="pointer-events-none absolute inset-0 size-full"
                  viewBox="0 0 240 320"
                  aria-label={t("livePageEdges")}
                >
                  <polygon
                    points={liveCorners.map((p) => `${p.x * 240},${p.y * 320}`).join(" ")}
                    className="camera-quad"
                    strokeWidth="3"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              )}
            </div>
            {!reviewFile && (cameraIssue || cameraError || controlError) && (
              <div
                className="absolute inset-x-3 top-3 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground"
                role="alert"
              >
                {cameraIssue ? t(cameraIssue) : cameraError || controlError}
              </div>
            )}
            {!reviewFile && !cameraIssue && !cameraError && !controlError && (
              <p
                role="status"
                className="absolute inset-x-3 bottom-3 rounded-lg bg-stage/85 p-2 text-center text-xs"
              >
                {t(
                  !cameraReady
                    ? "cameraStarting"
                    : capturing
                      ? "cameraCapturing"
                      : liveWarning
                        ? liveWarning
                        : stable
                          ? "scanStable"
                          : autoCapture
                            ? "cameraAlignForAuto"
                            : "cameraReadyToCapture",
                )}
              </p>
            )}
          </div>

          {reviewFile && (
            <>
              <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pt-2 pb-1">
                <p className="flex shrink-0 items-center justify-between gap-2 text-xs font-medium text-stage-foreground/80">
                  <span>
                    {t("selectedPagePreview")} · {captured.indexOf(reviewFile) + 1}
                  </span>
                  <span
                    className="rounded-md bg-handle/10 px-2 py-1 tabular-nums text-handle"
                    dir="ltr"
                  >
                    {approved.size}/{captured.length}
                  </span>
                </p>
                <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-black/20">
                  {selectedPreview ? (
                    <img
                      src={selectedPreview}
                      alt={t("page")}
                      className="absolute inset-0 size-full object-contain"
                    />
                  ) : (
                    !cameraError && <p role="status">{t("loading")}</p>
                  )}
                </div>
                {selectedPreview && reviewWarning && (
                  <p
                    role="status"
                    className="shrink-0 rounded-md border border-current p-2 text-xs"
                  >
                    {t(reviewWarning)}
                  </p>
                )}
                {duplicatePage > 0 && (
                  <p
                    role="status"
                    className="shrink-0 rounded-md border border-current p-2 text-xs"
                  >
                    {t("scanDuplicateNotice")} · {t("page")} {duplicatePage}
                  </p>
                )}
                <ol
                  className="flex shrink-0 items-center gap-2 overflow-x-auto p-0.5"
                  aria-label={t("cameraReview")}
                >
                  {captured.map((file, index) => (
                    <li key={file.name} className="shrink-0">
                      <Button
                        ref={file === reviewFile ? selectedReviewButton : undefined}
                        variant="ghost"
                        className="camera-tool h-11 gap-2 rounded-md border border-stage-foreground/15 px-3 data-[selected=true]:border-handle data-[selected=true]:bg-handle/10"
                        aria-pressed={file === reviewFile}
                        data-selected={file === reviewFile}
                        onClick={() => beginReview(file)}
                      >
                        {t("page")} {index + 1}
                        {approved.has(file) && <Check aria-hidden="true" />}
                      </Button>
                    </li>
                  ))}
                </ol>
              </div>
              {cameraError && (
                <p
                  role="alert"
                  className="shrink-0 px-3 py-1 text-center text-sm text-stage-foreground"
                >
                  {cameraError}
                </p>
              )}
              <div className="work-toolbar grid shrink-0 grid-cols-[1fr_auto_1.1fr] items-stretch gap-2 border-t border-stage-foreground/15 px-3 py-2">
                <Button
                  variant="ghost"
                  className="camera-tool h-auto min-h-11 whitespace-normal border border-stage-foreground/15 px-2"
                  aria-label={t("edit")}
                  title={t("edit")}
                  onClick={() => setEditingReview(true)}
                  disabled={importing}
                >
                  <SlidersHorizontal />
                  {t("edit")}
                </Button>
                <Button
                  variant="ghost"
                  className="camera-tool size-11"
                  size="icon"
                  aria-label={t("removeCaptured")}
                  title={t("removeCaptured")}
                  disabled={importing}
                  onClick={() => {
                    const index = captured.indexOf(reviewFile);
                    const remaining = captured.filter((file) => file !== reviewFile);
                    setCaptured(remaining);
                    setApproved((old) => {
                      const next = new Set(old);
                      next.delete(reviewFile);
                      return next;
                    });
                    setReviewSettings((old) => {
                      const next = new Map(old);
                      next.delete(reviewFile);
                      return next;
                    });
                    const next = remaining[Math.min(index, remaining.length - 1)];
                    if (next) beginReview(next);
                    else setReviewFile(null);
                  }}
                >
                  <Trash2 />
                </Button>
                <Button
                  disabled={importing || approved.has(reviewFile) || !selectedPreview}
                  onClick={acceptReview}
                  className="work-confirm h-auto min-h-11 whitespace-normal px-2"
                >
                  <Check />
                  {t(approved.has(reviewFile) ? "approvedPage" : "approvePage")}
                </Button>
              </div>
            </>
          )}
          <footer className="shrink-0 border-t border-stage-foreground/15 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {captured.length > 0 && (
              <p
                role={draft.error ? "alert" : "status"}
                className="mb-2 text-center text-xs text-stage-foreground/75"
              >
                {t(draft.error ? "draftSaveFailed" : draft.saving ? "draftSaving" : "draftSaved")}
                {draft.error && (
                  <button
                    className="ms-2 underline"
                    disabled={importing}
                    onClick={() => {
                      void draft.retry().catch(() => {});
                    }}
                  >
                    {t("retry")}
                  </button>
                )}
              </p>
            )}
            {reviewFile ? (
              <div className="grid grid-cols-[1fr_1.25fr] gap-2">
                <Button
                  variant="ghost"
                  className="camera-tool h-auto min-h-11 whitespace-normal border border-stage-foreground/15 px-2"
                  disabled={importing}
                  onClick={() => {
                    setReviewFile(null);
                    setCameraError("");
                  }}
                >
                  <Camera />
                  {t("resumeCapture")}
                </Button>
                <Button
                  className="work-confirm h-auto min-h-11 whitespace-normal px-2"
                  disabled={importing || !batchApproved(captured, approved)}
                  onClick={() => void acceptCaptured()}
                >
                  <Check />
                  {t("finishBatch")} ({approved.size}/{captured.length})
                </Button>
              </div>
            ) : (
              <>
                <div
                  className="mb-2 flex justify-center gap-1"
                  role="group"
                  aria-label={t("captureMode")}
                >
                  {(["single", "multi"] as const).map((mode) => (
                    <Button
                      key={mode}
                      size="sm"
                      variant="ghost"
                      disabled={capturing || captured.length > 0}
                      aria-pressed={captureMode === mode}
                      onClick={() => setCaptureMode(mode)}
                      className={`min-w-20 rounded-md ${captureMode === mode ? "bg-stage-foreground text-stage" : "camera-tool"}`}
                    >
                      {t(mode === "single" ? "singleShot" : "multiShot")}
                    </Button>
                  ))}
                </div>
                <div className="grid grid-cols-[1fr_80px_1fr] items-center gap-3">
                  <span role="status" className="text-center text-[11px] text-stage-foreground/65">
                    {t("capturedPages")}
                    <br />
                    <span className="text-lg font-semibold tabular-nums text-stage-foreground">
                      {captured.length}
                    </span>
                  </span>
                  <Button
                    aria-label={t("capturePage")}
                    className="camera-shutter"
                    onClick={capture}
                    disabled={capturing || !!cameraIssue || !!cameraError || !cameraReady}
                  >
                    {capturing ? (
                      <Loader2 className="size-7 animate-spin" />
                    ) : (
                      <span className="camera-shutter-core" />
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    className="camera-tool relative mx-auto size-14"
                    size="icon"
                    aria-label={t("cameraReview")}
                    title={t("cameraReview")}
                    onClick={() => {
                      const file = captured.find((item) => !approved.has(item)) ?? captured[0];
                      if (file) beginReview(file);
                    }}
                    disabled={!captured.length || capturing}
                  >
                    <Images className="size-7" />
                    {captured.length > 0 && (
                      <span
                        className="absolute -end-1 -top-1 grid min-w-6 place-items-center rounded-full bg-primary px-1 text-xs leading-6 text-primary-foreground"
                        aria-hidden="true"
                      >
                        {captured.length}
                      </span>
                    )}
                  </Button>
                </div>
                {(cameraIssue || cameraError) && (
                  <div className="mt-2 flex flex-wrap justify-center gap-1">
                    <Button
                      className="camera-tool min-h-11 whitespace-normal px-3"
                      variant="ghost"
                      onClick={() => {
                        setCameraError("");
                        if (!cameraIssue) return;
                        // Explicit restart only. Manual mode prevents an immediate
                        // repeat auto capture of a page already in the draft.
                        autoMode.current = false;
                        autoCaptured.current = false;
                        setAutoCapture(false);
                        setCameraIssue(null);
                        setCameraAttempt((current) => current + 1);
                      }}
                    >
                      {t("cameraRetry")}
                    </Button>
                    <Button
                      className="camera-tool min-h-11 whitespace-normal px-3"
                      variant="ghost"
                      onClick={() => {
                        closeCamera();
                        system.current?.click();
                      }}
                    >
                      <Camera />
                      {t("systemCamera")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </footer>
          {editingReview && reviewFile && (
            <div className="fixed inset-0 z-[80] text-foreground">
              <PageEditor
                key={reviewFile.name}
                page={{
                  id: reviewFile.name,
                  docId: "camera-review",
                  original: reviewFile,
                  processed: reviewFile,
                  thumb: "",
                  width: 0,
                  height: 0,
                  createdAt: reviewFile.lastModified,
                  autoDetected: false,
                  settings: selectedSettings ?? defaultSettings(),
                }}
                onSave={async (settings) => {
                  setReviewSettings((old) => new Map(old).set(reviewFile, settings));
                  setApproved((old) => {
                    const next = new Set(old);
                    next.delete(reviewFile);
                    return next;
                  });
                }}
                onClose={() => setEditingReview(false)}
              />
            </div>
          )}
        </div>
      )}
    </>
  );
}
